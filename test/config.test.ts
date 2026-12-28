import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadConfig, parseConfig } from "../src/core/config.js";

it("maps validated TOML settings and trims the region", () => {
  expect(parseConfig('[mirakurun]\nurl="https://example.org"\npriority=-2\n[defaults]\npostal_code="060-0001"'))
    .toEqual({ mirakurun: { url: "https://example.org", priority: -2 }, defaults: { postalCode: "0600001" } });
  expect(parseConfig('defaults.region=" 千代田区 "')).toEqual({ defaults: { region: "千代田区" } });
  expect(parseConfig("")).toEqual({});
});

it.each([
  "[broken", "[unknown]", "url=1", "defaults=1", "mirakurun=[]", "defaults=2025-01-01",
  "mirakurun.extra=true", "defaults.postalCode='1000001'", "mirakurun.url='ftp://host'",
  "mirakurun.url='https://user@host'", "mirakurun.url='http://:pass@host'", "mirakurun.url='https://user:pass@host'",
  "mirakurun.url='bad'", "mirakurun.url=1", "mirakurun.priority=0.1", "mirakurun.priority='1'",
  "mirakurun.priority=9007199254740992", "defaults.region=' '", "defaults.region=false",
  "defaults.postal_code=1000001", "defaults.postal_code='123'", "defaults.region='東京'\ndefaults.postal_code='1000001'",
])("rejects invalid configuration %s", text => {
  expect(() => parseConfig(text)).toThrow(expect.objectContaining({ code: "INVALID_CONFIG", exitCode: 2 }));
});

it("resolves one file in priority order and distinguishes missing and unreadable paths", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "datacast-config-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  function write(base: string, region: string) {
    const directory = join(base, "datacast-for-agents");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "config.toml");
    writeFileSync(path, `defaults.region="${region}"`);
    return path;
  }
  const env = { HOME: root, XDG_CONFIG_HOME: join(root, "xdg"), DATACAST_CONFIG: write(join(root, "env"), "env") };
  const configPath = write(join(root, "cli"), "cli");
  write(join(root, ".config"), "home");
  expect(loadConfig({ env: {} })).toEqual({});
  expect(loadConfig({ env: { HOME: root } }).defaults?.region).toBe("home");
  expect(loadConfig({ env: { ...env, DATACAST_CONFIG: "" } })).toEqual({});
  expect(loadConfig({ env: { HOME: root, XDG_CONFIG_HOME: "relative" } }).defaults?.region).toBe("home");
  expect(loadConfig({ env: { HOME: "", XDG_CONFIG_HOME: "relative" } })).toEqual({});
  expect(() => loadConfig({ env: { ...env, DATACAST_CONFIG: "   " } }))
    .toThrow(expect.objectContaining({ code: "CONFIG_NOT_FOUND" }));
  const spaced = join(root, "space ");
  write(spaced, "spaced");
  write(join(spaced, ".config"), "spaced home");
  expect(loadConfig({ env: { XDG_CONFIG_HOME: spaced } }).defaults?.region).toBe("spaced");
  expect(loadConfig({ env: { HOME: spaced } }).defaults?.region).toBe("spaced home");
  const xdg = write(env.XDG_CONFIG_HOME, "xdg");
  expect(loadConfig({ env: { ...env, DATACAST_CONFIG: "" } }).defaults?.region).toBe("xdg");
  expect(loadConfig({ env }).defaults?.region).toBe("env");
  expect(loadConfig({ env, configPath }).defaults?.region).toBe("cli");
  expect(loadConfig({ env, configPath: root, noConfig: true })).toEqual({});
  expect(loadConfig({ env: { HOME: configPath } })).toEqual({});
  expect(() => loadConfig({ env, configPath: root })).toThrow(expect.objectContaining({ code: "CONFIG_READ_ERROR", exitCode: 3 }));
  expect(() => loadConfig({ env, configPath: root + ".missing" })).toThrow(expect.objectContaining({ code: "CONFIG_NOT_FOUND", exitCode: 3 }));
  writeFileSync(xdg, "[");
  const defaults = { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME };
  expect(() => loadConfig({ env: defaults })).toThrow(expect.objectContaining({ code: "INVALID_CONFIG", exitCode: 2 }));
  rmSync(xdg);
  mkdirSync(xdg);
  expect(() => loadConfig({ env: defaults })).toThrow(expect.objectContaining({ code: "CONFIG_READ_ERROR", exitCode: 3 }));
});
