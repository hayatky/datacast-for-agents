import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ExitCode, InputError, TimeoutError } from "../src/core/errors.js";
import { MirakurunClient, MirakurunInput, resolveService } from "../src/input/mirakurun.js";
import { TsFileInput } from "../src/input/ts-file.js";

it.each(["https://user@host", "http://:pass@host", "https://user:pass@host"])("rejects credentials in %s", url => {
  expect(() => new MirakurunClient(url)).toThrow(inputError("INVALID_URL"));
});

const signal = new AbortController().signal;
const channel = { type: "GR", channel: "27" };
const service = { id: 3273601024, serviceId: 1024, networkId: 32736, name: "NHK総合", channel };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
});

async function serve(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing TCP port");
  async function close() {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  cleanups.push(close);
  return { url: `http://127.0.0.1:${address.port}`, close };
}

function inputError(code: string) {
  return expect.objectContaining({ name: "InputError", code, exitCode: ExitCode.INPUT_ERROR });
}

it("reads API metadata and releases the service stream on break", async () => {
  const requests: string[] = [];
  let closed = false;
  let priority;
  const { url } = await serve((req, res) => {
    requests.push(req.url!);
    if (req.url === "/api/services") res.end(JSON.stringify([service]));
    else {
      priority = req.headers["x-mirakurun-priority"];
      res.on("close", () => { closed = true; });
      res.write("ts");
    }
  });
  const client = new MirakurunClient(url + "/api/");
  const found = await client.resolveService({ serviceId: 1024, networkId: 32736 });
  expect(found).toEqual(service);
  const input = new MirakurunInput(client, found, 0);
  for await (const chunk of input.open(signal)) {
    expect(Buffer.from(chunk).toString()).toBe("ts");
    expect(closed).toBe(false);
    break;
  }
  await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
  expect(requests.at(-1)).toBe("/api/services/3273601024/stream?decode=1");
  expect(priority).toBe("0");
  await input.close();
});

it("resolves service selectors without silently choosing between networks", () => {
  const services = [service, { ...service, networkId: 2, id: 2, name: "other" }];
  expect(resolveService(services, { id: 2 })).toBe(services[1]);
  expect(() => resolveService(services, { serviceId: 1024 })).toThrow(inputError("AMBIGUOUS_SERVICE"));
  expect(() => resolveService(services, { id: 0 })).toThrow(inputError("SERVICE_NOT_FOUND"));
});

it.each(["abort", "close"] as const)("releases a service during a pending read on %s", async action => {
  let closed = false;
  let path;
  const { url } = await serve((req, res) => {
    path = req.url;
    res.on("close", () => { closed = true; });
    res.write("first");
  });
  const controller = new AbortController();
  const input = new MirakurunInput(new MirakurunClient(url), service);
  const iterator = input.open(controller.signal);
  expect((await iterator.next()).done).toBe(false);
  expect(path).toBe("/api/services/3273601024/stream?decode=1");
  const pending = iterator.next();
  if (action === "abort") {
    controller.abort(new TimeoutError());
    await expect(pending).rejects.toBe(controller.signal.reason);
  } else {
    await input.close();
    expect((await pending).done).toBe(true);
  }
  await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
  await input.close();
});

it.each([[503, "TUNER_BUSY"], [404, "SERVICE_NOT_FOUND"]] as const)(
  "maps HTTP %i to an input error", async (status, code) => {
    const { url } = await serve((_, res) => res.writeHead(status).end());
    const client = new MirakurunClient(url, 400);
    await expect(client.getServices()).rejects.toEqual(inputError(code));
    await expect(new MirakurunInput(client, service).open(signal).next()).rejects.toEqual(inputError(code));
  },
);

it("rejects invalid schemes and reports refused connections", async () => {
  expect(() => new MirakurunClient("file:///tmp")).toThrow(inputError("INVALID_URL"));
  const { url, close } = await serve(() => {});
  await close();
  const client = new MirakurunClient(url);
  await expect(client.getServices()).rejects.toEqual(inputError("MIRAKURUN_UNREACHABLE"));
  await expect(new MirakurunInput(client, service).open(signal).next())
    .rejects.toEqual(inputError("MIRAKURUN_UNREACHABLE"));
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "datacast-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "input.ts");
}

it("reads a file and preserves the abort reason during early termination", async () => {
  const path = await fixture();
  const data = Buffer.alloc(256 * 1024, 0x47);
  await writeFile(path, data);
  const input = new TsFileInput(path);
  const chunks = [];
  for await (const chunk of input.open(signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks).equals(data)).toBe(true);
  const controller = new AbortController();
  const iterator = input.open(controller.signal);
  expect((await iterator.next()).done).toBe(false);
  controller.abort(new TimeoutError());
  await expect(iterator.next()).rejects.toBe(controller.signal.reason);
  await input.close();
});

it("wraps a missing file error", async () => {
  const read = new TsFileInput(await fixture()).open(signal).next();
  await expect(read).rejects.toBeInstanceOf(InputError);
  await expect(read).rejects.toEqual(inputError("FILE_READ_ERROR"));
});

it("releases the tuner on abort even before the consumer resumes iteration", async () => {
  let closed = false;
  const { url } = await serve((_, res) => {
    res.on("close", () => { closed = true; });
    res.write("first");
  });
  const controller = new AbortController();
  const input = new MirakurunInput(new MirakurunClient(url), service);
  const iterator = input.open(controller.signal);
  expect((await iterator.next()).done).toBe(false);
  controller.abort();
  await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
  await iterator.return(undefined);
});

it.each(["stream headers", "metadata headers", "metadata body"])("times out stalled %s", async stage => {
  const { url } = await serve((_, res) => {
    if (stage === "metadata body") res.write("[");
  });
  const client = new MirakurunClient(url, 80);
  const pending = stage === "stream headers"
    ? new MirakurunInput(client, service).open(signal).next()
    : client.getServices();
  await expect(pending).rejects.toBeInstanceOf(TimeoutError);
  await expect(pending).rejects.toMatchObject({ exitCode: ExitCode.TIMEOUT });
});

it("keeps a stream alive beyond the header timeout", async () => {
  let path;
  const { url } = await serve((req, res) => {
    path = req.url;
    res.flushHeaders();
    setTimeout(() => res.end("ts"), 180);
  });
  const input = new MirakurunInput(new MirakurunClient(url, 100), service);
  const chunks = [];
  for await (const chunk of input.open(signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("ts");
  expect(path).toBe("/api/services/3273601024/stream?decode=1");
});

it.each([
  ["getServices", "not JSON"],
  ["getServices", "{}"],
  ["getServices", JSON.stringify([service, { ...service, channel: null }])],
  ["getServices", JSON.stringify([{ ...service, id: "1" }])],
] as const)("rejects malformed %s responses (%s)", async (method, body) => {
  const { url } = await serve((_, res) => res.end(body));
  await expect(new MirakurunClient(url)[method]()).rejects.toEqual(inputError("INVALID_API_RESPONSE"));
});

it.each([[500, "MIRAKURUN_HTTP_ERROR"], [302, "UNEXPECTED_REDIRECT"]] as const)(
  "rejects HTTP %i before parsing or following Location", async (status, code) => {
    const paths: string[] = [];
    const { url } = await serve((req, res) => {
      paths.push(req.url!);
      if (req.url === "/other") res.end("[]");
      else res.writeHead(status, { Location: "/other" }).end("<html>Error</html>");
    });
    const client = new MirakurunClient(url);
    await expect(client.getServices()).rejects.toEqual(inputError(code));
    await expect(new MirakurunInput(client, service).open(signal).next()).rejects.toEqual(inputError(code));
    expect(paths).toEqual(["/api/services", "/api/services/3273601024/stream?decode=1"]);
  },
);

it("closes the server socket when the consumer throws", async () => {
  let closed = false;
  const { url } = await serve((req, res) => {
    req.socket.once("close", () => { closed = true; });
    res.write("ts");
  });
  const failure = new Error("consumer failed");
  const input = new MirakurunInput(new MirakurunClient(url), service);
  async function consume() {
    for await (const _chunk of input.open(signal)) throw failure;
  }
  await expect(consume()).rejects.toBe(failure);
  await expect.poll(() => closed, { timeout: 1000 }).toBe(true);
});

it.each(["file", "stream"])("isolates reopened %s from the prior iterator", async kind => {
  let sendNext = () => {};
  let input: TsFileInput | MirakurunInput;
  if (kind === "file") {
    const path = await fixture();
    await writeFile(path, Buffer.alloc(256 * 1024, 0x47));
    input = new TsFileInput(path);
  } else {
    const { url } = await serve((_, res) => {
      sendNext = () => res.end("second");
      res.write("first");
    });
    input = new MirakurunInput(new MirakurunClient(url), service);
  }
  const previous = input.open(signal);
  expect((await previous.next()).done).toBe(false);
  await input.close();
  const current = input.open(signal);
  expect((await current.next()).done).toBe(false);
  await previous.return(undefined);
  await expect(input.open(signal).next()).rejects.toEqual(inputError("INPUT_ALREADY_OPEN"));
  sendNext();
  expect((await current.next()).done).toBe(false);
  await current.return(undefined);
});

it.each([{ catalog: [] }, { catalog: [service] }])("does not retry a missing or unchanged service ID (%j)", async ({ catalog }) => {
  const paths: string[] = [];
  const { url } = await serve((req, res) => {
    paths.push(req.url!);
    if (req.url === "/api/services") res.end(JSON.stringify(catalog));
    else res.writeHead(404).end();
  });
  const target = { serviceId: 1024, networkId: 32736 };
  await expect(new MirakurunClient(url).stream(target, signal)).rejects.toEqual(inputError("SERVICE_NOT_FOUND"));
  expect(paths).toEqual(["/api/services/3273601024/stream?decode=1", "/api/services"]);
});

it("shares the stream deadline across direct headers, lookup and retry", async () => {
  const paths: string[] = [];
  const { url } = await serve((req, res) => {
    paths.push(req.url!);
    if (req.url === "/api/services") res.end(JSON.stringify([{ ...service, id: 42 }]));
    else if (req.url?.includes("/42/")) setTimeout(() => res.end("late"), 200);
    else setTimeout(() => res.writeHead(404).end(), 200);
  });
  const target = { serviceId: 1024, networkId: 32736 };
  await expect(new MirakurunClient(url, 320).stream(target, signal)).rejects.toBeInstanceOf(TimeoutError);
  expect(paths).toEqual(["/api/services/3273601024/stream?decode=1", "/api/services", "/api/services/42/stream?decode=1"]);
});

function mockTuner() {
  vi.useFakeTimers();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("streams after two busy responses with exponential backoff", async () => {
  const fetch = mockTuner();
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response("ok"));
  const client = new MirakurunClient("http://tuner", 100, { initialDelayMs: 5, maxDelayMs: 10 });
  const pending = client.stream(service, signal);
  await vi.advanceTimersByTimeAsync(14);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  const reader = await pending;
  expect(fetch).toHaveBeenCalledTimes(3);
  expect((await reader.read()).value).toEqual(new TextEncoder().encode("ok"));
  expect((await reader.read()).done).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[40, 1, 0], [50, 1, 0], [350, 4, 250]])(
  "preserves TUNER_BUSY when the next delay would reach the %i ms deadline", async (timeout, calls, elapsed) => {
    const fetch = mockTuner();
    const client = new MirakurunClient("http://tuner", timeout, { initialDelayMs: 50, maxDelayMs: 100 });
    const result = expect(client.stream(service, signal)).rejects.toEqual(inputError("TUNER_BUSY"));
    await vi.advanceTimersByTimeAsync(elapsed);
    await result;
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("aborts a pending busy wait immediately and clears both timers", async () => {
  const fetch = mockTuner();
  const controller = new AbortController();
  const pending = new MirakurunClient("http://tuner").stream(service, controller.signal);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(2);
  const reason = new Error("interrupted");
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(vi.getTimerCount()).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("retries only the resolved stream ID and counts lookup time against the deadline", async () => {
  const fetch = mockTuner();
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 600));
      return Response.json([{ ...service, id: 42 }]);
    });
  const client = new MirakurunClient("http://tuner", 2000);
  const result = expect(client.stream({ networkId: 32736, serviceId: 1024 }, signal)).rejects.toEqual(inputError("TUNER_BUSY"));
  await vi.advanceTimersByTimeAsync(1100);
  await result;
  expect(fetch.mock.calls.map(([url]) => String(url).split("/api/")[1])).toEqual([
    "services/3273601024/stream?decode=1", "services", "services/42/stream?decode=1", "services/42/stream?decode=1",
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[404, "SERVICE_NOT_FOUND"], [500, "MIRAKURUN_HTTP_ERROR"], [302, "UNEXPECTED_REDIRECT"]] as const)(
  "never retries HTTP %i for an explicit stream ID", async (status, code) => {
    const fetch = mockTuner().mockResolvedValueOnce(new Response(null, { status }));
    await expect(new MirakurunClient("http://tuner").stream(service, signal)).rejects.toEqual(inputError(code));
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it("does not retry service catalog 503s or stream network failures", async () => {
  const fetch = mockTuner();
  const client = new MirakurunClient("http://tuner");
  await expect(client.getServices()).rejects.toEqual(inputError("TUNER_BUSY"));
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockRejectedValueOnce(new TypeError("network failure"));
  await expect(client.stream(service, signal)).rejects.toEqual(inputError("MIRAKURUN_UNREACHABLE"));
  expect(fetch).toHaveBeenCalledTimes(2);
});
