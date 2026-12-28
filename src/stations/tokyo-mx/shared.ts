import { BinaryTable, BinaryTableError, type BinaryTableValue } from "../../arib/binary-table.js";
import type { CarouselState } from "../../arib/carousel.js";
import { DataFormatError } from "../../core/errors.js";
import { loadSchema } from "../../core/schema-loader.js";
import type { ExtractionOptions, TopicExtractor } from "../../core/types.js";

export const schema = loadSchema("tokyo-mx");
type ReadTable = (filename: string, count?: number) => BinaryTableValue[][];

export function topic<T>(
  key: keyof typeof schema.topics,
  defaultTimeoutMs: number,
  extract: (read: ReadTable, options: ExtractionOptions) => T,
  validate?: (options: ExtractionOptions) => void,
): Omit<TopicExtractor<T>, "description" | "options"> {
  const { componentTag, moduleId, tables } = schema.topics[key].modules[0]!;
  const structures: Record<string, string> = tables;
  const find = (state: CarouselState) => state.modules.find(m =>
    m.moduleId === moduleId && state.components.some(c =>
      c.pid === m.pid && c.componentTag === componentTag && schema.acceptedServiceIds.includes(c.serviceId)));

  return {
    defaultTimeoutMs,
    requiredModules(options) {
      validate?.(options);
      return [{ componentTag, moduleId }];
    },
    isComplete: state => !!find(state),
    decode(state, options) {
      const module = find(state);
      if (!module) throw new DataFormatError("REQUIRED_MODULES_MISSING", "Missing TOKYO MX module", { componentTag, moduleId });
      const read: ReadTable = (filename, count) => {
        const files = module.files.filter(f => f.contentLocation === filename);
        const structure = structures[filename];
        if (!structure || files.length !== 1)
          throw new DataFormatError("INVALID_TABLE", `Expected one copy of ${filename}`);
        try {
          const { rows } = new BinaryTable(files[0]!.data, structure, { strictRowLength: true });
          if (!rows.length || (count !== undefined && rows.length !== count))
            throw new DataFormatError("INVALID_ROW_COUNT", `Unexpected row count in ${filename}`, { count, actual: rows.length });
          return rows;
        } catch (cause) {
          if (!(cause instanceof BinaryTableError)) throw cause;
          throw new DataFormatError("INVALID_TABLE", `Malformed ${filename}`, { row: cause.rowIndex }, { cause });
        }
      };
      return { data: extract(read, options), publishedAt: null };
    },
  };
}

export function text(value: BinaryTableValue | undefined, required = false) {
  if (typeof value !== "string" || (required && !value.trim()))
    throw new DataFormatError("INVALID_FIELD", "Expected a TOKYO MX text field");
  return value;
}

export function ticker(value: BinaryTableValue | undefined) {
  const code = text(value);
  if (!/^[a-z0-9]{4,5}$/i.test(code))
    throw new DataFormatError("INVALID_TICKER", "Invalid TOKYO MX ticker");
  return code;
}

export function asOf(value: BinaryTableValue | undefined) {
  const stamp = text(value).trim();
  return !stamp || stamp === "-" ? null : stamp;
}

export function numeric(raw: string) {
  const value = raw.trim();
  if (!value || value === "-") return null;
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw new DataFormatError("INVALID_NUMBER", "Invalid TOKYO MX number");
  return Number(value.replaceAll(",", ""));
}
