import { expect, it } from "vitest";
import type { CarouselState } from "../src/arib/carousel.js";
import { DataFormatError, ExitCode, UsageError } from "../src/core/errors.js";
import { tokyoMxStation as station } from "../src/stations/tokyo-mx/index.js";

const { stocks, indices, fx, rankings, news } = station.topics;
const stamp = "25/01/06 12:34";
type Files = Record<string, Buffer>;

function table(rows: (number | string)[][], prefix = 1) {
  return Buffer.concat(rows.map(row => {
    const data = Buffer.concat(row.map(value => typeof value === "number"
      ? Buffer.from([value]) : Buffer.from([value.length, ...Buffer.from(value, "ascii")])));
    const length = Buffer.alloc(prefix);
    length.writeUIntBE(data.length, 0, prefix);
    return Buffer.concat([length, data]);
  }));
}

function state(files: Files, moduleId = 0x1001, serviceId = 23608): CarouselState {
  return {
    services: [], tot: null, rejectedBlocks: 0, rejectedModules: 0, discontinuities: 0,
    components: [{ serviceId, pid: 100, componentTag: moduleId === 3 ? 0x60 : 0x50, dataComponentId: null }],
    modules: [{
      moduleId, moduleSize: 0, moduleVersion: 1, pid: 100, downloadId: 1,
      compression: null, name: null, contentType: null, data: Buffer.alloc(0),
      files: Object.entries(files).map(([contentLocation, data]) => ({ contentLocation, data, contentType: "application/octet-stream" })),
    }],
  };
}

function stockFiles(extra = 0) {
  const files: Files = {};
  const segments = [
    [["285A", "Alpha", "Tech"], ["25935", "Beta", "Food"],
      ...Array.from({ length: extra }, (_, i) => [String(4000 + i), "Sample", "Other"])],
    [["0012", "Gamma", "Auto"]], [["001A", "Delta", "Media"]],
    [["0001", "Test Fund", "REIT"], ["0002", "Sample Fund", "Equity"]],
  ];
  segments.forEach((rows, i) => {
    const suffix = "psge"[i];
    files[`12seg-kobetsu-kabuka-${suffix}.btb`] = table(rows.map(([code, name]) =>
      [code!, name!, 7 + i, "", "1,005.0", "-", "", "1001", "1010", "991.5"]));
    files[`12seg-gyoushu-${suffix}.btb`] = table(rows.map(([code, name, sector]) =>
      [sector!, code!, name!]).reverse());
  });
  return files;
}

it("binds each topic to its service, component, module and timeout", () => {
  expect(station.station).toMatchObject({ serviceId: 23608, networkId: 32391 });
  for (const extractor of Object.values(station.topics)) {
    const moduleId = extractor === news ? 3 : extractor === indices || extractor === fx ? 0x1000 : 0x1001;
    expect(extractor.requiredModules!({})).toEqual([{ componentTag: extractor === news ? 96 : 80, moduleId }]);
    expect(extractor.defaultTimeoutMs).toBe(extractor === news ? 60_000 : extractor === indices || extractor === fx ? 25_000 : 35_000);
    for (const service of [23608, 23609, 23610])
      expect(extractor.isComplete(state({}, moduleId, service), {})).toBe(true);
    expect(extractor.isComplete(state({}, moduleId, 1), {})).toBe(false);
    const wrong = state({}, moduleId);
    wrong.components[0]!.componentTag = 1;
    expect(extractor.isComplete(wrong, {})).toBe(false);
    expect(() => extractor.decode(wrong, {})).toThrow(DataFormatError);
  }
});

it("joins sectors by ticker, retains exact strings, and reports only unknown codes", () => {
  const source = state(stockFiles());
  const { data } = stocks.decode(source, { includeRaw: true, codes: ["285a", "25935", "0012", "0285", "0000"] });
  expect(data).toMatchObject({ totalAvailable: 6, totalMatched: 3, truncated: false,
    delayNotice: "Delayed (~15 min per TOKYO MX manual)", notFoundCodes: ["0285", "0000"] });
  expect(data.items[0]).toEqual({
    code: "285A", name: "Alpha", market: "prime", marketCode: 7, sector: "Tech", asOf: null,
    price: 1005, priceRaw: "1,005.0", change: null, changeRaw: "-", volume: null, volumeRaw: "",
    open: 1001, openRaw: "1001", high: 1010, highRaw: "1010", low: 991.5, lowRaw: "991.5",
  });
  expect(data.items.slice(1).map(x => [x.code, x.sector])).toEqual([["25935", "Food"], ["0012", "Auto"]]);
  expect(stocks.decode(source, { market: "etf", query: "eit" }).data.items)
    .toMatchObject([{ code: "0001", market: "etf_reit", marketCode: 10, sector: "REIT" }]);
  expect(stocks.decode(source, { query: "lPh" }).data.items).toMatchObject([{ code: "285A" }]);
  expect(stocks.decode(source, { query: "001", market: "growth" }).data.items).toMatchObject([{ code: "001A" }]);
  expect(stocks.decode(source, { query: "935" }).data.items).toEqual([]);
});

it("caps unqualified output, supports explicit limits and exempts exact lookups and all", () => {
  const source = state(stockFiles(51));
  const { data } = stocks.decode(source, {});
  expect(data).toMatchObject({ totalMatched: 57, truncated: true });
  expect(data.items).toHaveLength(50);
  expect(Object.keys(data.items[0]!).some(k => k.endsWith("Raw"))).toBe(false);
  const all = stocks.decode(source, { all: true }).data.items;
  expect(all).toHaveLength(57);
  expect(stocks.decode(source, { codes: all.map(x => x.code) }).data.items).toHaveLength(57);
  expect(stocks.decode(source, { codes: ["285A", "25935"], limit: 1 }).data)
    .toMatchObject({ totalMatched: 2, truncated: true, notFoundCodes: [], items: [{ code: "285A" }] });
  expect(() => stocks.decode(source, { limit: -1 })).toThrow(UsageError);
});

it("uses the index row order and keeps signs, zero and missing dates distinct", () => {
  const source = state({ "12seg-shisuu.btb": table([["10.00", "+0.10", stamp], ["0", "-2", "-"], ["-", "", ""]]) }, 4096);
  expect(indices.decode(source, {}).data.items[0]).not.toHaveProperty("valueRaw");
  expect(indices.decode(source, { includeRaw: true }).data.items).toMatchObject([
    { id: "nikkei225", value: 10, valueRaw: "10.00", change: 0.1, changeRaw: "+0.10", asOf: stamp },
    { id: "topix", value: 0, change: -2, asOf: null },
    { id: "nikkei225_futures", value: null, change: null, asOf: null },
  ]);
});

it("retains unsplittable FX quotes without assigning bid or ask", () => {
  const source = state({ "12seg-kawase.btb": table([["100.00-100.02", "", stamp], ["n/a", "", ""]]) }, 4096);
  expect(fx.decode(source, { includeRaw: true }).data.items[0]?.raw).toBe("100.00-100.02");
  expect(fx.decode(source, {}).data.items).toEqual([
    { pair: "USD/JPY", lower: 100, upper: 100.02, asOf: stamp },
    { pair: "EUR/JPY", lower: null, upper: null, raw: "n/a", asOf: null },
  ]);
});

it("maps ranking filenames to metrics and keeps the full yen amount", () => {
  const ranked = (metric: string) => table(Array.from({ length: 10 }, (_, i) =>
    [i + 1, "Alpha", "285A", "10.0", "-1", metric, stamp]));
  const files = {
    "12seg-baibaidaikin-ranking.btb": ranked("1000123"),
    "12seg-baibaidaka-ranking.btb": ranked("100"),
    "12seg-neagariritsu-ranking.btb": ranked("+2.50"),
    "12seg-nesagariritsu-ranking.btb": ranked("-3.25"),
    "12seg-tourakuritsu.btb": table(Array.from({ length: 33 }, (_, i) => [i + 1, "Tech", "101", "-", "+1.0", ""])),
  };
  const lists = rankings.decode(state(files), {}).data.rankings;
  expect(lists.map(x => [x.type, x.unit, x.items.length, x.items[0]!.metric])).toEqual([
    ["volume", "shares", 10, 100], ["value", "yen", 10, 1000123], ["gainers", "percent", 10, 2.5],
    ["losers", "percent", 10, -3.25], ["sectors", "percent", 33, 1],
  ]);
  expect(lists[4]!.items[0]).toMatchObject({ rank: 1, sector: "Tech", change: null, asOf: null });
  expect(lists[0]!.items[0]).not.toHaveProperty("metricRaw");
  const selected = rankings.decode(state({ "12seg-neagariritsu-ranking.btb": ranked("+2.50") }), { type: "gainers", includeRaw: true });
  expect(selected.data.rankings).toHaveLength(1);
  expect(selected.data.rankings[0]!.items[0]).toMatchObject({
    code: "285A", name: "Alpha", priceRaw: "10.0", price: 10, change: -1, metricRaw: "+2.50", asOf: stamp,
  });
});

it("limits synthetic headlines without inventing a publication time", () => {
  const source = state({ "mxt-news.btb": table([["Test A"], ["Test B"]], 2) }, 3);
  expect(news.decode(source, { limit: 1 })).toEqual({
    publishedAt: null, data: { provider: "Kyodo News", total: 2, items: [{ index: 0, headline: "Test A" }] },
  });
});

it("reports missing, truncated and unexpected layouts as data format errors", () => {
  for (const decode of [
    () => stocks.decode(state({}), {}),
    () => stocks.decode(state({ ...stockFiles(), "12seg-gyoushu-p.btb": table([["Tech", "0000", "Alpha"]]) }), {}),
    () => indices.decode(state({ "12seg-shisuu.btb": table([["1", "2", stamp]]) }, 4096), {}),
    () => fx.decode(state({ "12seg-kawase.btb": table([["1", "2", stamp], ["3", "", stamp]]) }, 4096), {}),
    () => rankings.decode(state({ "12seg-tourakuritsu.btb": Buffer.alloc(0) }), { type: "sectors" }),
    () => news.decode(state({ "mxt-news.btb": Buffer.from([0, 3, 5]) }, 3), {}),
    () => news.decode(state({ "mxt-news.btb": table([["extra", "headline"]], 2) }, 3), {}),
  ]) {
    expect(decode).toThrow(expect.objectContaining({ name: "DataFormatError", exitCode: ExitCode.DATA_FORMAT_ERROR }));
  }
});
