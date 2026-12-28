import { expect, it, vi } from "vitest";
import { DataFormatError, TimeoutError } from "../src/core/errors.js";
import { getStation } from "../src/stations/index.js";
import { selectTopics } from "../src/core/registry.js";
import { runExtraction } from "../src/core/runner.js";
import type { BroadcasterDefinition, TopicExtractor } from "../src/core/types.js";
import type { TsInput } from "../src/input/types.js";
import { capture, ddb, dii, packet } from "./synthetic-ts.js";

const station: BroadcasterDefinition = {
  station: { id: "sample", name: "Sample", networkId: 1, serviceId: 1 },
  acceptedServiceIds: [1], remoteControlKeyId: 1,
  topics: {
    test: {
      description: "test", options: [], defaultTimeoutMs: 1000,
      requiredModules: options => [{ componentTag: 64, moduleId: Number(options.id) }],
      isComplete: (state, options) => state.modules.some(m => m.moduleId === options.id),
      decode: (state, options) => ({
        data: { count: state.modules.length, id: options.id },
        publishedAt: "1970-01-01T00:00:00Z",
      }),
    },
  },
};

it("reports valid alternatives on lookup failure", () => {
  expect(() => getStation("constructor")).toThrow(/tokyo-mx/);
  expect(() => selectTopics(station, ["constructor"])).toThrow(/test/);
});

const request = { station, topic: "test", serviceId: 1, options: { id: 2 }, timeoutMs: 1000 };
function source(open: TsInput["open"]) {
  return { open, sourceType: "ts-file", close: vi.fn(async () => {}) };
}

it("stops at the first complete module, closes before decoding and includes TOT and version", async () => {
  const input = source(async function* () {
    yield capture;
    throw new Error("Read past completion");
  });
  const extractor = station.topics.test!;
  const decode = vi.fn(extractor.decode);
  const result = await runExtraction({
    ...request, input, station: { ...station, topics: { test: { ...extractor, decode } } },
  });
  expect(input.close).toHaveBeenCalledExactlyOnceWith();
  expect(input.close).toHaveBeenCalledBefore(decode);
  expect(result).toMatchObject({
    schemaVersion: "1", station: { id: "sample", serviceId: 1 }, topic: "test",
    broadcastTime: "1970-01-01T09:00:00.000+09:00", publishedAt: "1970-01-01T00:00:00Z",
    data: { count: 1, id: 2 },
    meta: { source: "ts-file", modulesUsed: [{ componentTag: 64, moduleId: 2, version: 3 }] },
  });
  expect(Number.isFinite(Date.parse(result.fetchedAt))).toBe(true);
  expect(result.meta.elapsedMs).toBeGreaterThanOrEqual(0);
});

it("times out even when a pending read ignores abort", async () => {
  let signal: AbortSignal | undefined;
  const input = source(async function* (s) {
    signal = s;
    await new Promise<void>(() => {});
  });
  await expect(runExtraction({ ...request, input, timeoutMs: 10 })).rejects.toThrow(TimeoutError);
  expect(signal?.aborted).toBe(true);
  expect(input.close).toHaveBeenCalledExactlyOnceWith();
});

it("reports only missing modules at EOF and closes the input", async () => {
  const input = source(async function* () { yield capture; });
  const failure = runExtraction({ ...request, input, options: { id: 3 } });
  await expect(failure).rejects.toThrow(DataFormatError);
  await expect(failure).rejects.toMatchObject({
    code: "REQUIRED_MODULES_MISSING", details: { missing: [{ componentTag: 64, moduleId: 3 }] },
  });
  expect(input.close).toHaveBeenCalledExactlyOnceWith();
});

it("closes the input on read failure", async () => {
  const input = source(async function* () { throw new Error("bad input"); });
  await expect(runExtraction({ ...request, input })).rejects.toThrow("bad input");
  expect(input.close).toHaveBeenCalledExactlyOnceWith();
});

it.each(["timeout", "EOF"])("preserves the %s error when closing also fails", async mode => {
  const input = source(async function* () {
    if (mode === "timeout") await new Promise<void>(() => {});
    yield capture;
  });
  input.close.mockRejectedValueOnce(new Error("close failed"));
  const onCloseError = vi.fn();
  const failure = runExtraction({ ...request, input, onCloseError, timeoutMs: 20, options: { id: 3 } });
  await expect(failure).rejects.toThrow(mode === "timeout" ? TimeoutError : DataFormatError);
  await expect(failure).rejects.toMatchObject({ code: mode === "timeout" ? "TIMEOUT" : "REQUIRED_MODULES_MISSING" });
  expect(onCloseError).toHaveBeenCalledWith(new Error("close failed"));
});

it("propagates a close error after successful collection", async () => {
  const input = source(async function* () { yield capture; });
  const error = new Error("close failed");
  input.close.mockRejectedValueOnce(error);
  await expect(runExtraction({ ...request, input })).rejects.toBe(error);
});

it("waits for both modules, then closes the single input before decoding either result", async () => {
  const input = source(async function* () {
    yield capture;
    yield dii(1, 1, undefined, undefined, 3, 3, 257, 3);
    yield packet(257, ddb(0, [9], 7, 3, 3), 4);
    throw new Error("Read past completion");
  });
  const decode = vi.fn(() => ({ data: "second", publishedAt: null }));
  const second: TopicExtractor = {
    ...station.topics.test!, decode,
    requiredModules: () => [{ componentTag: 64, moduleId: 3 }],
    isComplete: state => state.modules.some(m => m.moduleId === 3),
  };
  const both = { ...station, topics: { ...station.topics, second } };
  const result = await runExtraction({
    station: both, input, topics: selectTopics(both, ["test", "second"]), options: { id: 2 }, timeoutMs: 1000,
  });
  expect(input.close).toHaveBeenCalledTimes(1);
  expect(input.close).toHaveBeenCalledBefore(decode);
  expect(result).toMatchObject({
    topics: ["test", "second"],
    results: {
      test: { data: { count: 2, id: 2 }, publishedAt: "1970-01-01T00:00:00Z" },
      second: { data: "second", publishedAt: null },
    },
    meta: { modulesUsed: [{ moduleId: 2 }, { moduleId: 3 }] },
  });
});
