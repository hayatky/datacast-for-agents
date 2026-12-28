import { DataFormatError } from "../../core/errors.js";
import { asOf, schema, text, topic } from "./shared.js";

export const fx = topic("fx", 25_000, (read, { includeRaw }: { includeRaw?: boolean }) => {
  const pairs = schema.topics.fx.rows;
  const items = read("12seg-kawase.btb", pairs.length).map(([range, reserved, stamp], i) => {
    if (text(reserved)) throw new DataFormatError("INVALID_FX_LAYOUT", "Unexpected FX column");
    const raw = text(range);
    const match = /^\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*$/.exec(raw);
    return { pair: pairs[i]!, lower: match ? Number(match[1]) : null,
      upper: match ? Number(match[2]) : null, ...((includeRaw || !match) && { raw }), asOf: asOf(stamp) };
  });
  return { items };
});
