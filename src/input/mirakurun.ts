import { InputError, TimeoutError } from "../core/errors.js";
import type { ServiceSelector } from "../core/types.js";
import type { TsInput } from "./types.js";

export interface Channel {
  type: string;
  channel: string;
  name?: string;
}

export interface MirakurunService {
  id: number;
  serviceId: number;
  networkId: number;
  transportStreamId?: number;
  name: string;
  channel: Channel;
}

export type StreamTarget = { id: number } | { networkId: number; serviceId: number };

export function resolveService(services: readonly MirakurunService[], selector: ServiceSelector) {
  const matches = services.filter((service) => {
    if ("id" in selector) return service.id === selector.id;
    return service.serviceId === selector.serviceId &&
      (selector.networkId === undefined || service.networkId === selector.networkId);
  });
  if (!matches.length) throw new InputError("SERVICE_NOT_FOUND");
  if (matches.length > 1)
    throw new InputError("AMBIGUOUS_SERVICE", "Multiple services match", { ids: matches.map(s => s.id) });
  return matches[0]!;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChannel(value: unknown): value is Channel {
  return isObject(value) && typeof value.type === "string" && typeof value.channel === "string" &&
    (value.name === undefined || typeof value.name === "string");
}

function isService(value: unknown): value is MirakurunService {
  return isObject(value) && Number.isSafeInteger(value.id) && Number.isSafeInteger(value.serviceId) &&
    Number.isSafeInteger(value.networkId) && typeof value.name === "string" && isChannel(value.channel) &&
    (value.transportStreamId === undefined || Number.isSafeInteger(value.transportStreamId));
}

function inputFailure(cause: unknown, signal?: AbortSignal): never {
  signal?.throwIfAborted();
  if (cause instanceof InputError || cause instanceof TimeoutError) throw cause;
  if (cause instanceof Error && isObject(cause.cause) &&
      ["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT"]
        .includes(String(cause.cause.code))) throw new TimeoutError();
  throw new InputError("MIRAKURUN_UNREACHABLE", "Mirakurun request failed", undefined, { cause });
}

function waitForRetry(delay: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export class MirakurunClient {
  private readonly api: URL;

  constructor(
    baseUrl: string,
    private readonly timeoutMs = 5000,
    private readonly busyRetry: { initialDelayMs?: number; maxDelayMs?: number } = {},
  ) {
    const url = URL.parse(baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new InputError("INVALID_URL", "Expected an HTTP or HTTPS Mirakurun URL without credentials");
    url.search = url.hash = "";
    url.pathname = url.pathname.replace(/\/(api\/?)?$/, "") + "/api/";
    this.api = url;
  }

  private async request(path: string, signal: AbortSignal, priority?: number) {
    const response = await fetch(new URL(path, this.api), {
      signal,
      redirect: "manual",
      headers: priority === undefined ? {} : { "X-Mirakurun-Priority": String(priority) },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const code = response.status >= 300 && response.status < 400 ? "UNEXPECTED_REDIRECT" :
        response.status === 503 ? "TUNER_BUSY" :
        response.status === 404 ? "SERVICE_NOT_FOUND" : "MIRAKURUN_HTTP_ERROR";
      throw new InputError(code, `Mirakurun returned HTTP ${response.status}`, { status: response.status });
    }
    return response;
  }

  private async withTimeout<T>(signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new TimeoutError()), this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      return await run(combined);
    } catch (cause) {
      inputFailure(cause, combined);
    } finally {
      clearTimeout(timer);
    }
  }

  getServices(signal?: AbortSignal) {
    return this.withTimeout(signal, async combined => {
      const response = await this.request("services", combined);
      const value: unknown = await response.json().catch((cause: unknown) => {
        if (cause instanceof SyntaxError)
          throw new InputError("INVALID_API_RESPONSE", "Invalid Mirakurun JSON", undefined, { cause });
        throw cause;
      });
      if (!Array.isArray(value) || !value.every(isService))
        throw new InputError("INVALID_API_RESPONSE", "Unexpected Mirakurun services response");
      return value;
    });
  }

  async resolveService(selector: ServiceSelector, signal?: AbortSignal) {
    return resolveService(await this.getServices(signal), selector);
  }

  async stream(target: StreamTarget, signal: AbortSignal, priority?: number) {
    // Stop the timer at headers. The caller can still abort the response body.
    const deadline = performance.now() + this.timeoutMs;
    const response = await this.withTimeout(signal, async combined => {
      const open = async (id: number) => {
        const { initialDelayMs = 500, maxDelayMs = 2000 } = this.busyRetry;
        let delay = Math.min(initialDelayMs, maxDelayMs);
        while (true) {
          try {
            return await this.request(`services/${id}/stream?decode=1`, combined, priority);
          } catch (error) {
            if (!(error instanceof InputError) || error.code !== "TUNER_BUSY") throw error;
            if (deadline - performance.now() <= delay) throw error;
            await waitForRetry(delay, combined);
            delay = Math.min(delay * 2, maxDelayMs);
          }
        }
      };
      if ("id" in target) return open(target.id);
      const direct = target.networkId * 100000 + target.serviceId;
      try {
        return await open(direct);
      } catch (error) {
        if (!(error instanceof InputError) || error.code !== "SERVICE_NOT_FOUND") throw error;
        const service = await this.resolveService(target, combined);
        if (service.id === direct) throw error;
        return open(service.id);
      }
    });
    if (!response.body) throw new InputError("EMPTY_STREAM");
    return response.body.getReader();
  }
}

export class MirakurunInput implements TsInput {
  readonly sourceType = "mirakurun";
  private active?: { controller: AbortController; cancellation?: Promise<void> };

  constructor(
    private readonly client: MirakurunClient,
    private readonly target: StreamTarget,
    private readonly priority?: number,
  ) {}

  async *open(signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    if (this.active) throw new InputError("INPUT_ALREADY_OPEN");
    const controller = new AbortController();
    this.active = { controller };
    const session = this.active;
    const combined = AbortSignal.any([signal, controller.signal]);
    let reader: Awaited<ReturnType<MirakurunClient["stream"]>> | undefined;
    const cancel = () => {
      // Also runs while the generator is suspended at yield.
      session.cancellation ??= reader?.cancel().catch(() => {});
    };
    try {
      reader = await this.client.stream(this.target, combined, this.priority);
      combined.addEventListener("abort", cancel, { once: true });
      while (true) {
        combined.throwIfAborted();
        const chunk = await reader.read();
        combined.throwIfAborted();
        if (chunk.done) break;
        yield chunk.value;
      }
    } catch (cause) {
      signal.throwIfAborted();
      if (!controller.signal.aborted) inputFailure(cause);
    } finally {
      combined.removeEventListener("abort", cancel);
      cancel();
      if (this.active === session) this.active = undefined;
      await session.cancellation;
      reader?.releaseLock();
    }
  }

  async close(): Promise<void> {
    const session = this.active;
    this.active = undefined;
    session?.controller.abort();
    await session?.cancellation;
  }
}
