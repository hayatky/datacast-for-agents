import { isHyphenatedPostalCode, matchesZipField, normalizePostalCode } from "../../arib/zip-code.js";
import { BinaryTable, type BinaryTableValue } from "../../arib/binary-table.js";
import type { CarouselState } from "../../arib/carousel.js";
import { DataFormatError, UsageError } from "../../core/errors.js";
import { loadSchema } from "../../core/schema-loader.js";
import type { ExtractionOptions, ModuleKey, TopicExtractor } from "../../core/types.js";

export const schema = loadSchema("nhk-g-tokyo");
export type Row = BinaryTableValue[];
type Topic = keyof typeof schema.topics;

export function invalid(table: string): never {
  throw new DataFormatError("INVALID_BTB", `Unexpected NHK table layout: ${table}`, { table });
}

export function num(row: Row, i: number) {
  const value = row[i];
  return typeof value === "number" ? value : invalid(`numeric column ${i}`);
}

export function str(row: Row, i: number) {
  const value = row[i];
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n") : invalid(`string column ${i}`);
}

export function lookup<T>(map: Readonly<Record<string, T>>, code: number) {
  return map[code] ?? null;
}

export function option(options: ExtractionOptions, name: string) {
  const value = options[name];
  if (value === undefined) return "";
  if (typeof value !== "string" || !value.trim()) throw new UsageError("INVALID_OPTION", name);
  return value.trim();
}

export function findModule(state: CarouselState, { componentTag, moduleId }: ModuleKey) {
  return state.modules.find(m => m.moduleId === moduleId &&
    state.components.some(c => c.pid === m.pid && c.componentTag === componentTag &&
      schema.acceptedServiceIds.includes(c.serviceId)));
}

export function reader(state: CarouselState, topic: Topic, decode?: (bytes: Uint8Array) => string) {
  return (name: string, id?: number): Row[] => {
    const template = name.replace(/^news\d+\.btb$/, "news{n}.btb");
    const spec = schema.topics[topic].modules.find(m =>
      (id === undefined || id === m.moduleId) && Object.hasOwn(m.tables, template));
    if (!spec) return invalid(name);
    const files = findModule(state, spec)?.files.filter(f => f.contentLocation === name);
    if (files && files.length > 1) return invalid(name);
    const file = files?.[0];
    if (!file?.data.length)
      throw new DataFormatError("MISSING_BTB", `Missing or empty NHK table: ${name}`,
        { componentTag: spec.componentTag, moduleId: spec.moduleId, name });
    try {
      const structure = (spec.tables as Record<string, string | undefined>)[template]!;
      return new BinaryTable(file.data, structure, { decode, strictRowLength: true }).rows;
    } catch (cause) {
      throw new DataFormatError("INVALID_BTB", `Cannot decode NHK table: ${name}`, { name }, { cause });
    }
  };
}
export type ReadTable = ReturnType<typeof reader>;

export function extractor<T>(topic: Topic,
  select: (options: ExtractionOptions) => (key: ModuleKey) => boolean,
  decode: TopicExtractor<T>["decode"],
) {
  const requiredModules = (options: ExtractionOptions) => schema.topics[topic].modules
    .filter(select(options)).map(({ componentTag, moduleId }) => ({ componentTag, moduleId }));
  return {
    defaultTimeoutMs: topic === "news" ? 20_000 : 25_000,
    requiredModules,
    isComplete: (state: CarouselState, options: ExtractionOptions, required = requiredModules(options)) =>
      required.every(key => findModule(state, key)),
    decode,
  } satisfies Omit<TopicExtractor<T>, "description" | "options">;
}

export function city(row: Row) {
  // Columns 3 and 4 are separate area labels, not municipality suffixes.
  return {
    cityCode: num(row, 0), prefecture: str(row, 1), city: str(row, 2),
    pinpointCode: num(row, 5), areaCode: num(row, 7), warningCode: num(row, 8),
  };
}

export function locationOptions(options: ExtractionOptions) {
  if (options.region !== undefined && options.postalCode !== undefined)
    throw new UsageError("CONFLICTING_OPTIONS", "Cannot specify both --region and --postal-code");
  const region = option(options, "region");
  if (options.postalCode === undefined && !isHyphenatedPostalCode(region)) return { region };
  const raw = options.postalCode === undefined ? region : options.postalCode;
  if (typeof raw !== "string") throw new UsageError("INVALID_POSTAL_CODE");
  return { postalCode: normalizePostalCode(raw), region: "" };
}

export function citiesFor(read: ReadTable, postalCode?: string) {
  const rows = read("city-yubin.btb");
  if (!postalCode) return rows.map(city);
  const matches = rows.filter(row => {
    const zipBytes = row[11];
    if (!(zipBytes instanceof Uint8Array)) invalid("city-yubin.btb");
    return matchesZipField(zipBytes, postalCode);
  });
  if (!matches.length) throw new UsageError("INVALID_POSTAL_CODE", "Unknown NHK postal code");
  return matches.map(city);
}
