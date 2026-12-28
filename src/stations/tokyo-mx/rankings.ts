import { DataFormatError, UsageError } from "../../core/errors.js";
import { asOf, numeric, schema, text, ticker, topic } from "./shared.js";

export type RankingsOptions = { includeRaw?: boolean; type?: "volume" | "value" | "gainers" | "losers" | "sectors" | "all" };

function selection({ type = "all" }: RankingsOptions) {
  const selected = Object.entries(schema.topics.rankings.rankings)
    .filter(([, spec]) => type === "all" || spec.id === type);
  if (!selected.length) throw new UsageError("INVALID_RANKING", "Unknown TOKYO MX ranking");
  return selected;
}

export const rankings = topic("rankings", 35_000, (read, options: RankingsOptions) => {
  const lists = selection(options).map(([filename, spec]) => {
    const sectors = "sectorCount" in spec;
    const items = read(filename, sectors ? spec.sectorCount : 10).map(row => {
      const rank = row[0];
      if (typeof rank !== "number" || !rank)
        throw new DataFormatError("INVALID_RANK", "Invalid TOKYO MX ranking position");
      const name = text(row[1], true);
      const start = sectors ? 2 : 3;
      const priceRaw = text(row[start]), changeRaw = text(row[start + 1]), metricRaw = text(row[start + 2]);
      return {
        rank, ...(sectors ? { sector: name } : { code: ticker(row[2]), name }),
        price: numeric(priceRaw), change: numeric(changeRaw),
        metric: numeric(metricRaw), asOf: asOf(row[start + 3]),
        ...(options.includeRaw && { priceRaw, changeRaw, metricRaw }),
      };
    });
    return { type: spec.id, unit: spec.unit, items };
  });
  return { rankings: lists };
}, selection);
