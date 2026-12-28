import { DataFormatError, UsageError } from "../../core/errors.js";
import { limit } from "../../core/options.js";
import { asOf, numeric, schema, text, ticker, topic } from "./shared.js";

export type StocksOptions = {
  codes?: string[];
  market?: "prime" | "standard" | "growth" | "etf";
  query?: string;
  limit?: number;
  all?: boolean;
  includeRaw?: boolean;
};

const segments = Object.entries(schema.topics.stocks.segments);
function selection(options: StocksOptions) {
  const { codes, market, query, all } = options;
  const selected = market === "etf" ? "etf_reit" : market;
  if (market !== undefined && !["prime", "standard", "growth", "etf"].includes(market))
    throw new UsageError("INVALID_MARKET", "Expected prime, standard, growth or etf");
  if (codes !== undefined && (!Array.isArray(codes) || codes.some(c => typeof c !== "string" || !/^[A-Z0-9]{4,5}$/i.test(c))))
    throw new UsageError("INVALID_CODES", "Expected ticker codes of 4 or 5 characters");
  if ((query !== undefined && typeof query !== "string") || (all !== undefined && typeof all !== "boolean"))
    throw new UsageError("INVALID_FILTER", "Expected a string query and boolean all");
  const requested = new Set(codes?.map(c => c.toUpperCase()));
  const missing = new Set(requested);
  const needle = query?.toUpperCase();
  const cap = limit(options.limit, requested.size || all ? Infinity : 50);
  return { requested, missing, needle, cap, selected };
}

export const stocks = topic("stocks", 35_000, (read, options: StocksOptions) => {
  const { requested, missing, needle, cap, selected } = selection(options);
  const available = segments.flatMap(([key, { suffix, id }]) => {
    const sectors = new Map<string, string>();
    for (const [sector, code] of read(`12seg-gyoushu-${suffix}.btb`)) {
      const symbol = ticker(code);
      if (sectors.has(symbol)) throw new DataFormatError("DUPLICATE_SECTOR", "Duplicate sector entry");
      sectors.set(symbol, text(sector, true));
    }
    const rows = read(`12seg-kobetsu-kabuka-${suffix}.btb`, sectors.size);
    return rows.map(row => {
      const code = ticker(row[0]);
      const name = text(row[1], true);
      const marketCode = row[2];
      const sector = sectors.get(code);
      if (!sector || marketCode !== Number(key))
        throw new DataFormatError("INVALID_STOCK", "Missing sector or mismatched market", { code });
      sectors.delete(code);
      const priceRaw = text(row[4]), changeRaw = text(row[5]), volumeRaw = text(row[6]);
      const openRaw = text(row[7]), highRaw = text(row[8]), lowRaw = text(row[9]);
      return {
        code, name, market: id, marketCode, sector, asOf: asOf(row[3]),
        price: numeric(priceRaw), change: numeric(changeRaw),
        volume: numeric(volumeRaw), open: numeric(openRaw),
        high: numeric(highRaw), low: numeric(lowRaw),
        ...(options.includeRaw && { priceRaw, changeRaw, volumeRaw, openRaw, highRaw, lowRaw }),
      };
    });
  });
  const matches = available.filter(({ code, name, sector, market }) => {
    const symbol = code.toUpperCase();
    missing.delete(symbol);
    return (!requested.size || requested.has(symbol)) && (!selected || selected === market) &&
      (!needle || symbol.startsWith(needle) || name.toUpperCase().includes(needle) ||
        sector.toUpperCase().includes(needle));
  });
  return {
    totalAvailable: available.length, totalMatched: matches.length, truncated: matches.length > cap,
    delayNotice: "Delayed (~15 min per TOKYO MX manual)",
    ...(requested.size ? { notFoundCodes: [...missing] } : {}),
    items: matches.slice(0, cap),
  };
}, selection);
