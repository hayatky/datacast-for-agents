import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCrc } from "@danything/arib/psi";
import { afterEach, expect, it, vi } from "vitest";
import { CarouselCollector } from "../src/arib/carousel.js";
import { runCli } from "../src/cli/index.js";
import { DatacastError } from "../src/core/errors.js";
import type { Module } from "./nhk-fixtures.js";
import { capture, ddb, dii, header, packet, word } from "./synthetic-ts.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });

async function cli(args: string[], env: NodeJS.ProcessEnv = {}, signal?: AbortSignal) {
  let stdout = "", stderr = "";
  const exit = await runCli(args, {
    stdout: { write: s => stdout += s }, stderr: { write: s => stderr += s }, env, signal,
  });
  if (exit) {
    expect(stdout).toBe("");
    expect(JSON.parse(stderr)).toEqual({ error: expect.objectContaining({
      code: expect.any(String), message: expect.any(String), exitCode: exit,
    }) });
  } else {
    expect(stdout.endsWith("\n")).toBe(true);
    if (!args.includes("--verbose")) expect(stderr).toBe("");
  }
  return { exit, stdout, stderr, json: JSON.parse(exit ? stderr : stdout) };
}

const mx = { id: 3239123610, serviceId: 23610, networkId: 32391, name: "MX", channel: { type: "GR", channel: "20" } };
const services = [mx, { ...mx, id: 3273601024, serviceId: 1024, networkId: 32736 }, { ...mx, id: 123610, networkId: 1 }];
async function serve(stream: RequestListener, catalog = services) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    if (req.url === "/api/services") res.end(JSON.stringify(catalog));
    else stream(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing address");
  cleanups.push(async () => {
    if (!server.listening) return;
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
  });
  return { requests, url: "http://127.0.0.1:" + address.port, server };
}

async function file(bytes: Buffer) {
  const root = await mkdtemp(join(tmpdir(), "datacast-cli-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "test.ts");
  await writeFile(path, bytes);
  return path;
}

function newsTs(serviceId: number) {
  const pat = packet(0, withCrc([...header(0), ...word(serviceId), 0xe1, 0]));
  const pmt = packet(256, withCrc([...header(2).slice(0, 3), ...word(serviceId), 0xc1, 0, 0,
    0xe1, 1, 0xf0, 0, 0x0d, 0xe1, 1, 0xf0, 7, 0x52, 1, 0x60, 0xfd, 2, 0, 12]));
  const body = Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n--X\r\n" +
    "Content-Location: mxt-news.btb\r\nContent-Type: application/octet-stream\r\n\r\n" +
    "\x00\x02\x01A\x00\x02\x01B\r\n--X--\r\n");
  return Buffer.concat([pat, pmt, dii(body.length, 150, undefined, "multipart/mixed", 3, 0, 257, 3),
    packet(257, ddb(0, [...body], 7, 3, 3), 1)]);
}

const news = ["fetch", "tokyo-mx", "news"];
it("lists both stations, all nine topics, options and timeouts", async () => {
  const { json, stdout, exit } = await cli(["stations", "--pretty"]);
  expect(exit).toBe(0);
  expect(stdout).toBe(JSON.stringify(json, null, 2) + "\n");
  expect(json.map((s: { id: string }) => s.id)).toEqual(["nhk-g-tokyo", "tokyo-mx"]);
  expect(json.map((s: { topics: {id:string}[] }) => s.topics.map(t => t.id).sort())).toEqual([
    ["disaster", "news", "traffic", "weather"], ["fx", "indices", "news", "rankings", "stocks"],
  ]);
  const timeouts: Record<string, Record<string, number>> = {
    "nhk-g-tokyo": { news: 20_000, weather: 25_000, disaster: 25_000, traffic: 25_000 },
    "tokyo-mx": { stocks: 35_000, indices: 25_000, fx: 25_000, rankings: 35_000, news: 60_000 },
  };
  for (const station of json) for (const topic of station.topics) {
    expect(topic.description).toBeTruthy();
    expect(topic.options).toBeInstanceOf(Array);
    expect(topic.defaultTimeoutMs).toBe(timeouts[station.id]![topic.id]);
  }
});
it("returns help and version as JSON", async () => {
  expect((await cli(["-h"])).json.usage).toHaveLength(3);
  expect((await cli(["-v"])).json.version).toMatch(/^\d+\./);
});
it("matches both network and service IDs", async () => {
  const { url } = await serve((_, res) => res.end());
  const { json } = await cli(["services", "--mirakurun", url, "--timeout", "1"]);
  expect((await cli(["services"], { DATACAST_MIRAKURUN_URL: url })).json).toEqual(json);
  expect(json.map((s: {matchedStationId:string|null}) => s.matchedStationId)).toEqual(["tokyo-mx", "nhk-g-tokyo", null]);
});
it("extracts synthetic news from disk, ignores the environment with --ts and separates logs", async () => {
  const path = await file(newsTs(23608));
  const { json, exit, stderr, stdout } = await cli([...news, "--ts", path, "--limit", "1", "--verbose"],
    { DATACAST_MIRAKURUN_URL: "invalid" });
  expect(exit).toBe(0);
  expect(stdout).toBe(JSON.stringify(json) + "\n");
  expect(json.data).toMatchObject({ total: 2, items: [{ headline: "A" }] });
  expect(JSON.parse(stderr).level).toBe("debug");
});
it.each(["23610", "3239123610"])("resolves %s and cancels the open HTTP stream after extraction", async id => {
  let path, priority;
  let onClose!: () => void;
  const closed = new Promise<void>(resolve => { onClose = resolve; });
  const { url, requests } = await serve((req, res) => {
    path = req.url;
    priority = req.headers["x-mirakurun-priority"];
    res.on("close", onClose);
    res.write(newsTs(23610));
  });
  const args = [...news, "--service-id", id, "--priority", "2", "--timeout", "1"];
  if (id === "23610") args.push("--mirakurun", url);
  const result = await cli(args, { DATACAST_MIRAKURUN_URL: url });
  expect(result.exit).toBe(0);
  expect(result.json.station.serviceId).toBe(23610);
  expect(result.json.data.items).toHaveLength(2);
  expect(path).toBe("/api/services/3239123610/stream?decode=1");
  expect(priority).toBe("2");
  expect(requests).toEqual([path]);
  await closed;
});

it.each([
  "fetch tokyo-mx indices, --ts x", "fetch tokyo-mx ,indices --ts x",
  "fetch tokyo-mx fx,,indices --ts x", "fetch tokyo-mx fx,fx --ts x",
  "fetch tokyo-mx fx,indices --limit 1 --ts x", "fetch nhk-g-tokyo news --limit 0 --ts x",
  "fetch tokyo-mx stocks --limit 0 --ts x", "fetch tokyo-mx news --include-raw --ts x",
  "", "bad", "stations --limit 1", "services", "fetch", "fetch unknown news", "fetch tokyo-mx unknown",
  "fetch nhk-g-tokyo news", "fetch tokyo-mx fx --ts x --mirakurun http://localhost",
  "fetch nhk-g-tokyo news --ts x --scope invalid", "fetch nhk-g-tokyo weather --ts x --limit 2",
  "fetch tokyo-mx news --ts x --scope local", "fetch tokyo-mx stocks --ts x --market bad",
  "fetch tokyo-mx stocks --ts x --code 7203,", "fetch tokyo-mx rankings --ts x --type bad",
  ...["--priority 1.5", "--timeout 0", "--timeout abc", "--limit -2", "--limit 2.1", "--service-id 1024",
    "--quiet", "--limit 0", "--bogus", "--limit", "--limit 1 --limit 2"].map(opt => "fetch tokyo-mx news --ts x " + opt),
])("rejects invalid arguments %s", async line => {
  expect((await cli(line ? line.split(" ") : [])).exit).toBe(2);
});
it("distinguishes missing files, unavailable servers and incomplete carousels", async () => {
  const path = await file(capture);
  expect((await cli([...news, "--ts", path + ".missing"])).exit).toBe(3);
  const { server, url } = await serve((_, res) => res.end());
  const done = once(server, "close");
  server.close();
  await done;
  expect((await cli([...news, "--mirakurun", url])).exit).toBe(3);
  const result = await cli([...news, "--ts", path]);
  expect(result.exit).toBe(5);
  expect(result.json.error.code).toBe("REQUIRED_MODULES_MISSING");
});
it.each(["timeout", "abort"])("closes a pending response on %s", async mode => {
  const controller = new AbortController();
  let onClose!: () => void;
  const closed = new Promise<void>(resolve => { onClose = resolve; });
  const { url } = await serve((_, res) => {
    res.on("close", onClose);
    res.write(capture);
    if (mode === "abort") controller.abort(new DatacastError("INTERRUPTED"));
  });
  const result = await cli([...news, "--service-id", "23610", "--mirakurun", url,
    "--timeout", mode === "abort" ? "5" : "0.25"], {}, controller.signal);
  expect(result.exit).toBe(mode === "abort" ? 1 : 4);
  await closed;
});

it.each(["SIGINT", "SIGTERM"] as const)("releases the stream on %s in the CLI process", async signal => {
  let onClose!: () => void;
  const closed = new Promise<void>(resolve => { onClose = resolve; });
  const { url } = await serve((_, res) => {
    res.on("close", onClose);
    res.write(capture);
    child.kill(signal);
  });
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli/index.ts", ...news,
    "--mirakurun", url, "--service-id", "23610"]);
  let stdout = "", stderr = "";
  child.stdout.on("data", data => stdout += data);
  child.stderr.on("data", data => stderr += data);
  try {
    expect(await once(child, "close")).toEqual([1, null]);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr).error).toMatchObject({ code: "INTERRUPTED", exitCode: 1 });
    await closed;
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});

function marketTs() {
  const pat = packet(0, withCrc([...header(0), ...word(23608), 0xe1, 0]));
  const pmt = packet(256, withCrc([...header(2).slice(0, 3), ...word(23608), 0xc1, 0, 0,
    0xe1, 1, 0xf0, 0, 13, 0xe1, 1, 0xf0, 3, 0x52, 1, 0x50]));
  const part = (name: string, rows: string[][]) =>
    "--X\r\nContent-Location: 12seg-" + name + ".btb\r\nContent-Type: application/octet-stream\r\n\r\n" +
    rows.map(row => {
      const fields = row.map(s => String.fromCharCode(s.length) + s).join("");
      return String.fromCharCode(fields.length) + fields;
    }).join("") + "\r\n";
  const body = Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n" +
    part("shisuu", [["1", "+1", ""], ["2", "0", ""], ["3", "-", ""]]) +
    part("kawase", [["1-2", "", ""], ["?", "", ""]]) + "--X--\r\n");
  const packets = [pat, pmt, dii(body.length, 128, undefined, "multipart/mixed", 3, 0, 257, 4096)];
  for (let i = 0; i * 128 < body.length; i++)
    packets.push(packet(257, ddb(i, [...body.subarray(i * 128, (i + 1) * 128)], 7, 3, 4096), i + 1));
  return Buffer.concat(packets);
}

it("collects indices and FX in one direct stream and reports the shared module once", async () => {
  const { url, requests } = await serve((_, res) => res.write(marketTs()));
  const { json, exit } = await cli(["fetch", "tokyo-mx", "indices,fx", "--mirakurun", url, "--timeout", "1"]);
  expect(exit).toBe(0);
  expect(requests).toEqual(["/api/services/3239123608/stream?decode=1"]);
  expect(json.topics).toEqual(["indices", "fx"]);
  expect(json.topic).toBeUndefined();
  expect(json.data).toBeUndefined();
  expect(json.results.indices.publishedAt).toBeNull();
  expect(json.results.indices.data.items[0]).not.toHaveProperty("valueRaw");
  expect(json.results.fx.data.items[0]).not.toHaveProperty("raw");
  expect(json.results.fx.data.items[1].raw).toBe("?");
  expect(json.meta.modulesUsed).toEqual([{ componentTag: 80, moduleId: 4096, version: 3 }]);
  const raw = await cli(["fetch", "tokyo-mx", "fx,indices", "--ts", await file(marketTs()), "--include-raw"]);
  expect(raw.json.results.fx.data.items[0].raw).toBe("1-2");
  expect(raw.json.results.indices.data.items[0].changeRaw).toBe("+1");
});

it("allows the union of options and waits for missing topics", async () => {
  const result = await cli(["fetch", "tokyo-mx", "indices,news", "--ts", await file(marketTs()),
    "--include-raw", "--limit", "1"]);
  expect(result.exit).toBe(5);
  expect(result.json.error.details.missing).toEqual([{ componentTag: 96, moduleId: 3 }]);
});

it("uses one deadline for stream headers and body", async () => {
  const { url } = await serve((_, res) => {
    setTimeout(() => res.flushHeaders(), 160);
    const body = setTimeout(() => res.end(newsTs(23608)), 320);
    res.on("close", () => clearTimeout(body));
  });
  const result = await cli([...news, "--mirakurun", url, "--timeout", ".24"]);
  expect(result.exit).toBe(4);
  expect(result.json.error.code).toBe("TIMEOUT");
});

it("keeps SERVICE_NOT_FOUND and exit 3 for direct stream 404s", async () => {
  const { url } = await serve((_, res) => res.writeHead(404).end());
  const result = await cli([...news, "--mirakurun", url]);
  expect(result.exit).toBe(3);
  expect(result.json.error.code).toBe("SERVICE_NOT_FOUND");
});

it("fetches national news and city weather together, reserving news regions for local articles", async () => {
  const { weatherInput, short, long, u16 } = await import("./nhk-fixtures.js");
  const modules = weatherInput().modules;
  const articles = {
    "head.btb": short(1, short("id"), 0, short("03/04:05"), 1, short("title"), 0, 0, 0, short(), short()),
    "news1.btb": long(u16(1), long("body")),
  };
  const packets = [newsTs(1024).subarray(0, 376)];
  let counter = 0;
  for (const { moduleId, files } of [...modules, { moduleId: 257,
    files: Object.entries(articles).map(([contentLocation, data]) => ({ contentLocation, data })) }]) {
    const body = Buffer.concat([Buffer.from("Content-Type: multipart/mixed; boundary=X\r\n\r\n"),
      ...files.flatMap(f => [Buffer.from(`--X\r\nContent-Location: ${f.contentLocation}\r\nContent-Type: a/b\r\n\r\n`),
        f.data, Buffer.from("\r\n")]), Buffer.from("--X--")]);
    packets.push(dii(body.length, 150, undefined, "multipart/mixed", 3, counter++ & 15, 257, moduleId));
    for (let i = 0; i < body.length; i += 150)
      packets.push(packet(257, ddb(i / 150, [...body.subarray(i, i + 150)], 7, 3, moduleId), counter++ & 15));
  }
  const path = await file(Buffer.concat(packets));
  const result = await cli(["fetch", "nhk-g-tokyo", "news,weather", "--region", "13101", "--ts", path]);
  expect(result.exit).toBe(0);
  expect(result.json.results.news.data.articles[0].body).toBe("body");
  expect(result.json.results.weather.data.location.cityCode).toBe(13101);
  const args = ["fetch", "nhk-g-tokyo", "news,weather", "--ts", path];
  const postal = await cli([...args, "--postal-code", "060-0001"]);
  expect(postal.json.results.news.data.articles[0].body).toBe("body");
  expect(postal.json.results.weather.data.location.cityCode).toBe(1101);
  const config = await file(Buffer.from('mirakurun.url="https://example.org"\ndefaults.postal_code="0600001"'));
  expect((await cli([...args, "--config", config])).json.results.weather.data.location.cityCode).toBe(1101);
  const override = await cli([...args, "--config", config, "--region", "Town"]);
  expect(override.json.results.weather.data.location.cityCode).toBe(13101);
  const local = await cli(["fetch", "nhk-g-tokyo", "news", "--scope", "local", "--region", "invalid", "--ts", path]);
  expect(local.json.error.code).toBe("INVALID_REGION");
});

it("looks up a custom stream ID only after a derived ID returns 404", async () => {
  const { requests, url } = await serve((req, res) => {
    if (req.url === "/api/services/42/stream?decode=1") res.end(newsTs(mx.serviceId));
    else res.writeHead(404).end();
  }, [{ ...mx, id: 42 }]);
  const args = [...news, "--mirakurun", url, "--service-id"];
  expect((await cli([...args, "23610"])).exit).toBe(0);
  const direct = "/api/services/3239123610/stream?decode=1";
  expect(requests.splice(0)).toEqual([direct, "/api/services", "/api/services/42/stream?decode=1"]);
  expect(await cli([...args, String(mx.id)])).toMatchObject({ exit: 3, json: { error: { code: "SERVICE_NOT_FOUND" } } });
  expect(requests).toEqual([direct]);
});

it("selects Mirakurun URLs by CLI, environment and config, and overrides priority independently", async () => {
  const priorities: unknown[] = [];
  const { url, requests } = await serve((req, res) => {
    priorities.push(req.headers["x-mirakurun-priority"]);
    res.end(newsTs(23608));
  });
  const other = await serve((_, res) => res.end());
  const env = { DATACAST_CONFIG: await file(Buffer.from(`[mirakurun]\nurl="${url}"\npriority=-2`)) };
  expect((await cli(["services"], env)).exit).toBe(0);
  expect((await cli(news, env)).exit).toBe(0);
  expect((await cli([...news, "--priority", "0"], env)).exit).toBe(0);
  expect(priorities).toEqual(["-2", "0"]);
  const override = { ...env, DATACAST_MIRAKURUN_URL: other.url };
  expect((await cli(["services"], override)).exit).toBe(0);
  expect((await cli(["services", "--mirakurun", url], override)).exit).toBe(0);
  expect(other.requests).toEqual(["/api/services"]);
  expect(requests.filter(r => r === "/api/services")).toHaveLength(2);
  expect((await cli(["services", "--no-config"], env)).json.error.code).toBe("MISSING_INPUT");
});

it("rejects conflicting options before opening input", async () => {
  for (const command of [["services"], news]) {
    const result = await cli([...command, "--config", "missing", "--no-config"]);
    expect(result.json.error).toMatchObject({ code: "CONFLICTING_OPTIONS", exitCode: 2 });
    expect((await cli([...command, "--config", "missing"])).json.error).toMatchObject({ code: "CONFIG_NOT_FOUND", exitCode: 3 });
  }
  for (const topic of ["news", "traffic", "weather", "disaster"]) {
    const args = ["fetch", "nhk-g-tokyo", topic, "--ts", "missing", "--postal-code", "1000001", "--region", "Town"];
    expect((await cli(args)).json.error.code).toBe("CONFLICTING_OPTIONS");
  }
});

it("scopes location defaults to NHK weather and warnings even alongside local news", async ({ onTestFinished }) => {
  const { weatherInput, disasterInput, state, bytes, short, long } = await import("./nhk-fixtures.js");
  const input = weatherInput();
  const warnings = disasterInput(20, false);
  input.modules[1]!.files.push(...warnings.modules[1]!.files);
  input.modules.push(...warnings.modules.slice(2));
  const ids = [257, 258, 259, 260, 261, 262, 263];
  const localnews = bytes(...["20250203141112", "Title", "id", "20250203141112", "0", "1", "body"]
    .map(value => long(long(value))));
  const local = state([112, 256, {
    config: bytes(...ids.map(id => short(short("name"), short(id.toString(16).padStart(4, "0")), short(), short()))),
  }], ...ids.map<Module>(id => [112, id, { localnews }]));
  input.components.push(...local.components);
  input.modules.push(...local.modules);
  const collect = vi.spyOn(CarouselCollector.prototype, "collect").mockResolvedValue(input);
  onTestFinished(() => collect.mockRestore());
  const args = ["fetch", "nhk-g-tokyo"];
  const both = await cli([...args, "weather,disaster", "--postal-code", "100-0001", "--ts", "fixture"]);
  expect(both.json.results.weather.data.location.cityCode).toBe(13101);
  expect(both.json.results.disaster.data.warnings.municipalities[0].cityCode).toBe(13101);
  const config = await file(Buffer.from('defaults.region="Sapporo"'));
  const localArgs = [...args, "news,weather", "--scope", "local", "--ts", "fixture", "--config", config];
  const alias = await cli([...localArgs, "--region", "100-0001"]);
  const explicit = await cli([...localArgs, "--postal-code", "100-0001"]);
  expect(alias.exit, alias.stderr).toBe(0);
  expect(alias.json.results).toEqual(explicit.json.results);
  expect(alias.json.results.weather.data.location.cityCode).toBe(13101);
  expect(alias.json.results.news.data.articles).toHaveLength(7);
  for (const region of ["foo", "100-0001"]) {
    const conflict = await cli([...localArgs, "--region", region, "--postal-code", "100-0001"]);
    expect(conflict.json.error.code).toBe("CONFLICTING_OPTIONS");
  }
  const newsOnly = await cli([...args, "news", "--scope", "local", "--region", "100-0001", "--ts", "fixture"]);
  expect(newsOnly.json.error.code).toBe("INVALID_REGION");
  const mixed = await cli([...args, "news,weather", "--scope", "local", "--ts", "fixture", "--config", config]);
  expect(mixed.exit, mixed.stderr).toBe(0);
  expect(mixed.json.results.weather.data.location.cityCode).toBe(1101);
  expect(mixed.json.results.news.data.articles).toHaveLength(7);
});

it("advertises --all-regions only for NHK disaster and rejects conflicting filters before loading config", async () => {
  const { json } = await cli(["--help"]);
  expect(json.usage.join(" ")).toContain("--all-regions");
  for (const station of json.stations) {
    for (const topic of station.topics) {
      const supported = station.id === "nhk-g-tokyo" && topic.id === "disaster";
      expect(topic.options.includes("--all-regions")).toBe(supported);
      if (!supported) {
        const result = await cli(["fetch", station.id, topic.id, "--all-regions"]);
        expect(result.json.error).toMatchObject({ code: "UNSUPPORTED_OPTION", exitCode: 2 });
      }
    }
  }
  for (const key of ["--postal-code", "--region"]) {
    const result = await cli(["fetch", "nhk-g-tokyo", "disaster", "--all-regions", key, "1000001", "--config", "missing"]);
    expect(result.json.error).toMatchObject({ code: "CONFLICTING_OPTIONS", exitCode: 2,
      message: "Cannot combine --all-regions with --region or --postal-code" });
  }
});

it("keeps configured tuning and weather location while requesting nationwide warnings", async ({ onTestFinished }) => {
  const { weatherInput, disasterInput } = await import("./nhk-fixtures.js");
  const input = weatherInput();
  const warnings = disasterInput(20, false);
  input.modules[1]!.files.push(...warnings.modules[1]!.files);
  input.modules.push(...warnings.modules.slice(2));
  const priorities: string[] = [];
  const { url } = await serve((req, res) => {
    priorities.push(String(req.headers["x-mirakurun-priority"]));
    res.end("fixture");
  });
  const collect = vi.spyOn(CarouselCollector.prototype, "collect").mockImplementation(async chunks => {
    for await (const _ of chunks) break;
    return input;
  });
  onTestFinished(() => collect.mockRestore());
  for (const [location, expected] of [['defaults.postal_code="0600001"', 1101], ['defaults.region="Sapporo"', 1101], ["", 13101]] as const) {
    const config = await file(Buffer.from(`mirakurun.url="${url}"\nmirakurun.priority=3\n${location}`));
    for (const topic of ["disaster", "weather,disaster"]) {
      const result = await cli(["fetch", "nhk-g-tokyo", topic, "--config", config, "--all-regions", "--include-inactive"]);
      expect(result.exit, result.stderr).toBe(0);
      const { results } = result.json;
      if (topic !== "disaster") expect(results.weather.data.location.cityCode).toBe(expected);
      const data = topic === "disaster" ? result.json.data : results.disaster.data;
      expect(data.warnings.municipalities.map((m: { cityCode: number }) => m.cityCode)).toEqual([13101, 1101]);
    }
  }
  expect(priorities).toEqual(Array(6).fill("3"));
});
