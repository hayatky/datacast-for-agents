import { asOf, numeric, schema, text, topic } from "./shared.js";

const names = new Map([
  ["nikkei225", "Nikkei 225"],
  ["topix", "TOPIX"],
  ["nikkei225_futures", "Nikkei 225 Futures"],
]);

export const indices = topic("indices", 25_000, (read, { includeRaw }: { includeRaw?: boolean }) => {
  const ids = schema.topics.indices.rows;
  const items = read("12seg-shisuu.btb", ids.length).map(([value, change, stamp], i) => {
    const id = ids[i]!;
    const valueRaw = text(value), changeRaw = text(change);
    return { id, name: names.get(id)!, value: numeric(valueRaw),
      change: numeric(changeRaw), ...(includeRaw && { valueRaw, changeRaw }), asOf: asOf(stamp) };
  });
  return { items };
});
