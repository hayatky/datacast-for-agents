import { deflateSync } from "node:zlib";
import { crc32, withCrc } from "@danything/arib/psi";
import { expect, it } from "vitest";
import { CarouselCollector } from "../src/arib/carousel.js";

import { word, header, packet, pat, pmt, dii, ddb, first, last, capture } from "./synthetic-ts.js";

it("parses arbitrary chunks, selected service, SDT, TOT and raw files", async () => {
  const c = new CarouselCollector({ serviceId: 1 });
  const state = await c.collect([capture.subarray(0, 77), capture.subarray(77)]);
  expect(state.services).toMatchObject([
    { serviceId: 1, name: expect.stringMatching(/MX|ＭＸ/), dataComponentIds: [12] },
  ]);
  expect(state.tot).toEqual({ utc: "1970-01-01T00:00:00.000Z", jst: "1970-01-01T09:00:00.000+09:00" });
  expect(state.components).toEqual([{ serviceId: 1, pid: 257, componentTag: 64, dataComponentId: 12 }]);
  expect(state.modules[0]?.files[0]).toEqual({
    contentLocation: null,
    contentType: "text/plain",
    data: Uint8Array.of(1, 2, 3, 4, 5),
  });
  expect((await new CarouselCollector({ serviceId: 2 }).collect([capture])).modules).toHaveLength(0);
});

it("rejects incorrect identity, short blocks, oversized tails and out-of-range blocks", async () => {
  const c = new CarouselCollector();
  const bad = [
    ddb(0, [1, 2]),
    ddb(0, [1, 2, 3], 8),
    ddb(0, [1, 2, 3], 7, 4),
    ddb(0, [1, 2, 3], 7, 3, 4),
    ddb(1, [4]),
    ddb(1, [4, 5, 6]),
    ddb(2, [6]),
  ];
  await c.collect([pat, pmt, dii(), ...bad.map((b, i) => packet(257, b, i + 1)), last]);
  expect(c.state.modules).toHaveLength(0);
  expect(c.state.rejectedBlocks).toBe(bad.length);
  c.feed(first);
  expect(c.state.modules[0]?.data).toEqual(Uint8Array.of(1, 2, 3, 4, 5));
});

it("drops a split section after a CC gap and recovers on retransmission", async () => {
  const section = ddb(0, Array(200).fill(7));
  const start = packet(257, section.subarray(0, 183), 1);
  const c = new CarouselCollector();
  await c.collect([pat, pmt, dii(200, 200), start, packet(257, section.subarray(183), 3, false)]);
  expect(c.state.discontinuities).toBe(1);
  expect(c.state.modules).toHaveLength(0);
  await c.collect([start, packet(257, section.subarray(183), 2, false)]);
  expect(c.state.modules[0]?.data).toHaveLength(200);
});

it("stops within a chunk and closes the iterator before reading more", async () => {
  let closed = false;
  function* source() {
    try {
      yield Buffer.concat([capture, packet(257, ddb(2, [0], 8), 3)]);
      throw new Error("Read past completion");
    } finally {
      closed = true;
    }
  }
  const c = new CarouselCollector({ isComplete: (s) => s.modules.length === 1 });
  await c.collect(source());
  expect(closed).toBe(true);
  expect(c.feed(capture)).toBe(true);
  expect(c.state.rejectedBlocks).toBe(0);
});

it.each([{ maxModuleSize: 4 }, { maxTotalBytes: 4 }, { maxModules: 0 }])(
  "limits allocations %o",
  async (options) => {
    const state = await new CarouselCollector(options).collect([capture]);
    expect(state.modules).toHaveLength(0);
    expect(state.rejectedModules).toBe(1);
  },
);

it("validates zlib output size before publishing", async () => {
  const bytes = deflateSync("hello");
  for (const size of [4, 5, 6]) {
    const state = await new CarouselCollector().collect([
      pat,
      pmt,
      dii(bytes.length, 32, size),
      packet(257, ddb(0, [...bytes]), 1),
    ]);
    expect(state.modules.length).toBe(size === 5 ? 1 : 0);
    if (size === 5) expect(state.modules[0]?.data.toString()).toBe("hello");
  }
});

it("extracts binary multipart files with their content locations", async () => {
  const body = Buffer.from(
    "Content-Type: multipart/mixed; boundary=X\r\n\r\n--X\r\nContent-Location: a.btb\r\nContent-Type: application/octet-stream\r\n\r\n\x00\xff\r\n--X--\r\n",
    "latin1",
  );
  const state = await new CarouselCollector().collect([
    pat,
    pmt,
    dii(body.length, 150, undefined, "multipart/mixed"),
    packet(257, ddb(0, [...body]), 1),
  ]);
  expect(state.modules[0]?.files).toEqual([
    {
      contentLocation: "a.btb",
      contentType: "application/octet-stream",
      data: Buffer.from([0, 255]),
    },
  ]);
});

it("keeps an empty Content-Location on a resource list alongside a named file", async () => {
  const body = Buffer.from(
    "Content-Type: multipart/mixed; boundary=X\r\n\r\n" +
      "--X\r\nContent-Location: \r\nContent-Type: application/x-arib-resourcelist\r\n\r\nlist\r\n" +
      "--X\r\nContent-Location: startup.bml\r\nContent-Type: text/x-arib-bml\r\n\r\nbml\r\n--X--\r\n",
  );
  const state = await new CarouselCollector().collect([
    pat,
    pmt,
    dii(body.length, 150, undefined, "multipart/mixed"),
    packet(257, ddb(0, [...body.subarray(0, 150)]), 1),
    packet(257, ddb(1, [...body.subarray(150)]), 2),
  ]);
  expect(state.rejectedModules).toBe(0);
  expect(state.modules[0]?.files).toEqual([
    { contentLocation: "", contentType: "application/x-arib-resourcelist", data: Buffer.from("list") },
    { contentLocation: "startup.bml", contentType: "text/x-arib-bml", data: Buffer.from("bml") },
  ]);
});

it("ignores repeated payload and adaptation-only packets mid-section", async () => {
  const section = ddb(0, Array(200).fill(7));
  const start = packet(257, section.subarray(0, 183), 15);
  const adaptation = Buffer.alloc(188, 255);
  adaptation.set([0x47, 1, 1, 0x2f, 183, 0]);
  const state = await new CarouselCollector().collect([
    pat, pmt, dii(200, 200), start, start, adaptation, packet(257, section.subarray(183), 0, false),
  ]);
  expect(state.modules[0]?.data).toHaveLength(200);
  expect(state.discontinuities).toBe(1); // Initial jump from DII counter 0 to 15 only.
});

it("supersedes incomplete versions under both limits and ignores delayed announcements", async () => {
  const c = new CarouselCollector({ maxModules: 1, maxTotalBytes: 5 });
  await c.collect([
    pat, pmt, dii(), first, dii(5, 3, undefined, undefined, 4, 2),
    packet(257, ddb(1, [4, 5]), 3),
    packet(257, ddb(0, [6, 7, 8], 7, 4), 4),
    packet(257, ddb(1, [9, 10], 7, 4), 5),
  ]);
  expect(c.state.rejectedModules).toBe(0);
  expect(c.state.modules.map((m) => m.moduleVersion)).toEqual([4]);
  await c.collect([dii(), first, last]);
  expect(c.state.modules.map((m) => m.moduleVersion)).toEqual([4]);
  expect(c.state.modules[0]?.data).toEqual(Uint8Array.of(6, 7, 8, 9, 10));
});

it("replaces a finished version across wraparound and rejects stale DII even with spare capacity", async () => {
  const c = new CarouselCollector();
  await c.collect([pat, pmt]);
  for (const v of [255, 0, 255]) {
    await c.collect([dii(1, 1, undefined, undefined, v), packet(257, ddb(0, [v], 7, v), 1)]);
  }
  expect(c.state.modules.map((m) => m.moduleVersion)).toEqual([0]);
});

it("releases failed inflation reservations and accepts retransmitted blocks", async () => {
  const bytes = deflateSync("hello");
  const c = new CarouselCollector({ maxModules: 1, maxTotalBytes: bytes.length });
  await c.collect([pat, pmt, dii(bytes.length, 32, 5), packet(257, ddb(0, Array(bytes.length).fill(0)), 1)]);
  expect(c.state.rejectedModules).toBe(1);
  expect(c.state.modules).toHaveLength(0);
  c.feed(packet(257, ddb(0, [...bytes]), 2));
  expect(c.state.modules[0]?.data.toString()).toBe("hello");
});

it("shares multipart storage, enforces file limits and retries malformed multipart", async () => {
  const part = "--X\r\nContent-Location: a\r\nContent-Type: a/b\r\n\r\nx\r\n";
  const bytes = Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n" + part.repeat(2) + "--X--");
  const intro = [pat, pmt, dii(bytes.length, 160, undefined, "multipart/mixed")];
  const good = packet(257, ddb(0, [...bytes]), 2);
  const limited = await new CarouselCollector({ maxFilesPerModule: 1 }).collect([...intro, good]);
  expect(limited.rejectedModules).toBe(1);
  expect(limited.modules).toHaveLength(0);
  const c = new CarouselCollector({ maxFilesPerModule: 2, maxTotalBytes: bytes.length });
  await c.collect([...intro, packet(257, ddb(0, Array(bytes.length).fill(0)), 1), good]);
  expect(c.state.rejectedModules).toBe(1);
  const module = c.state.modules[0]!;
  expect(module.files).toHaveLength(2);
  for (const file of module.files) expect(file.data.buffer).toBe(module.data.buffer);
});

function serviceMap(serviceId: number, pmtPid: number, pid?: number) {
  const streams = pid === undefined ? [] : [13, ...word(0xe000 | pid), 0xf0, 0];
  return packet(pmtPid, withCrc([2, 0, 0, ...word(serviceId), 0xc3, 0, 0, 0xff, 0xff, 0xf0, 0, ...streams]));
}

it("drops removed PMT PIDs, reservations and continuity state before reuse", async () => {
  const c = new CarouselCollector({ maxModules: 1, maxTotalBytes: 5 });
  await c.collect([pat, pmt, dii(), first, serviceMap(1, 256), last, dii(), pmt, last]);
  expect(c.state.modules).toHaveLength(0);
  expect(c.state.discontinuities).toBe(0);
  await c.collect([serviceMap(1, 256, 258), dii(5, 3, undefined, undefined, 3, 0, 258),
    packet(258, ddb(0, [1, 2, 3]), 1), packet(258, ddb(1, [4, 5]), 2)]);
  expect(c.state.modules.map((m) => m.pid)).toEqual([258]);
  expect(c.state.rejectedModules).toBe(0);
});

it("invalidates shared PID data when its service set changes", async () => {
  const both = packet(0, withCrc([...header(0), 0, 1, 0xe1, 0, 0, 2, 0xe1, 3]));
  const empty = packet(0, withCrc(header(0)));
  const c = new CarouselCollector();
  await c.collect([both, pmt, serviceMap(2, 259, 257), dii(), first, serviceMap(1, 256), last]);
  expect(c.state.modules).toHaveLength(0);
  await c.collect([dii(), first, last]);
  expect(c.state.modules).toHaveLength(1);
  await c.collect([empty, pmt, dii(1, 1, undefined, undefined, 4), packet(257, ddb(0, [1], 7, 4), 1)]);
  expect(c.state.services).toEqual([]);
  expect(c.state.components).toEqual([]);
  expect(c.state.modules).toEqual([]);
});

it.each(["remap", "remove and restore"])("evicts published modules on PID %s", async change => {
  const c = new CarouselCollector({ maxModules: 1, maxTotalBytes: 5 });
  await c.collect([capture, pmt]);
  expect(c.state.modules).toHaveLength(1);
  const remap = packet(256, withCrc([...header(2), 0xe1, 1, 0xf0, 0, 13, 0xe1, 1, 0xf0, 3, 0x52, 1, 0x41]));
  await c.collect(change === "remap" ? [remap] : [serviceMap(1, 256), pmt]);
  expect(c.state.components[0]?.componentTag).toBe(change === "remap" ? 0x41 : 0x40);
  expect(c.state.modules).toEqual([]);
  await c.collect([dii(), packet(257, ddb(0, [9, 8, 7]), 1), last]);
  expect(c.state.modules[0]?.data).toEqual(Uint8Array.of(9, 8, 7, 4, 5));
  expect(c.state.rejectedModules).toBe(0);
});

it.each(["checksum", "bad CRC"])("rejects %s in either DII or DDB", async mode => {
  for (const index of [0, 1]) {
    const packets = [dii(), first, last];
    const copy = Buffer.from(packets[index]!);
    if (mode === "checksum") {
      copy[6] = copy[6]! & 0x7f;
      const end = 8 + (copy.readUInt16BE(6) & 0xfff) - 4;
      copy.writeUInt32BE(crc32(copy.subarray(5, end)), end);
    } else copy[12] = copy[12]! ^ 1;
    packets[index] = copy;
    expect((await new CarouselCollector().collect([pat, pmt, ...packets])).modules).toEqual([]);
  }
});

it("ignores a refreshed PCR on a duplicate continuation packet", async () => {
  const section = ddb(0, Array(400).fill(7));
  const mid = Buffer.alloc(188);
  mid.set([0x47, 1, 1, 0x32, 7, 0x10, 0, 0, 0, 0, 0x7e, 0]);
  mid.set(section.subarray(183, 359), 12);
  const duplicate = Buffer.from(mid);
  duplicate[11] = 1;
  const state = await new CarouselCollector().collect([
    pat, pmt, dii(400, 400), packet(257, section.subarray(0, 183), 1),
    mid, duplicate, packet(257, section.subarray(359), 3, false),
  ]);
  expect(state.discontinuities).toBe(0);
  expect(state.modules[0]?.data).toHaveLength(400);
});

it("discards a partial section on discontinuity_indicator and accepts a new counter", async () => {
  const section = ddb(0, Array(200).fill(7));
  const reset = Buffer.alloc(188, 255);
  reset.set([0x47, 1, 1, 0x21, 183, 0x80]);
  const c = new CarouselCollector();
  await c.collect([pat, pmt, dii(200, 200), packet(257, section.subarray(0, 183), 1), reset,
    packet(257, section.subarray(183), 9, false)]);
  expect(c.state.modules).toHaveLength(0);
  await c.collect([packet(257, section.subarray(0, 183), 10), packet(257, section.subarray(183), 11, false)]);
  expect(c.state.discontinuities).toBe(1);
  expect(c.state.modules[0]?.data).toHaveLength(200);
});

it("waits for the full PAT before releasing a removed service's pending module", async () => {
  const c = new CarouselCollector({ maxModules: 1, maxTotalBytes: 5 });
  const part = (n: number, service: number, pid: number) =>
    packet(0, withCrc([0, 0, 0, 0, 1, 0xc3, n, 1, ...word(service), ...word(0xe000 | pid)]));
  await c.collect([pat, pmt, dii(), first, part(0, 2, 259)]);
  expect(c.state.components.map((component) => component.pid)).toEqual([257]);
  await c.collect([
    part(1, 3, 260), last, serviceMap(2, 259, 258), dii(5, 3, undefined, undefined, 3, 0, 258),
    packet(258, ddb(0, [1, 2, 3]), 1), packet(258, ddb(1, [4, 5]), 2),
  ]);
  expect(c.state.services.map((service) => service.serviceId)).toEqual([2, 3]);
  expect(c.state.modules.map((module) => module.pid)).toEqual([258]);
  expect(c.state.rejectedModules).toBe(0);
});

it("charges only the retained inflated bytes when admitting another module", async () => {
  const bytes = deflateSync("hello");
  for (const extra of [0, 1]) {
    const size = bytes.length - 5 + extra;
    const state = await new CarouselCollector({ maxTotalBytes: bytes.length }).collect([
      pat, packet(256, withCrc([...header(2), 0xe1, 1, 0xf0, 0, 13, 0xe1, 1, 0xf0, 0, 13, 0xe1, 2, 0xf0, 0])),
      dii(bytes.length, 32, 5), packet(257, ddb(0, [...bytes]), 1),
      dii(size, 32, undefined, undefined, 3, 0, 258),
      packet(258, ddb(0, Array(size).fill(1)), 1),
    ]);
    expect(state.rejectedModules).toBe(extra);
    expect(state.modules).toHaveLength(2 - extra);
  }
});

it("ignores unrelated carousel PIDs and modules before validation or allocation", async () => {
  const streams = [0x50, 0x60].flatMap((tag, i) => [13, 0xe1, i + 1, 0xf0, 3, 0x52, 1, tag]);
  const map = packet(256, withCrc([...header(2), 0xe1, 1, 0xf0, 0, ...streams]));
  const collector = new CarouselCollector({
    requiredModules: [{ componentTag: 0x50, moduleId: 4096 }], maxTotalBytes: 3, maxModules: 1,
  });
  const state = await collector.collect([
    pat, map,
    dii(3, 3, undefined, undefined, 3, 0, 258, 4096),
    packet(258, ddb(0, [9, 9, 9], 7, 3, 4096), 9),
    dii(3, 3, 3, "multipart/mixed", 3, 0, 257, 4097),
    packet(257, ddb(0, [0, 0, 0], 7, 3, 4097), 1),
    dii(3, 3, undefined, undefined, 3, 2, 257, 4096),
    packet(257, ddb(0, [1, 2, 3], 7, 3, 4096), 3),
  ]);
  expect(state.components).toMatchObject([{ pid: 257, componentTag: 0x50 }]);
  expect(state.modules).toMatchObject([{ pid: 257, moduleId: 4096 }]);
  expect(state).toMatchObject({ discontinuities: 0, rejectedBlocks: 0, rejectedModules: 0 });
  const empty = await new CarouselCollector({ requiredModules: [] }).collect([capture]);
  expect(empty.components).toEqual([]);
  expect(empty.modules).toEqual([]);
});

it("bounds folded multipart headers and ignores boundary-like bytes in files", async () => {
  const part = "--XYZ \t\r\nContent-Location: a\r\nContent-Type: a/b\r\n\r\nx\r\n--XYZmore\r\n";
  const data = Buffer.from('Content-Type: multipart/mixed;\r\n boundary="XYZ"\r\n\r\n' + part.repeat(4) + "--XYZ--");
  const source = [pat, pmt, dii(data.length, 150, undefined, "multipart/mixed")];
  for (let i = 0; i < data.length; i += 150)
    source.push(packet(257, ddb(i / 150, [...data.subarray(i, i + 150)]), 1 + i / 150));
  const limited = await new CarouselCollector({ maxFilesPerModule: 3 }).collect(source);
  expect(limited).toMatchObject({ rejectedModules: 1, modules: [] });
  const allowed = await new CarouselCollector({ maxFilesPerModule: 4 }).collect(source);
  expect(allowed.modules[0]?.files).toHaveLength(4);
  expect(allowed.modules[0]?.files[0]?.data.toString()).toBe("x\r\n--XYZmore");
});

it.each([false, true])("invalidates a removed selected service (completed=%s)", async completed => {
  const c = new CarouselCollector({ serviceId: 1, maxModules: 1, maxTotalBytes: 5 });
  const removed = packet(0, withCrc([0, 0, 0, 0, 1, 0xc3, 0, 0, 0, 2, 0xe1, 3]), 1);
  await c.collect([pat, pmt, dii(), first]);
  if (completed) c.feed(last);
  expect(c.state.modules).toHaveLength(completed ? 1 : 0);
  await c.collect([removed, last]);
  expect(c.state).toMatchObject({ services: [], components: [], modules: [] });
  await c.collect([pat, pmt, dii(), last]);
  expect(c.state.modules).toHaveLength(0);
  c.feed(first);
  expect(c.state.modules).toHaveLength(1);
  expect(c.state.rejectedModules).toBe(0);
});

it.each([
  ["false closing line", "--X\r\n", "abc\r\n--X--junk\r\ndef", "\r\n--X--"],
  ["transport padding", "--X \t\r\n", "abc", "\r\n--X--\t \r\n"],
  ["mid-line preamble", "preamble --X\r\n--X\r\n", "abc", "\r\n--X--"],
  ["no preamble", "--X\r\n", "abc", "\r\n--X--"],
  ["bare LF before a false closing delimiter", "--X\r\n", "abc\n--X--\r\ndef", "\r\n--X--"],
  ["bare LF after a false closing delimiter", "--X\r\n", "abc\r\n--X--\ndef", "\r\n--X--"],
  ["bare LF after a false intermediate delimiter", "--X\r\n", "abc\r\n--X\ndef", "\r\n--X--"],
] as const)("checks multipart delimiter lines with %s", async (_scenario, open, body, end) => {
  const data = Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n" +
    open + "Content-Location: a\r\nContent-Type: a/b\r\n\r\n" + body + end);
  const state = await new CarouselCollector().collect([
    pat, pmt, dii(data.length, 150, undefined, "multipart/mixed"), packet(257, ddb(0, [...data]), 1),
  ]);
  expect(state.modules[0]?.files.map(file => file.data.toString())).toEqual([body]);
});

it.each([
  ["--X\r\n", "\r\n\r\n", ""],
  ["--X\r\n", "\r\n\r\n", "\r\n--X--junk"],
  ["--X\n", "\r\n\r\n", "\r\n--X--"],
  ["preamble\n--X\r\n", "\r\n\r\n", "\r\n--X--"],
  ["--X\r\n", "\n\n", "\r\n--X--"],
])("rejects invalid multipart framing (%j, %j, %j)", async (open, separator, tail) => {
  const data = Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n" +
    open + "Content-Location: a\r\nContent-Type: a/b" + separator + "abc" + tail);
  const state = await new CarouselCollector().collect([
    pat, pmt, dii(data.length, 150, undefined, "multipart/mixed"), packet(257, ddb(0, [...data]), 1),
  ]);
  expect(state).toMatchObject({ rejectedModules: 1, modules: [] });
});

it("replaces only the changed PID's data event, retaining concurrent downloads until then", async () => {
  const both = packet(0, withCrc([...header(0), 0, 1, 0xe1, 0, 0, 2, 0xe1, 3]));
  const c = new CarouselCollector({ maxModules: 3, maxTotalBytes: 3 });
  const next = 0x10000007;
  await c.collect([both, pmt, serviceMap(2, 259, 258),
    dii(1, 1, undefined, undefined, 3, 0, 258), packet(258, ddb(0, [1]), 1),
    dii(1, 1), packet(257, ddb(0, [2]), 1),
    dii(1, 1, undefined, undefined, 3, 2, 257, 2, 8), packet(257, ddb(0, [3], 8), 3)]);
  expect(c.state.modules.map(m => [m.pid, m.downloadId])).toEqual([[258, 7], [257, 7], [257, 8]]);
  c.feed(dii(2, 2, undefined, undefined, 3, 4, 257, 2, next));
  expect(c.state.modules.map(m => m.pid)).toEqual([258]);
  c.feed(packet(257, ddb(0, [4, 5], next), 5));
  expect(c.state.modules).toMatchObject([{ pid: 258 }, { pid: 257, downloadId: next, data: Uint8Array.of(4, 5) }]);
  expect(c.state.rejectedModules).toBe(0);
});

it("releases pending slots and rejects old blocks including retries after an event switch", async () => {
  const next = 0x10000007;
  const state = await new CarouselCollector({ maxModules: 1, maxTotalBytes: 5 }).collect([
    pat, pmt, dii(1, 1, 1), packet(257, ddb(0, [0]), 1),
    dii(5, 3, undefined, undefined, 3, 2, 257, 3), packet(257, ddb(0, [1, 2, 3], 7, 3, 3), 3),
    dii(5, 5, undefined, undefined, 3, 4, 257, 2, next),
    packet(257, ddb(0, [0]), 5), packet(257, ddb(1, [4, 5], 7, 3, 3), 6),
    packet(257, ddb(0, [6, 7, 8, 9, 10], next), 7),
  ]);
  expect(state.modules).toMatchObject([{ downloadId: next }]);
  expect(state.rejectedModules).toBe(1);
  expect(state.rejectedBlocks).toBe(2);
});
