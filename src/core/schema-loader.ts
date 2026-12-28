import { readFileSync } from "node:fs";
import type nhk from "../../schemas/nhk-g-tokyo.json";
import type mx from "../../schemas/tokyo-mx.json";
import { BinaryTable } from "../arib/binary-table.js";
import { DataFormatError, UsageError } from "./errors.js";

interface Schemas {
  "nhk-g-tokyo": typeof nhk;
  "tokyo-mx": typeof mx;
}

export type SchemaName = keyof Schemas;
export type BroadcasterSchema = Schemas[SchemaName];

const cache = new Map<SchemaName, BroadcasterSchema>();

export function loadSchema<K extends SchemaName>(name: K): Schemas[K] {
  if (name !== "nhk-g-tokyo" && name !== "tokyo-mx")
    throw new UsageError("UNKNOWN_SCHEMA", `Unknown broadcaster schema: ${name}`);
  if (!cache.has(name)) {
    try {
      const path = new URL(`../../schemas/${name}.json`, import.meta.url);
      cache.set(name, JSON.parse(readFileSync(path, "utf8")));
    } catch (cause) {
      throw new DataFormatError("INVALID_SCHEMA", `Cannot read schema: ${name}`, { name }, { cause });
    }
  }
  return cache.get(name)! as Schemas[K];
}

function validId(id: number) {
  return Number.isInteger(id) && id > 0 && id <= 65535;
}

function nonEmptyMap(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every(key => key.trim().length > 0);
}

export function validateSchema<K extends SchemaName>(name: K, value: unknown): asserts value is Schemas[K] {
  try {
    const schema = value as Schemas[K];
    if (schema.id !== name || typeof schema.name !== "string" || !schema.name.trim() ||
        !validId(schema.networkId) || !Number.isInteger(schema.remoteControlKeyId) ||
        schema.remoteControlKeyId < 1 || schema.remoteControlKeyId > 12 ||
        !validId(schema.defaultServiceId) || !Array.isArray(schema.acceptedServiceIds) ||
        !schema.acceptedServiceIds.every(validId) ||
        !schema.acceptedServiceIds.includes(schema.defaultServiceId) || !nonEmptyMap(schema.topics))
      throw new Error("Invalid station metadata");
    for (const topic of Object.values(schema.topics)) {
      if (!Array.isArray(topic.modules) || !topic.modules.length) throw new Error("Invalid topic modules");
      for (const { componentTag, moduleId, tables } of topic.modules) {
        if (!Number.isInteger(componentTag) || componentTag < 0 || componentTag > 255 ||
            !Number.isInteger(moduleId) || moduleId < 0 || moduleId > 65535 || !nonEmptyMap(tables))
          throw new Error("Invalid module");
        for (const structure of Object.values(tables)) {
          if (typeof structure !== "string" || !new BinaryTable(new Uint8Array(), structure).ncolumn)
            throw new Error("Invalid structure");
        }
      }
    }
    if (name === "nhk-g-tokyo") validateNhk((schema as typeof nhk).topics);
    else validateMx((schema as typeof mx).topics);
  } catch (cause) {
    throw new DataFormatError("INVALID_SCHEMA", `Invalid broadcaster schema: ${name}`, { name }, { cause });
  }
}

function label(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}

function labels(values: string[], count: number) {
  return Array.isArray(values) && values.length === count && values.every(label) && new Set(values).size === count;
}

function hasKeys(map: object, keys: (number | string)[]) {
  return nonEmptyMap(map) && Object.keys(map).length === keys.length && keys.every(key => Object.hasOwn(map, key));
}

function codes(map: Record<string, unknown>, keys: number[]) {
  return hasKeys(map, keys) && Object.values(map).every(label);
}

function validateNhk({ news, weather, disaster, traffic }: typeof nhk.topics) {
  const local = news.modules.filter(m => m.componentTag === 0x70 && Object.hasOwn(m.tables, "localnews.btb"));
  if (!Array.isArray(news.regions) || !local.length || !labels(news.regions.map(r => r.id), local.length) ||
      new Set(news.regions.map(r => r.moduleId)).size !== local.length ||
      !news.regions.every(r => label(r.name) && local.some(m => m.moduleId === r.moduleId)))
    throw new Error("Invalid local news references");

  const { weatherCodes, weekly, amedasMissing } = weather;
  const { 255: missing, ...forecasts } = weatherCodes;
  if (missing !== null || !codes(forecasts, [9, 10, 20, 30, 38, 39, 40, 43, 48, 49]) ||
      !codes(weather.windDirections, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) ||
      !codes(weather.windStrengths, [0, 4, 5]) || !labels(weather.weekdays, 7) || !codes(weather.holidayLabels, [0, 1]) ||
      !codes(weekly.hundreds, [1, 2]) || !hasKeys(weekly.tensAndOnes, [1, 2, 3, 4]) ||
      !Object.values(weekly.tensAndOnes).every(code => Number.isInteger(code) && Object.hasOwn(forecasts, code)) ||
      !labels(amedasMissing["S:1V"], 2) || !["U:1B", "U:2B"].every(key => {
        const values = amedasMissing[key as "U:1B" | "U:2B"];
        return Array.isArray(values) && values.length === 2 && values.every(Number.isInteger);
      })) throw new Error("Invalid weather code tables");
  if (!labels(disaster.warningTypes, 16) || !labels(disaster.advisoryTypes, 16) ||
      !codes(disaster.warningLevels, [0, 20, 21, 30, 31, 41, 50, 51]) ||
      !codes(disaster.shindo, [10, 20, 30, 40, 50, 55, 60, 65, 70]) ||
      !codes(disaster.tsunamiLevels, [0, 1, 2, 3, 4, 5]) || !codes(disaster.evacuationTypes, [1, 3, 4, 5]))
    throw new Error("Invalid disaster code tables");
  const { drcs } = traffic;
  const tags = new Set(traffic.modules.map(m => m.componentTag));
  if (!labels(traffic.directions, 8) || !codes(traffic.noInfo, [0, 1, 2, 3]) ||
      !Array.isArray(drcs.componentTags) || new Set(drcs.componentTags).size !== tags.size ||
      !drcs.componentTags.every(tag => tags.has(tag)) || !hasKeys(drcs.codes, ["0xF7A1", "0xF7A2"]) ||
      !Object.values(drcs.codes).every(label))
    throw new Error("Invalid traffic code tables");
}

function validateMx({ stocks, indices, fx, rankings, news }: typeof mx.topics) {
  function checkTables(topic: { modules: { tables: object }[] }, names: string[]) {
    const tables = topic.modules[0]!.tables;
    if (topic.modules.length !== 1 || Object.keys(tables).length !== names.length ||
        new Set(names).size !== names.length || !names.every(name => Object.hasOwn(tables, name)))
      throw new Error("Invalid MX table references");
  }
  if (!hasKeys(stocks.segments, [7, 8, 9, 10]) || !labels(Object.values(stocks.segments).map(s => s.id), 4) ||
      !Object.values(stocks.segments).every(s => label(s.name) && label(s.suffix)))
    throw new Error("Invalid stock segments");
  checkTables(stocks, Object.values(stocks.segments).flatMap(({ suffix }) =>
    [`12seg-kobetsu-kabuka-${suffix}.btb`, `12seg-gyoushu-${suffix}.btb`]));
  checkTables(indices, ["12seg-shisuu.btb"]);
  checkTables(fx, ["12seg-kawase.btb"]);
  checkTables(news, ["mxt-news.btb"]);
  if (!label(news.provider) || !labels(indices.rows, 3) || !labels(fx.rows, 2) ||
      indices.rows.join() !== "nikkei225,topix,nikkei225_futures" || fx.rows.join() !== "USD/JPY,EUR/JPY")
    throw new Error("Invalid news provider or market rows");
  const lists = Object.values(rankings.rankings);
  if (!nonEmptyMap(rankings.rankings) || !labels(lists.map(r => r.id), 5) ||
      !lists.every(r => label(r.unit) && (r.id === "sectors"
        ? "sectorCount" in r && Number.isInteger(r.sectorCount) && r.sectorCount > 0
        : !("sectorCount" in r)))) throw new Error("Invalid rankings");
  checkTables(rankings, Object.keys(rankings.rankings));
}
