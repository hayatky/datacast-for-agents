import { limit } from "../../core/options.js";
import { UsageError } from "../../core/errors.js";
import type { ExtractionOptions } from "../../core/types.js";
import { extractor, invalid, num, option, reader, schema, str } from "./shared.js";

export type NewsOptions = {
  scope?: "national" | "local" | "all";
  region?: string;
  headlinesOnly?: boolean;
  limit?: number;
  all?: boolean;
};

type Article = {
  scope: "national" | "local";
  region?: string;
  regionName?: string;
  id: string | null;
  title: string;
  updatedLabel: string | null;
  publishedAt: string | null;
  isTop: boolean;
  pageCount?: number;
  body?: string;
};

function selection(options: ExtractionOptions) {
  const { scope = "national" } = options;
  if (scope !== "national" && scope !== "local" && scope !== "all")
    throw new UsageError("INVALID_SCOPE", "Expected national, local or all");
  const cap = limit(options.limit, options.all || options.headlinesOnly ? Infinity : 10);
  const region = scope === "national" ? "" : option(options, "region").toLowerCase();
  const regions = scope === "national" ? [] : schema.topics.news.regions.filter(r =>
    !region || r.id === region || r.name === region || r.name.replace(/の?ニュース$/, "") === region);
  if (scope !== "national" && !regions.length) throw new UsageError("INVALID_REGION", "Unknown NHK news region");
  return { scope, regions, region, limit: cap, headlines: options.headlinesOnly === true };
}

function timestamp(value: string) {
  if (!/^(?:\d{14}|\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}-\d{2}\.\d{2}\.\d{2}(?:\.\d+)?)$/.test(value))
    return invalid("news timestamp");
  const digits = value.replace(/[-/:. ]/g, "").slice(0, 14);
  if (!/^\d{14}$/.test(digits)) return invalid("news timestamp");
  const date = digits.replace(/^(....)(..)(..)(..)(..)(..)$/, "$1-$2-$3T$4:$5:$6");
  const parsed = new Date(date + "Z");
  if (!Number.isFinite(parsed.valueOf()) || !parsed.toISOString().startsWith(date)) return invalid("news timestamp");
  return date + "+09:00";
}

export const news = extractor("news", options => {
  const { scope, regions, region, headlines } = selection(options);
  return ({ componentTag, moduleId }) => {
    if (componentTag === 0x60)
      return scope !== "local" && moduleId === (scope === "national" && headlines ? 2 : 0x101);
    return scope !== "national" && (moduleId === 0x100 ? !region : regions.some(r => r.moduleId === moduleId));
  };
}, (state, options: NewsOptions) => {
  const read = reader(state, "news");
  const { scope, regions, region, limit, headlines } = selection(options);
  const articles: Article[] = [];
  const updates: Record<string, string> = {};
  let publishedAt: string | null = null;
  if (scope === "national" && headlines) {
    const [header, ...rows] = read("top-news-zenchu.btb");
    if (!header || !rows.length) return invalid("top-news-zenchu.btb");
    publishedAt = timestamp(str(header, 0) + " " + str(header, 1));
    for (const row of rows) {
      const title = str(row, 0);
      if (title) articles.push({ scope, title, isTop: true, id: null, updatedLabel: null, publishedAt: null });
    }
  } else if (scope !== "local") {
    for (const [index, row] of read("head.btb").entries()) {
      const item = num(row, 0);
      if (!item) continue;
      const updatedLabel = str(row, 3);
      const article: Article = {
        scope: "national", id: str(row, 1), title: str(row, 5), updatedLabel,
        publishedAt: /^\d{14}$/.test(updatedLabel) ? timestamp(updatedLabel) : null, isTop: index < 7,
      };
      if (!headlines && articles.length < limit) {
        const pages = read(`news${item}.btb`);
        article.pageCount = pages.length;
        article.body = pages.map(page => str(page, 1)).join("");
      }
      articles.push(article);
    }
  }
  if (scope !== "national") {
    const config = region ? [] : read("config.btb");
    for (const { id, name, moduleId } of regions) {
      const entry = config.find(r => str(r, 1) === moduleId.toString(16).padStart(4, "0"));
      if (!region && !entry) return invalid("config.btb");
      const rows = read("localnews.btb", moduleId).map(row => str(row, 0));
      updates[id] = timestamp(rows[0]!);
      for (let i = 1, index = 0; i < rows.length && index < 7; index++) {
        const count = rows[i + 4];
        if (!count || !/^\d+$/.test(count) || i + 5 + Number(count) > rows.length)
          return invalid("localnews.btb");
        const pageCount = Number(count);
        const updatedLabel = rows[i + 2]!;
        articles.push({
          scope: "local", region: id, regionName: entry ? str(entry, 0) : name,
          title: rows[i]!, id: rows[i + 1]!, updatedLabel, publishedAt: timestamp(updatedLabel),
          isTop: true, pageCount,
          ...(!headlines && articles.length < limit && { body: rows.slice(i + 5, i + 5 + pageCount).join("") }),
        });
        i += 5 + pageCount;
      }
    }
    publishedAt = Object.values(updates).sort().at(-1) ?? null;
  }
  if (!articles.length) return invalid("news");
  return { data: { scope, totalAvailable: articles.length, truncated: articles.length > limit,
    articles: articles.slice(0, limit), regionUpdatedAt: updates }, publishedAt };
});
