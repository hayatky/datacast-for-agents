#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isHyphenatedPostalCode, normalizePostalCode } from "../arib/zip-code.js";
import { loadConfig } from "../core/config.js";
import { DatacastError, ExitCode, UsageError } from "../core/errors.js";
import { selectTopics } from "../core/registry.js";
import { runExtraction } from "../core/runner.js";
import { MirakurunClient, MirakurunInput } from "../input/mirakurun.js";
import { TsFileInput } from "../input/ts-file.js";
import { getStation, listStations } from "../stations/index.js";

const flag = { type: "boolean" } as const;
const value = { type: "string" } as const;
const common = { pretty: flag, help: { ...flag, short: "h" }, version: { ...flag, short: "v" } };
const service = { config: value, "no-config": flag, mirakurun: value, timeout: value };
const tuning = { ...service, ts: value, "service-id": value, priority: value, verbose: flag };
const filters = {
  scope: value, "postal-code": value, "all-regions": flag, region: value, "headlines-only": flag, limit: value,
  "no-amedas": flag, "no-wind-wave": flag, "include-inactive": flag,
  route: value, "include-forecast": flag, code: { ...value, multiple: true },
  market: value, query: value, all: flag, type: value, "include-raw": flag,
} as const;

async function stations() {
  return (await listStations()).map(({ station, acceptedServiceIds, remoteControlKeyId, topics: extractors }) => ({
    id: station.id, name: station.name, defaultServiceId: station.serviceId,
    acceptedServiceIds, networkId: station.networkId, remoteControlKeyId,
    topics: Object.entries(extractors).map(([id, extractor]) => {
      const { description, options } = extractor;
      return { id, description, options: options.map(key => "--" + key), defaultTimeoutMs: extractor.defaultTimeoutMs };
    }),
  }));
}

function parse(argv: string[]) {
  try {
    // parseArgs otherwise treats a negative priority as a separate option.
    const args = [...argv];
    const priority = args.indexOf("--priority");
    if (priority >= 0 && /^-\d+$/.test(args[priority + 1] ?? ""))
      args.splice(priority, 2, "--priority=" + args[priority + 1]);
    const result = parseArgs({ args, allowPositionals: true, tokens: true,
      options: { ...common, ...tuning, ...filters } });
    const seen = new Set<string>();
    for (const token of result.tokens) {
      if (token.kind !== "option") continue;
      if (token.name !== "code" && seen.has(token.name)) throw new Error("Duplicate --" + token.name);
      seen.add(token.name);
      if (token.value !== undefined && !token.value.trim()) throw new Error("Empty --" + token.name);
    }
    return result;
  } catch (error) {
    throw new UsageError("INVALID_ARGUMENT", (error as Error).message);
  }
}

type Values = ReturnType<typeof parse>["values"];

function integer(name: string, raw: string, min = Number.MIN_SAFE_INTEGER) {
  const n = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min)
    throw new UsageError("INVALID_OPTION", "Invalid integer for --" + name);
  return n;
}

function timeout(raw: string | undefined, fallback: number) {
  if (raw === undefined) return fallback;
  const ms = Math.round(Number(raw) * 1000);
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw) || ms < 1 || ms > 0x7fffffff)
    throw new UsageError("INVALID_TIMEOUT", "Expected a positive timeout in seconds");
  return ms;
}

function extractionOptions(v: Values) {
  const options: Record<string, unknown> = {};
  for (const key of ["scope", "market", "type", "region", "route", "query", "all"] as const)
    if (v[key] !== undefined) options[key] = v[key];
  if (v.limit !== undefined) options.limit = integer("limit", v.limit);
  if (v["include-raw"]) options.includeRaw = true;
  if (v["headlines-only"]) options.headlinesOnly = true;
  if (v["no-amedas"]) options.includeAmedas = false;
  if (v["no-wind-wave"]) options.includeWindWave = false;
  if (v["include-inactive"]) options.includeInactive = true;
  if (v["include-forecast"]) options.includeForecast = true;
  if (v.code) options.codes = v.code.flatMap(list => list.split(",")).map(code => code.trim().toUpperCase());
  return options;
}

export interface CliIO {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

async function execute({ values: v, positionals }: ReturnType<typeof parse>, io: CliIO) {
  const [command, id, topic] = positionals;
  if (v.version) return { version: createRequire(import.meta.url)("../../package.json").version };
  if (v.help) return {
    usage: ["datacast stations [--pretty]", "datacast services [--config <path> | --no-config] [--mirakurun <url>] [--timeout <seconds>] [--pretty]",
      "datacast fetch <station> <topic[,topic...]> [--config <path> | --no-config] [--region <region> | --postal-code <code> | --all-regions] [--mirakurun <url> | --ts <path>] [--service-id <id>] [--priority <n>] [--timeout <seconds>] [--pretty] [--verbose]"],
    environment: "DATACAST_MIRAKURUN_URL, DATACAST_CONFIG", stations: await stations(),
  };
  function allow(keys: string[]) {
    for (const key of Object.keys(v))
      if (!Object.hasOwn(common, key) && !keys.includes(key))
        throw new UsageError("UNSUPPORTED_OPTION", "Unsupported option --" + key);
  }
  if (command === "stations" && positionals.length === 1) {
    allow([]);
    return stations();
  }
  if (v.config && v["no-config"]) throw new UsageError("CONFLICTING_OPTIONS", "Cannot specify both --config and --no-config");
  if (command === "fetch" && v["all-regions"] && (v.region || v["postal-code"]))
    throw new UsageError("CONFLICTING_OPTIONS", "Cannot combine --all-regions with --region or --postal-code");
  const env = io.env ?? process.env;
  const config = loadConfig({ configPath: v.config, noConfig: v["no-config"], env });
  const url = v.mirakurun ?? env.DATACAST_MIRAKURUN_URL ?? config.mirakurun?.url;
  if (command === "services" && positionals.length === 1) {
    allow(Object.keys(service));
    if (!url) throw new UsageError("MISSING_INPUT", "Specify --mirakurun or DATACAST_MIRAKURUN_URL");
    const list = await new MirakurunClient(url, timeout(v.timeout, 5000)).getServices(io.signal);
    const definitions = await listStations();
    return list.map(s => ({ ...s, matchedStationId: definitions.find(def =>
      def.station.networkId === s.networkId && def.acceptedServiceIds.includes(s.serviceId))?.station.id ?? null }));
  }
  if (command !== "fetch" || !id || !topic || positionals.length !== 3)
    throw new UsageError("INVALID_COMMAND", "Expected stations, services or fetch <station> <topic[,topic...]>. See --help");
  if (v.region !== undefined && v["postal-code"] !== undefined)
    throw new UsageError("CONFLICTING_OPTIONS", "Cannot specify both --region and --postal-code");
  const station = await getStation(id);
  const topics = selectTopics(station, topic.split(","));
  allow([...Object.keys(tuning), ...topics.flatMap(t => t.extractor.options)]);
  if (v.ts && v.mirakurun) throw new UsageError("CONFLICTING_OPTIONS", "Choose one input");
  if (!v.ts && !url) throw new UsageError("MISSING_INPUT", "Specify --ts, --mirakurun or DATACAST_MIRAKURUN_URL");
  const timeoutMs = timeout(v.timeout, Math.max(...topics.map(t => t.extractor.defaultTimeoutMs)));
  const priority = v.priority === undefined ? config.mirakurun?.priority : integer("priority", v.priority);
  const supplied = v["service-id"] === undefined ? station.station.serviceId : integer("service-id", v["service-id"], 1);
  const composite = supplied > 65535;
  const serviceId = composite ? supplied % 100000 : supplied;
  const networkId = station.station.networkId;
  if (!station.acceptedServiceIds.includes(serviceId) || (composite && Math.floor(supplied / 100000) !== networkId))
    throw new UsageError("INVALID_SERVICE_ID", "Service does not belong to " + id);
  const options = extractionOptions(v);
  const topicOptions = new Map<string, typeof options>();
  const postalTopics = topics.filter(t => t.extractor.options.includes("postal-code"));
  if (id === "nhk-g-tokyo" && postalTopics.length) {
    const postal = v["postal-code"] ?? (v.region && isHyphenatedPostalCode(v.region) ? v.region : undefined);
    const location = postal !== undefined ? { postalCode: normalizePostalCode(postal) } :
      v.region === undefined ? config.defaults : undefined;
    if (location) delete options.region;
    for (const { name } of postalTopics) {
      if (name === "disaster" && v["all-regions"]) topicOptions.set(name, { ...options, allRegions: true });
      else if (location) topicOptions.set(name, { ...options, ...location });
    }
  }
  const target = composite ? { id: supplied } : { networkId, serviceId };
  const input = v.ts ? new TsFileInput(v.ts) :
    new MirakurunInput(new MirakurunClient(url!, timeoutMs), target, priority);
  const result = await runExtraction({ station, input, serviceId, topics, options, topicOptions, timeoutMs, signal: io.signal });
  if (v.verbose) io.stderr.write(JSON.stringify({ level: "debug", message: "Extraction complete", details: result.meta }) + "\n");
  return result;
}

export async function runCli(argv: string[], io: CliIO = process): Promise<number> {
  try {
    const args = parse(argv);
    const result = await execute(args, io);
    io.stdout.write(JSON.stringify(result, null, args.values.pretty ? 2 : undefined) + "\n");
    return ExitCode.OK;
  } catch (cause) {
    const { code, message, exitCode, details } = cause instanceof DatacastError ? cause :
      new DatacastError("UNEXPECTED_ERROR", cause instanceof Error ? cause.message : "Unexpected error");
    io.stderr.write(JSON.stringify({ error: { code, message, exitCode, details } }) + "\n");
    return exitCode;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const abort = () => controller.abort(new DatacastError("INTERRUPTED", "Interrupted by signal"));
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  try {
    process.exitCode = await runCli(process.argv.slice(2), {
      stdout: process.stdout, stderr: process.stderr, signal: controller.signal,
    });
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
