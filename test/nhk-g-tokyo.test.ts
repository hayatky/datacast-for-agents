import { describe, expect, it } from "vitest";
import { bytes, u16, u24, short, long, line, repeat, state, weatherInput, disasterInput } from "./nhk-fixtures.js";
import { DataFormatError, ExitCode, UsageError } from "../src/core/errors.js";
import { nhkGTokyoStation } from "../src/stations/nhk-g-tokyo/index.js";

import { city } from "../src/stations/nhk-g-tokyo/shared.js";

it.each([
  ["神戸市", "中央区", "神戸市中央区"],
  ["相模原市", "中央区", "相模原市東部"],
  ["札幌市", "中央区", "札幌市"],
  ["北海道", "羽幌町", "羽幌町"],
  ["北海道", "釧路市", "釧路市阿寒"],
  ["東京都", "千代田区", ""],
])("keeps %s%s separate from area label %s", (prefix, name, label) => {
  expect(city([1, prefix, name, label, label, 2, 3, 4, 5])).toMatchObject({ prefecture: prefix, city: name });
});

const { news, weather, disaster, traffic } = nhkGTokyoStation.topics;
const glyphs = bytes(0xf7, 0xa1, 0xf7, 0xa2);

describe("NHK news", () => {
  it("ignores a national region and resolves a local region once per selection", () => {
    expect(news.requiredModules({ region: "13101" })).toEqual(news.requiredModules({}));
    let reads = 0;
    news.requiredModules({ scope: "local", get region() { reads++; return "kanto"; } });
    expect(reads).toBe(1);
    for (const scope of ["local", "all"])
      expect(() => news.requiredModules({ scope, region: "invalid" }))
        .toThrow(expect.objectContaining({ code: "INVALID_REGION" }));
  });

  it("stops on the selected component and module, even when IDs overlap", () => {
    const local = state([0x70, 0x101, {}]);
    expect(news.isComplete(local, {})).toBe(false);
    expect(news.isComplete(local, { scope: "local", region: "首都圏" })).toBe(true);
    expect(news.requiredModules({ scope: "local" })).toHaveLength(8);
    expect(news.requiredModules({ scope: "all", region: "千葉" })).toEqual([
      { componentTag: 96, moduleId: 257 }, { componentTag: 112, moduleId: 262 },
    ]);
    expect(() => news.requiredModules({ scope: "local", region: "?" })).toThrow(UsageError);
  });

  it("joins ordered pages, skips item zero, and does not infer dates or apply road DRCS", () => {
    const head = (i: number) => short(i, short("id"), 0, short("03/04:05"), 1, short(glyphs), 0, 0, 0, short(), short());
    const result = news.decode(state([96, 257, {
      head: bytes(head(0), head(2), head(3)), news2: bytes(long(u16(9), long("A\r\n")), long(u16(1), long("B"))),
    }]), { limit: 1, region: "13101" });
    expect(result.publishedAt).toBeNull();
    expect(result.data.articles).toHaveLength(1);
    expect(result.data.articles[0]).toMatchObject({ id: "id", updatedLabel: "03/04:05", isTop: true,
      body: "A\nB", publishedAt: null, pageCount: 2 });
    expect(result.data.articles[0]?.title).not.toBe("トンネル");
  });

  it("uses the top table timestamp only for the headline collection", () => {
    const input = state([96, 2, { "top-news-zenchu": bytes(short(short("2025/02/03"), short("14:15:16")),
      short(short("A"), short("1"))) }]);
    expect(news.isComplete(input, { headlinesOnly: true })).toBe(true);
    expect(news.decode(input, { headlinesOnly: true })).toMatchObject({
      publishedAt: "2025-02-03T14:15:16+09:00", data: { articles: [{ title: "A", publishedAt: null }] },
    });
  });

  it("distinguishes local table time and article time and rejects truncated page sequences", () => {
    const local = (count: string) => state([112, 258, { localnews: bytes(...[
      "2025-02-03-14.15.16.000000", "Test", "t1", "20250203141112", "0", count, "abc", "xyz",
    ].map(s => long(long(s)))) }]);
    const options = { scope: "local", region: "茨城" };
    expect(news.decode(local("2"), options)).toMatchObject({
      publishedAt: "2025-02-03T14:15:16+09:00", data: { articles: [
        { region: "ibaraki", publishedAt: "2025-02-03T14:11:12+09:00", body: "abcxyz" },
      ] },
    });
    for (const n of ["3", "-1", "abc"]) expect(() => news.decode(local(n), options)).toThrow(DataFormatError);
  });
});

it("joins city, forecast, observations and waves by their own codes", () => {
  const { data } = weather.decode(weatherInput(), {});
  expect(data.hourly).toHaveLength(15);
  expect(data.hourly[0]).toMatchObject({ hour: 18, weather: "晴れ（夜間）", temperatureC: null,
    precipitationMm: null, windDirectionCode: null, windSpeedMs: null });
  expect(data.hourly[11]).toMatchObject({ day: 1, hour: 5, weatherCode: 9 });
  expect(data.hourly[12]).toMatchObject({ hour: 6, weatherCode: 10, temperatureC: -1, precipitationMm: 0 });
  expect(data.threeHourly[7]).toMatchObject({ day: 1, hour: 15, precipitationMm: 3 });
  expect(data.weekly.slice(0, 3).map(x => x.weather)).toEqual(["晴れのち曇り", "曇り時々雨", null]);
  expect(data.windWave?.days.map(x => x.waveHeightM)).toEqual([2, null]);
  expect(data.amedas).toMatchObject({ temperatureC: -1.5, precipitation1hMm: null,
    precipitation3hMm: null, precipitation24hMm: 0, sunshineMinutes: null, snowDepthCm: null });
});

it.each(["Town", "Test", "Area", "44132", "13101", "130010"])("selects weather for %s", region => {
  const input = weatherInput();
  input.modules.pop();
  const options = { region, includeAmedas: false, includeWindWave: false };
  expect(weather.isComplete(input, options)).toBe(true);
  const { data } = weather.decode(input, options);
  expect(data.location.cityCode).toBe(13101);
  expect(data.amedas).toBeUndefined();
  expect(data.windWave).toBeUndefined();
});

it("distinguishes inactive flags from releases, skips dummy earthquake and evacuation rows", () => {
  const { data } = disaster.decode(disasterInput(20, true), { region: "Area" });
  expect(data.warnings.status).toBe("active");
  expect(data.warnings.municipalities[0]?.alerts).toEqual([{ code: 20, level: "注意報", type: "大雨" }]);
  expect(data.earthquake.recent).toHaveLength(1);
  expect(data.earthquake.recent[0]?.intensities[0]?.shindo).toBe("5強");
  expect(data.earthquake.strongest).toEqual([]);
  expect(data.tsunami).toMatchObject({ status: "none", forecasts: [] });
  expect(data.evacuation).toEqual({ status: "none", orders: [], shelters: [] });
  expect(data.volcano.status).toBe("active");
});

it("does not infer absence from missing modules, unknown levels or a region mismatch", () => {
  const { data } = disaster.decode(disasterInput(63, false), {});
  expect(data.warnings.status).toBe("unknown");
  expect(data.evacuation.status).toBe("unknown");
  const other = disaster.decode(disasterInput(20, true, 123), { region: "Elsewhere" }).data;
  expect(other.warnings.status).toBe("unknown");
  expect(other.evacuation.orders[0]?.type).toBe("避難指示");
  expect(other.evacuation.status).toBe("active");
  const inactive = disaster.decode(disasterInput(0, false), { includeInactive: true }).data;
  expect(inactive.warnings.municipalities[0]?.status).toBe("none");
});

function roads(alert: number, direction = 7) {
  const route = (area: number, id: number, type: number, name: string) => short(area, id, type, short(name));
  return state([113, 1024, { "d-routename": bytes(route(1, 0, 1, "A"), route(1, 7, 0, "Road"),
    route(2, 0, 1, "B"), route(2, 7, 0, "Road"), route(2, 8, 0, "Other")) }],
  [113, 1025, { "d-alert": short(alert, short("Alert")) }],
  [113, 1026, { "d-time": line("15:00"), "d-overview": line("Test") }],
  [113, 1027, { "d-routeinfo": bytes(short(7, direction, 1, 0, short(glyphs)),
    short(7, 0, 0, 1, short()), short(7, 1, 0, 2, short()), short(8, 2, 0, 3, short())) }],
  [96, 1024, { "d-yosokumenu": short(4, short("Road")),
    "d-jyutaiyosoku": short(4, "11", 1, 0, 3, 1, short(glyphs), 1, short("a"), 1, short("b"), 1, short("c"), short()) }]);
}

it("merges route aliases, suppresses hidden alerts and applies road DRCS to both road components", () => {
  const { data } = traffic.decode(roads(0), { region: "A", route: "Roa", includeForecast: true });
  expect(traffic.decode(roads(0), { region: "1" }).data.routes.map(r => r.id)).toEqual([7]);
  expect(data.routes).toHaveLength(1);
  expect(data.routes[0]?.regions).toEqual(["A", "B"]);
  expect(data.routes[0]?.lines[0]).toMatchObject({ text: "トンネル", direction: "北行き", display: 1 });
  expect(data.routes[0]?.lines.map(l => l.status)).toEqual(["text", "no_restrictions", "no_congestion"]);
  expect(data.alert).toEqual({ active: false, text: null });
  expect(data.forecast?.[0]).toMatchObject({ searchId: 4, route: "Road", location: "トンネル" });
  const active = traffic.decode(roads(1), { route: "8" }).data;
  expect(active.alert).toEqual({ active: true, text: "Alert" });
  expect(active.routes[0]?.lines[0]?.status).toBe("blank");
  expect(active.forecast).toBeUndefined();
});

it("reports malformed BTBs, invalid traffic codes and missing tables as format errors", () => {
  expect(() => news.decode(state([96, 257, { head: bytes(10, 1) }]), {}))
    .toThrow(expect.objectContaining({ exitCode: ExitCode.DATA_FORMAT_ERROR }));
  expect(() => traffic.decode(roads(1, 8), {})).toThrow(DataFormatError);
  for (const topic of Object.values(nhkGTokyoStation.topics))
    expect(() => topic.decode(state(), {})).toThrow(DataFormatError);
});

it.each([[254, 254], [255, 255], [9998, null], [9999, null]] as const)(
  "decodes two-byte AMeDAS snow depth %i independently of one-byte sentinels", (raw, expected) => {
    expect(weather.decode(weatherInput(raw), {}).data.amedas).toMatchObject({
      snowDepthCm: expected, sunshineMinutes: null, secondWindSpeedMs: null,
    });
  },
);

it("rejects an extra trailing column in an NHK headline row", () => {
  const input = state([96, 2, { "top-news-zenchu": bytes(short(short("2025/02/03"), short("14:15:16")),
    short(short("A"), short("1"), short("extra"))) }]);
  expect(() => news.decode(input, { headlinesOnly: true })).toThrow(expect.objectContaining({
    name: "DataFormatError", code: "INVALID_BTB", exitCode: ExitCode.DATA_FORMAT_ERROR,
  }));
});

it("limits NHK bodies to ten and counts all nonempty articles before truncation", () => {
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  const head = bytes(...ids.map(i => short(i, short("id"), 0, short("time"), 1, short("title"),
    0, 0, 0, short(), short())));
  const source = state([96, 257, { head, ...Object.fromEntries(ids.map(i =>
    ["news" + i, long(u16(1), long("body"))])) }]);
  const data = news.decode(source, {}).data;
  expect(data).toMatchObject({ totalAvailable: 12, truncated: true });
  expect(data.articles).toHaveLength(10);
  const all = news.decode(source, { all: true }).data;
  expect(all.articles).toHaveLength(12);
  expect(all.truncated).toBe(false);
  expect(news.decode(source, { limit: 11 }).data.articles).toHaveLength(11);
  expect(news.decode(source, { limit: 2, all: true }).data.articles).toHaveLength(2);
});

it("labels confirmed wind, weekday and calendar display codes only", () => {
  const { hourly, threeHourly, amedas, weekly, windWave } = weather.decode(weatherInput(), {}).data;
  expect(hourly[0]?.windDirection).toBeNull();
  expect(threeHourly[0]).toMatchObject({ windDirectionCode: 4, windDirection: "東" });
  expect(amedas).toMatchObject({ windDirection: "北北東", secondWindDirection: null });
  expect(weekly[0]).toMatchObject({ weekday: 0, weekdayLabel: "日", holidayFlag: 1, holidayLabel: "日曜・祝日表示" });
  expect(weekly[1]).toMatchObject({ weekdayLabel: "月", holidayLabel: "通常表示" });
  expect(weekly[2]).toMatchObject({ weekdayLabel: null, holidayLabel: null });
  expect(windWave?.days[0]).toMatchObject({ windDirections: ["北", "北東"], windStrengths: [null, "10m/s～"] });
  expect(windWave?.days[1]).toMatchObject({ windDirections: [null, null], windStrengths: [null, null] });
});

it.each([
  [{ postalCode: "100-0001" }, 13101],
  [{ postalCode: "1000001" }, 13101],
  [{ region: "100-0001" }, 13101],
  [{ postalCode: "060-0001" }, 1101],
] as const)("selects weather and warnings by broadcast postal code %j", (options, cityCode) => {
  const { location } = weather.decode(weatherInput(), options).data;
  expect(location.cityCode).toBe(cityCode);
  expect(location.city).toBe(cityCode === 13101 ? "Town" : "Sapporo");
  expect(location).not.toHaveProperty("zipBytes");
  const { warnings } = disaster.decode(disasterInput(20, false), { ...options, includeInactive: true }).data;
  expect(warnings.municipalities.map(m => m.cityCode)).toEqual([cityCode]);
  expect(warnings.municipalities[0]).not.toHaveProperty("zipBytes");
  expect(warnings.summaries).toHaveLength(cityCode === 13101 ? 3 : 0);
});

it("retains seven-digit warning codes and rejects conflicting or unmatched locations", () => {
  expect(disaster.decode(disasterInput(20, false), { region: "1310100" })
    .data.warnings.municipalities[0]?.cityCode).toBe(13101);
  for (const topic of [weather, disaster]) {
    expect(() => topic.requiredModules({ region: "Town", postalCode: "1000001" }))
      .toThrow(expect.objectContaining({ code: "CONFLICTING_OPTIONS", exitCode: 2 }));
    expect(() => topic.requiredModules({ postalCode: "100" }))
      .toThrow(expect.objectContaining({ code: "INVALID_POSTAL_CODE" }));
    expect(() => topic.decode(topic === weather ? weatherInput() : disasterInput(20, false), { postalCode: "1000002" }))
      .toThrow(expect.objectContaining({ code: "INVALID_POSTAL_CODE", message: "Unknown NHK postal code", exitCode: 2 }));
  }
});

function datedWeather(date: string, day = 31, nextDay = 1) {
  const input = weatherInput(undefined, day, nextDay, [5, 6, 0, 2, 7, 3]);
  input.tot = { jst: date + "T18:00:00+09:00", utc: date + "T09:00:00Z" };
  return weather.decode(input, {}).data;
}

it("resolves weekly dates across New Year only with matching weekdays and respects each window", () => {
  const data = datedWeather("2026-12-28");
  expect(data.weekly.map(item => item.date)).toEqual([
    "2027-01-01", "2027-01-02", "2027-01-03", null, null, "2027-01-06",
  ]);
  expect(data.hourlyIssued.at).toBeNull();
  for (const slots of [data.hourly, data.threeHourly]) {
    expect(slots[0]?.time).toBe("2026-12-31T18:00+09:00");
    expect(slots.find(s => s.day === 1)?.time).toBeNull(); // Jan 1 is four days after Dec 28.
  }
});

it("resolves midnight slots and previous-year issue times from broadcast JST", () => {
  const data = datedWeather("2027-01-01");
  expect(data.hourlyIssued.at).toBe("2026-12-31T17:40+09:00");
  expect(data.threeHourlyIssued.at).toBe("2026-12-31T17:40+09:00");
  expect(data.weeklyIssued.at).toBe("2026-12-31T17:35+09:00");
  expect(data.windWave?.at).toBe("2026-12-31T17:00+09:00");
  for (const slots of [data.hourly, data.threeHourly]) {
    expect(slots[0]?.time).toBe("2026-12-31T18:00+09:00");
    expect(slots.find(s => s.hour === 0)?.time).toBe("2027-01-01T00:00+09:00");
  }
});

it.each([
  ["2024-02-28", 28, 29, "2024-02-29T00:00+09:00"],
  ["2025-02-28", 28, 29, null],
  ["2026-04-30", 30, 1, "2026-05-01T00:00+09:00"],
  ["2026-04-30", 30, 31, null],
  ["2026-12-29", 31, 1, "2027-01-01T00:00+09:00"],
] as const)("checks calendar validity from %s to day %i's following slot (%i)", (date, day, next, expected) => {
  const data = datedWeather(date, day, next);
  for (const slots of [data.hourly, data.threeHourly])
    expect(slots.find(s => s.hour === 0)?.time).toBe(expected);
});

it("leaves all resolved weather fields null without TOT", () => {
  const data = weather.decode(weatherInput(), {}).data;
  for (const field of [data.hourlyIssued, data.threeHourlyIssued, data.weeklyIssued, data.windWave])
    expect(field?.at).toBeNull();
  for (const slot of [...data.hourly, ...data.threeHourly]) expect(slot.time).toBeNull();
  for (const item of data.weekly) expect(item.date).toBeNull();
});

it.each([{ region: "Town" }, { postalCode: "1000001" }])("rejects nationwide warnings with %j", location => {
  const options = { ...location, allRegions: true };
  const conflict = expect.objectContaining({ code: "CONFLICTING_OPTIONS", exitCode: 2 });
  expect(() => disaster.requiredModules(options)).toThrow(conflict);
  expect(() => disaster.decode(disasterInput(20, false), options)).toThrow(conflict);
});

it.each([
  ["city-keiho26.btb", (value: number) => bytes(u24(1310100), value * 30 << 2, repeat(11))],
  // EUC-JP keys 最新地震|指定時間内 and 津波|警報注意報.
  ["eq-condition.btb", (value: number) => short(short(Buffer.from("bac7bfb7c3cfbfcc7cbbd8c4eabbfeb4d6c6e2", "hex")), short(String(value)))],
  ["eq-condition.btb", (value: number) => short(short(Buffer.from("c4c5c7c87cb7d9caf3c3edb0d5caf3", "hex")), short(String(value)))],
] as const)("accepts identical rows and rejects conflicting values in %s in either order", (table, row) => {
  const input = disasterInput(0, false);
  const file = input.modules.flatMap(m => m.files).find(f => f.contentLocation === table)!;
  file.data = row(1);
  const expected = disaster.decode(input, {});
  file.data = bytes(row(1), row(1));
  expect(disaster.decode(input, {})).toEqual(expected);
  for (const first of [0, 1]) {
    file.data = bytes(row(first), row(1 - first));
    expect(() => disaster.decode(input, {})).toThrow(expect.objectContaining({ code: "INVALID_BTB" }));
  }
});
