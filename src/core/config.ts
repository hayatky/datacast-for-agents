import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parse } from "smol-toml";
import { normalizePostalCode } from "../arib/zip-code.js";
import { InputError, UsageError } from "./errors.js";

export interface DatacastConfig {
  mirakurun?: { url?: string; priority?: number };
  defaults?: { postalCode?: string; region?: string };
}

function invalid(message: string): never {
  throw new UsageError("INVALID_CONFIG", message);
}

function table(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Date)
    invalid("Expected a TOML table");
  for (const key of Object.keys(value))
    if (!keys.includes(key)) invalid("Unknown configuration key: " + key);
}

export function parseConfig(text: string): DatacastConfig {
  let root;
  try { root = parse(text); }
  catch { invalid("Invalid TOML syntax"); }
  table(root, ["mirakurun", "defaults"]);
  const config: DatacastConfig = {};
  if (root.mirakurun !== undefined) {
    table(root.mirakurun, ["url", "priority"]);
    const { url, priority } = root.mirakurun;
    config.mirakurun = {};
    if (url !== undefined) {
      if (typeof url !== "string") invalid("Expected a string for mirakurun.url");
      const parsed = URL.parse(url);
      if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
        invalid("Expected an HTTP or HTTPS mirakurun.url without credentials");
      config.mirakurun.url = url.trim();
    }
    if (priority !== undefined) {
      if (typeof priority !== "number" || !Number.isSafeInteger(priority))
        invalid("Expected a safe integer for mirakurun.priority");
      config.mirakurun.priority = priority;
    }
  }
  if (root.defaults !== undefined) {
    table(root.defaults, ["postal_code", "region"]);
    const { postal_code, region } = root.defaults;
    config.defaults = {};
    if (postal_code !== undefined && region !== undefined)
      invalid("Cannot specify both defaults.postal_code and defaults.region");
    if (postal_code !== undefined) {
      if (typeof postal_code !== "string") invalid("Expected a string for defaults.postal_code");
      try { config.defaults.postalCode = normalizePostalCode(postal_code); }
      catch { invalid("Invalid defaults.postal_code"); }
    }
    if (region !== undefined) {
      if (typeof region !== "string" || !region.trim()) invalid("Expected a non-empty string for defaults.region");
      config.defaults.region = region.trim();
    }
  }
  return config;
}

export function loadConfig({ configPath, noConfig, env = process.env }: {
  configPath?: string; noConfig?: boolean; env?: NodeJS.ProcessEnv;
} = {}): DatacastConfig {
  if (noConfig) return {};
  const explicit = configPath ?? (env.DATACAST_CONFIG || undefined);
  const { HOME, XDG_CONFIG_HOME } = env;
  const base = XDG_CONFIG_HOME && isAbsolute(XDG_CONFIG_HOME) ? XDG_CONFIG_HOME : HOME && join(HOME, ".config");
  const path = explicit ?? (base && join(base, "datacast-for-agents", "config.toml"));
  if (!path) return {};
  let text;
  try {
    if (!statSync(path).isFile()) throw new InputError("CONFIG_READ_ERROR", "Expected a regular config file");
    text = readFileSync(path, "utf8");
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    const missing = code === "ENOENT" || code === "ENOTDIR";
    if (missing && explicit === undefined) return {};
    throw new InputError(missing ? "CONFIG_NOT_FOUND" : "CONFIG_READ_ERROR",
      "Cannot read configuration file", { path }, { cause });
  }
  return parseConfig(text);
}
