import { inflateSync } from "node:zlib";
import { parseMediaType, readEntity } from "@danything/arib/multipart";
import { u16 } from "@danything/arib/bytes";
import {
  dataEventIdOf,
  MAX_MODULE_SIZE,
  ModuleBuilder,
  parseDdb,
  parseDii,
  type DiiModule,
} from "@danything/arib/dsmcc";
import { PID_TIME, parseTimeTable } from "@danything/arib/eit";
import {
  componentTagOf,
  DESC_DATA_COMPONENT,
  descriptors,
  packetPid,
  PacketStream,
  parsePat,
  PID_PAT,
  PID_SDT,
  pmtDataComponentIds,
  pmtStreams,
  SdtReader,
  SectionAssembler,
  TABLE_PMT,
} from "@danything/arib/psi";

export interface Component {
  serviceId: number;
  pid: number;
  componentTag: number | null;
  dataComponentId: number | null;
}

export interface CarouselFile {
  contentLocation: string | null;
  contentType: string;
  data: Uint8Array;
}

export interface CarouselModule extends DiiModule {
  pid: number;
  downloadId: number;
  data: Uint8Array;
  files: CarouselFile[];
}

export interface CarouselState {
  services: { serviceId: number; pmtPid: number; name: string | null; dataComponentIds: number[] }[];
  tot: { utc: string; jst: string } | null;
  components: Component[];
  modules: CarouselModule[];
  rejectedBlocks: number;
  rejectedModules: number;
  discontinuities: number;
}

export interface CarouselOptions {
  serviceId?: number;
  requiredModules?: readonly { componentTag: number; moduleId: number }[];
  maxModuleSize?: number;
  maxTotalBytes?: number;
  maxModules?: number;
  maxFilesPerModule?: number;
  isComplete?: (state: CarouselState) => boolean;
}

interface Announcement {
  pid: number;
  info: DiiModule;
  blockSize: number;
}

interface Pending extends Announcement {
  builder: ModuleBuilder;
  reservation: number;
}

function key(pid: number, downloadId: number, moduleId: number) {
  return [pid, downloadId, moduleId].join("/");
}

// readEntity recursively allocates every part without a limit. Parse only headers
// with it and walk the flat resource list one delimiter at a time.
function readFiles(data: Uint8Array, limit: number): CarouselFile[] | null {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const headerEnd = bytes.indexOf("\r\n\r\n");
  if (headerEnd < 0) return null;
  const headers = readEntity(bytes.subarray(0, headerEnd + 4))?.headers;
  const media = parseMediaType(headers?.find(h => h.name === "content-type")?.value ?? "");
  const boundary = media?.parameters.find(p => p.attribute === "boundary")?.value;
  if (media?.type !== "multipart" || media.subtype !== "mixed" || !boundary) return null;
  const marker = Buffer.from(`--${boundary}`);
  const files: CarouselFile[] = [];
  let start: number | undefined;
  for (let from = headerEnd + 4; ; ) {
    const at = bytes.indexOf(marker, from);
    if (at < 0) return null;
    from = at + marker.length;
    if (at !== headerEnd + 4 && (bytes[at - 2] !== 13 || bytes[at - 1] !== 10)) continue;
    const close = bytes[from] === 45 && bytes[from + 1] === 45;
    if (close) from += 2;
    while (bytes[from] === 32 || bytes[from] === 9) from++;
    if (bytes[from] === 13 && bytes[from + 1] === 10) from += 2;
    else if (!close || from !== bytes.length) continue;

    if (start === undefined) {
      if (close) return null;
      start = from;
      continue;
    }
    // RFC 2046 §5.1.1 assigns the preceding CRLF to the delimiter.
    const part = bytes.subarray(start, at - 2);
    const split = part.indexOf("\r\n\r\n");
    if (split < 0) return null;
    const body = split + 4;
    const fields = readEntity(part.subarray(0, body), true)?.headers;
    const contentLocation = fields?.find(h => h.name === "content-location")?.value;
    const type = parseMediaType(fields?.find(h => h.name === "content-type")?.value ?? "");
    if (contentLocation === undefined || !type?.subtype) return null;
    files.push({ contentLocation, contentType: `${type.type}/${type.subtype}`, data: part.subarray(body) });
    if (close) return files;
    if (files.length >= limit) return null;
    start = from;
  }
}

function unpack(raw: Uint8Array, info: DiiModule, limit: number) {
  if (!limit) return null;
  const { compression, contentType } = info;
  let data = raw;
  try {
    if (compression) {
      if (compression.type !== 0) return null;
      const size = compression.originalSize;
      const inflated = inflateSync(raw, { maxOutputLength: Math.max(1, size) });
      if (inflated.length !== size) return null;
      // A small zlib result can otherwise pin an entire output slab.
      data = Buffer.allocUnsafeSlow(size);
      data.set(inflated);
    }
    const declared = contentType === null ? null : parseMediaType(contentType);
    const files = declared && declared.type !== "multipart"
      ? [{ contentLocation: null, contentType: `${declared.type}/${declared.subtype}`, data }]
      : readFiles(data, limit);
    return files ? { data, files } : null;
  } catch {
    return null;
  }
}

// H.222.0 §2.4.3.3 permits a duplicate to carry a refreshed six-byte PCR.
function duplicate(packet: Uint8Array, previous: Uint8Array) {
  if (!(packet[3]! & 0x20) || packet[4]! < 7 || !(packet[5]! & 0x10))
    return Buffer.compare(packet, previous) === 0;
  return Buffer.compare(packet.subarray(0, 6), previous.subarray(0, 6)) === 0 &&
    Buffer.compare(packet.subarray(12), previous.subarray(12)) === 0;
}

export class CarouselCollector {
  readonly state: CarouselState = {
    services: [],
    tot: null,
    components: [],
    modules: [],
    rejectedBlocks: 0,
    rejectedModules: 0,
    discontinuities: 0,
  };
  private readonly packets = new PacketStream();
  private readonly sdt = new SdtReader();
  private readonly sections = new Map<number, SectionAssembler>([
    [PID_PAT, new SectionAssembler(PID_PAT)],
    [PID_TIME, new SectionAssembler(PID_TIME)],
  ]);
  private readonly previousPackets = new Map<number, Uint8Array>();
  private carouselPids = new Map<number, string>();
  private readonly dataEvents = new Map<number, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly finished = new Map<string, CarouselModule>();
  private readonly retry = new Map<string, Announcement & { allowBlocks: boolean }>();
  private readonly wanted = new Map<number, Set<number>>();
  private readonly servicePids = new Map<number, Set<number>>();
  private patIdentity = "";
  private readonly patParts = new Map<number, Map<number, number>>();
  private readonly limits;
  private reserved = 0;
  private unpublished = 0; // Pending IDs with no published version.
  private stopped = false;

  constructor(private readonly options: CarouselOptions = {}) {
    for (const { componentTag, moduleId } of options.requiredModules ?? []) {
      if (!this.wanted.has(componentTag)) this.wanted.set(componentTag, new Set());
      this.wanted.get(componentTag)!.add(moduleId);
    }
    this.limits = {
      maxModuleSize: options.maxModuleSize ?? MAX_MODULE_SIZE,
      maxTotalBytes: options.maxTotalBytes ?? 128 * 1024 * 1024,
      maxModules: options.maxModules ?? 4096,
      maxFilesPerModule: options.maxFilesPerModule ?? 1024,
    };
    for (const [name, value] of Object.entries(this.limits))
      if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name}`);
    this.limits.maxModuleSize = Math.min(MAX_MODULE_SIZE, this.limits.maxModuleSize);
  }

  async collect(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
    if (!this.stopped) {
      for await (const chunk of source) if (this.feed(chunk)) break;
    }
    return this.state;
  }

  /** Returns true once the completion predicate has stopped the collector. */
  feed(chunk: Uint8Array): boolean {
    if (this.stopped) return true;
    for (const packet of this.packets.feed(chunk)) {
      const pid = packetPid(packet);
      if (pid === PID_SDT) {
        if (this.sdt.feed(packet)) {
          for (const service of this.state.services) service.name = this.nameOf(service.serviceId);
          if (this.checkComplete()) return true;
        }
        continue;
      }
      if (!this.sections.has(pid)) continue;
      const carousel = this.carouselPids.has(pid);
      if (carousel && !this.continuous(pid, packet)) continue;
      for (const section of this.sections.get(pid)!.feed(packet)) {
        if (pid === PID_PAT) this.pat(section);
        else if (pid === PID_TIME) this.time(section);
        else if (carousel) this.download(pid, section);
        else this.pmt(pid, section);
        if (this.stopped || this.checkComplete()) return true;
      }
    }
    return false;
  }

  private checkComplete() {
    return (this.stopped = this.options.isComplete?.(this.state) ?? false);
  }

  private continuous(pid: number, packet: Uint8Array) {
    const flags = packet[3]!;
    const cc = flags & 15;
    const previous = this.previousPackets.get(pid);
    const payload = Boolean(flags & 0x10);
    const adaptation = Boolean(flags & 0x20);
    const reset = adaptation && packet[4]! > 0 && Boolean(packet[5]! & 0x80);
    const invalid =
      packet[1]! & 0x80 ||
      flags & 0xc0 ||
      (!payload && !adaptation) ||
      (adaptation && packet[4]! > (payload ? 182 : 183));
    if (payload && previous && cc === (previous[3]! & 15) && duplicate(packet, previous))
      return false;
    if (invalid || reset || (payload && previous && cc !== ((previous[3]! + 1) & 15))) {
      this.state.discontinuities++;
      this.sections.set(pid, new SectionAssembler(pid, "always"));
      this.previousPackets.delete(pid);
      if (invalid) return false;
    }
    if (payload) {
      const copy = previous ?? new Uint8Array(packet.length);
      copy.set(packet);
      this.previousPackets.set(pid, copy);
    }
    return payload;
  }

  private nameOf(id: number) {
    return this.sdt.actual?.services.find((s) => s.serviceId === id)?.name ?? null;
  }

  private pat(section: Uint8Array) {
    if (section[0] !== 0 || section.length < 12 || !(section[5]! & 1)) return;
    const number = section[6]!;
    const last = section[7]!;
    if (number > last) return;
    const identity = [u16(section, 3), section[5], last].join("/");
    if (identity !== this.patIdentity) {
      this.patParts.clear();
      this.patIdentity = identity;
    }
    this.patParts.set(number, parsePat(section));
    if (this.patParts.size !== last + 1) return;
    // Select only after assembling the original PAT, including updates that remove the service.
    const programs = new Map<number, number>();
    for (const part of this.patParts.values()) {
      for (const [id, pid] of part)
        if (this.options.serviceId === undefined || id === this.options.serviceId) programs.set(id, pid);
    }
    this.state.services = this.state.services.filter((s) => programs.get(s.serviceId) === s.pmtPid);
    const retained = new Set(this.state.services.map((s) => s.serviceId));
    this.state.components = this.state.components.filter((c) => retained.has(c.serviceId));
    for (const id of this.servicePids.keys()) if (!retained.has(id)) this.servicePids.delete(id);
    for (const [serviceId, pmtPid] of programs) {
      if (!retained.has(serviceId))
        this.state.services.push({ serviceId, pmtPid, name: this.nameOf(serviceId), dataComponentIds: [] });
    }
    this.syncPids();
  }

  private syncPids() {
    const mappings = new Map<number, Set<string>>();
    for (const { pid, serviceId, componentTag } of this.state.components) {
      if (!this.servicePids.get(serviceId)?.has(pid)) continue;
      if (!mappings.has(pid)) mappings.set(pid, new Set());
      mappings.get(pid)!.add(`${serviceId}/${componentTag}`);
    }
    const active = new Map<number, string>();
    for (const [pid, entries] of mappings) active.set(pid, [...entries].sort().join(","));
    const pmts = new Set(this.state.services.map((s) => s.pmtPid));
    // Module IDs and versions are meaningful only within an unchanged PID mapping.
    const stale = new Set<number>();
    for (const [pid, mapping] of this.carouselPids) {
      if (active.get(pid) !== mapping) {
        stale.add(pid);
        this.previousPackets.delete(pid);
        this.sections.delete(pid);
      }
    }
    this.carouselPids = active;
    if (stale.size) this.clearModules(stale);
    for (const pid of this.sections.keys())
      if (pid !== PID_PAT && pid !== PID_TIME && !pmts.has(pid) && !active.has(pid))
        this.sections.delete(pid);
    for (const pid of pmts)
      if (!this.sections.has(pid)) this.sections.set(pid, new SectionAssembler(pid));
    for (const pid of active.keys())
      if (!this.sections.has(pid)) this.sections.set(pid, new SectionAssembler(pid, "always"));
  }

  private time(section: Uint8Array) {
    if (section[0] !== 0x73 || section.length < 14) return;
    const ms = parseTimeTable(section);
    if (ms !== null)
      this.state.tot = {
        utc: new Date(ms).toISOString(),
        jst: new Date(ms + 9 * 3600000).toISOString().replace("Z", "+09:00"),
      };
  }

  private pmt(pmtPid: number, section: Uint8Array) {
    if (section[0] !== TABLE_PMT || section.length < 16 || !(section[5]! & 1)) return;
    const serviceId = u16(section, 3);
    const service = this.state.services.find((s) => s.serviceId === serviceId && s.pmtPid === pmtPid);
    if (!service) return;
    const pids = new Set<number>();
    service.dataComponentIds = pmtDataComponentIds(section);
    this.state.components = this.state.components.filter((c) => c.serviceId !== serviceId);
    for (const [type, pid, info] of pmtStreams(section)) {
      const componentTag = componentTagOf(info);
      if (this.options.requiredModules && (componentTag === null || !this.wanted.has(componentTag))) continue;
      const desc = [...descriptors(info)].find(
        ([tag, bytes]) => tag === DESC_DATA_COMPONENT && bytes.length >= 2,
      );
      const dataComponentId = desc ? u16(desc[1], 0) : null;
      const carousel = [11, 12, 13].includes(type);
      if (carousel || desc)
        this.state.components.push({
          pid,
          serviceId,
          componentTag,
          dataComponentId,
        });
      if (carousel) pids.add(pid);
    }
    this.servicePids.set(serviceId, pids);
    this.syncPids();
  }

  private clearModules(stale: ReadonlySet<number>) {
    for (const pid of stale) this.dataEvents.delete(pid);
    // discard() needs the old finished map to account for unpublished IDs.
    for (const [id, entry] of this.pending) if (stale.has(entry.pid)) this.discard(id);
    for (const [id, entry] of this.retry) if (stale.has(entry.pid)) this.retry.delete(id);
    for (const [id, module] of this.finished) {
      if (!stale.has(module.pid)) continue;
      this.reserved -= module.data.length;
      this.finished.delete(id);
    }
    this.state.modules = this.state.modules.filter(m => !stale.has(m.pid));
  }

  private discard(id: string) {
    const entry = this.pending.get(id);
    if (entry) {
      if (!this.finished.has(id)) this.unpublished--;
      this.reserved -= entry.reservation;
      this.pending.delete(id);
    }
  }

  // Preserve the latest version without retaining its failed or rejected payload.
  private remember(id: string, announcement: Announcement, allowBlocks = false) {
    this.retry.delete(id);
    if (!this.limits.maxModules) return;
    if (this.retry.size >= this.limits.maxModules) this.retry.delete(this.retry.keys().next().value!);
    this.retry.set(id, { ...announcement, allowBlocks });
  }

  private start(id: string, announcement: Announcement) {
    const { info, blockSize } = announcement;
    const reservation = Math.max(info.moduleSize, info.compression?.originalSize ?? 0);
    if (
      reservation > this.limits.maxModuleSize ||
      reservation > this.limits.maxTotalBytes - this.reserved ||
      (!this.finished.has(id) && this.unpublished + this.finished.size >= this.limits.maxModules) ||
      Math.ceil(info.moduleSize / blockSize) > 65536
    ) {
      this.state.rejectedModules++;
      this.remember(id, announcement);
      return;
    }
    if (!this.finished.has(id)) this.unpublished++;
    this.reserved += reservation;
    const builder = new ModuleBuilder(info.moduleVersion, info.moduleSize, blockSize);
    this.pending.set(id, { ...announcement, builder, reservation });
    this.retry.delete(id);
  }

  private wants(pid: number, moduleId: number) {
    return !this.options.requiredModules || this.state.components.some(c =>
      c.pid === pid && c.componentTag !== null && this.wanted.get(c.componentTag)?.has(moduleId));
  }

  private download(pid: number, section: Uint8Array) {
    // The assembler checks CRC-32. Checksum-mode DSM-CC is unsupported.
    if (!(section[1]! & 0x80)) return;
    const dii = parseDii(section);
    if (dii) {
      const { blockSize, downloadId } = dii;
      const event = dataEventIdOf(downloadId);
      const previous = this.dataEvents.get(pid);
      if (previous !== undefined && previous !== event) this.clearModules(new Set([pid]));
      this.dataEvents.set(pid, event);
      for (const info of dii.modules) {
        if (!this.wants(pid, info.moduleId)) continue;
        const id = key(pid, downloadId, info.moduleId);
        const current = this.pending.get(id)?.info ?? this.retry.get(id)?.info ?? this.finished.get(id);
        if (current) {
          // Eight-bit serial arithmetic, including 255 -> 0. Ignore ambiguous half-turns.
          const delta = (info.moduleVersion - current.moduleVersion) & 255;
          if (delta >= 128 || (delta === 0 && !this.retry.has(id))) continue;
        }
        this.discard(id);
        this.start(id, { pid, info, blockSize });
        if (this.pending.get(id)?.builder.complete) {
          this.finish(id, downloadId);
          if (this.checkComplete()) return;
        }
      }
      return;
    }
    const ddb = parseDdb(section);
    if (!ddb || !this.wants(pid, ddb.moduleId)) return;
    const id = key(pid, ddb.downloadId, ddb.moduleId);
    const retry = this.retry.get(id);
    if (retry?.allowBlocks && retry.info.moduleVersion === ddb.moduleVersion) this.start(id, retry);
    const entry = this.pending.get(id);
    if (!entry && this.finished.get(id)?.moduleVersion === ddb.moduleVersion) return;
    const { block, blockNumber } = ddb;
    if (
      !entry ||
      entry.info.moduleVersion !== ddb.moduleVersion ||
      block.length === 0 ||
      block.length !== Math.min(entry.blockSize, entry.info.moduleSize - blockNumber * entry.blockSize)
    ) {
      this.state.rejectedBlocks++;
      return;
    }
    if (entry.builder.add(blockNumber, block)) this.finish(id, ddb.downloadId);
  }

  private finish(id: string, downloadId: number) {
    const { pid, info, builder, blockSize } = this.pending.get(id)!;
    this.discard(id);
    const result = unpack(builder.data, info, this.limits.maxFilesPerModule);
    if (!result) {
      this.state.rejectedModules++;
      // Keep only bounded metadata so DDBs can retry without waiting for another DII.
      this.remember(id, { pid, info, blockSize }, true);
      return;
    }
    const module = { ...info, pid, downloadId, ...result };
    const previous = this.finished.get(id);
    if (previous) {
      this.reserved -= previous.data.length;
      this.state.modules[this.state.modules.indexOf(previous)] = module;
    } else {
      this.state.modules.push(module);
    }
    this.reserved += module.data.length;
    this.finished.set(id, module);
  }
}
