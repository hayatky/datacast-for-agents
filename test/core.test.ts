import { expect, expectTypeOf, it, vi } from "vitest";
import {
  DatacastError, DataFormatError, ExitCode, InputError, TimeoutError, UsageError,
} from "../src/core/errors.js";
import type { DatacastResponse, InputSourceType } from "../src/core/types.js";
import type { TsInput } from "../src/input/types.js";
import { loadSchema, validateSchema } from "../src/core/schema-loader.js";

it("assigns stable exit codes and retains error context", () => {
  expect(ExitCode.OK).toBe(0);
  const errors = [
    new DatacastError("GENERAL"), new UsageError("USAGE"), new InputError("INPUT"),
    new TimeoutError(), new DataFormatError("FORMAT"),
  ];
  expect(errors.map(error => error.exitCode)).toEqual([1, 2, 3, 4, 5]);
  for (const error of errors) expect(error).toBeInstanceOf(DatacastError);
  expect(new InputError("FILE", "unreadable", { path: "a" })).toMatchObject({
    code: "FILE", message: "unreadable", details: { path: "a" }, name: "InputError",
  });
});

it("allows custom input sources in response metadata", () => {
  expectTypeOf<TsInput["sourceType"]>().toEqualTypeOf<InputSourceType>();
  expectTypeOf<DatacastResponse<unknown>["meta"]["source"]>().toEqualTypeOf<InputSourceType>();
  expectTypeOf<"custom">().toExtend<InputSourceType>();
});

it("loads both bundled schemas and parses every structure", () => {
  const nhk = loadSchema("nhk-g-tokyo");
  const mx = loadSchema("tokyo-mx");
  validateSchema("nhk-g-tokyo", nhk);
  validateSchema("tokyo-mx", mx);
  expect(loadSchema("tokyo-mx")).toBe(mx);
  expect(nhk.acceptedServiceIds).toEqual([1024, 1025]);
  expect(nhk.topics.weather.modules[0]?.tables["city-yubin.btb"]).toMatch(/,Z:1V$/);
  expect(mx.acceptedServiceIds).toEqual([23608, 23609, 23610]);
  expect(mx.topics.news.modules[0]?.tables["mxt-news.btb"]).toBe("2,S:1V");
  expect(Object.keys(mx.topics.stocks.modules[0]!.tables)).toHaveLength(8);
});

it("rejects malformed station metadata, modules and table definitions during validation", () => {
  const schema = loadSchema("tokyo-mx");
  const module = schema.topics.news.modules[0]!;
  const tables = (tables: unknown) => ({ topics: { news: { modules: [{ ...module, tables }] } } });
  for (const patch of [
    { id: undefined }, { id: "nhk-g-tokyo" }, { name: " " }, { name: 1 },
    { defaultServiceId: undefined }, { defaultServiceId: 0, acceptedServiceIds: [0] },
    { acceptedServiceIds: "23608" }, { acceptedServiceIds: [23608, -1] }, { acceptedServiceIds: [] },
    { topics: {} }, { topics: [schema.topics.news] }, { topics: { news: { modules: [] } } },
    tables({}), tables(["1,U:1B"]), tables({ "": "1,U:1B" }), tables({ test: "" }),
    tables({ test: "0,P:1B" }), tables({ test: "1,U:9B" }),
  ]) {
    expect(() => validateSchema("tokyo-mx", { ...schema, ...patch }))
      .toThrow(expect.objectContaining({ name: "DataFormatError", code: "INVALID_SCHEMA" }));
  }
});

it.each(["tokyo-mx", "nhk-g-tokyo"])("loads only %s on demand and caches its schema", async id => {
  vi.resetModules();
  const read = vi.fn();
  vi.doMock("node:fs", async importOriginal => {
    const fs = await importOriginal<typeof import("node:fs")>();
    return { ...fs, readFileSync(path: URL, encoding: "utf8") {
      read(path.pathname.split("/").at(-1));
      return fs.readFileSync(path, encoding);
    } };
  });
  try {
    const { getStation } = await import("../src/stations/index.js");
    expect(read).not.toHaveBeenCalled();
    await getStation(id);
    await getStation(id);
    expect(read.mock.calls).toEqual([[`${id}.json`]]);
  } finally {
    vi.doUnmock("node:fs");
    vi.resetModules();
  }
});

it.each([
  ["networkId", -1], ["networkId", 65536], ["remoteControlKeyId", 0], ["remoteControlKeyId", 13],
  ["topics.weather.weekdays", undefined], ["topics.weather.holidayLabels", {}],
  ["topics.weather.weatherCodes.10", ""], ["topics.weather.weekly.tensAndOnes.1", 999],
  ["topics.news.regions.0.moduleId", 2], ["topics.disaster.warningTypes", []],
  ["topics.disaster.shindo", {}], ["topics.traffic.drcs.codes", { bad: "?" }],
  ["topics.traffic.drcs.componentTags", [96]], ["topics.traffic.noInfo", null],
] as const)("rejects invalid NHK schema field %s", (path, value) => {
  const schema = structuredClone(loadSchema("nhk-g-tokyo"));
  const keys = path.split(".");
  const field = keys.pop()!;
  const parent = keys.reduce<object>((obj, key) => Reflect.get(obj, key), schema);
  Reflect.set(parent, field, value);
  expect(() => validateSchema("nhk-g-tokyo", schema)).toThrow(expect.objectContaining({ code: "INVALID_SCHEMA" }));
});

it("rejects mismatched MX segments, market rows and ranking tables", () => {
  const topics = loadSchema("tokyo-mx").topics;
  for (const mutate of [
    (t: typeof topics) => { t.stocks.segments[7].suffix = "s"; },
    (t: typeof topics) => { t.indices.rows.pop(); },
    (t: typeof topics) => { t.fx.rows.reverse(); },
    (t: typeof topics) => { Reflect.deleteProperty(t.rankings.modules[0]!.tables, "12seg-tourakuritsu.btb"); },
  ]) {
    const schema = structuredClone(loadSchema("tokyo-mx"));
    mutate(schema.topics);
    expect(() => validateSchema("tokyo-mx", schema)).toThrow(DataFormatError);
  }
});

it("rejects a substituted wind direction key even when the count is unchanged", () => {
  const schema = structuredClone(loadSchema("nhk-g-tokyo"));
  const directions: Record<string, string> = schema.topics.weather.windDirections;
  directions["999999"] = directions["1"]!;
  delete directions["1"];
  expect(() => validateSchema("nhk-g-tokyo", schema)).toThrow(DataFormatError);
});
