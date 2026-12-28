import { limit } from "../../core/options.js";
import { schema, text, topic } from "./shared.js";

export const news = topic("news", 60_000, (read, options: { limit?: number }) => {
  const rows = read("mxt-news.btb");
  const items = rows.slice(0, limit(options.limit, rows.length))
    .map(([headline], index) => ({ index, headline: text(headline, true) }));
  return { provider: schema.topics.news.provider, total: rows.length, items };
}, options => limit(options.limit, Infinity));
