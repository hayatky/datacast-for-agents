import { CarouselCollector, type CarouselState } from "../arib/carousel.js";
import type { TsInput } from "../input/types.js";
import { DataFormatError, TimeoutError, UsageError } from "./errors.js";
import { selectTopics } from "./registry.js";
import type {
  BroadcasterDefinition, DatacastResponse, MultiTopicResponse, ExtractionOptions, ModuleKey, ModuleReference,
} from "./types.js";

export type ExtractionRequest = {
  input: TsInput;
  station: BroadcasterDefinition;
  options?: ExtractionOptions;
  topicOptions?: ReadonlyMap<string, ExtractionOptions>;
  serviceId?: number;
  timeoutMs: number;
  onCloseError?: (error: unknown) => void;
  signal?: AbortSignal;
} & ({ topic: string; topics?: never } | { topics: ReturnType<typeof selectTopics>; topic?: never });

function unique<T extends ModuleKey>(keys: readonly T[]) {
  return [...new Map(keys.map(key => [`${key.componentTag}/${key.moduleId}`, key])).values()];
}

function references(state: CarouselState, required: readonly ModuleKey[]) {
  const missing: ModuleKey[] = [];
  const used: ModuleReference[] = [];
  for (const { componentTag, moduleId } of required) {
    const module = state.modules.find(m => m.moduleId === moduleId &&
      state.components.some(c => c.pid === m.pid && c.componentTag === componentTag));
    if (module) used.push({ componentTag, moduleId, version: module.moduleVersion });
    else missing.push({ componentTag, moduleId });
  }
  return { missing, used };
}

export async function runExtraction({
  input, station, topic, topics, options = {}, topicOptions, timeoutMs, onCloseError, signal,
  serviceId = station.station.serviceId,
}: ExtractionRequest): Promise<DatacastResponse<unknown> | MultiTopicResponse> {
  const start = performance.now();
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const collect = async () => {
    let failed = false;
    try {
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0x7fffffff)
        throw new UsageError("INVALID_TIMEOUT", "Expected a positive 32-bit timeout in milliseconds");
      const selected = topics ?? selectTopics(station, [topic]);
      const requests = selected.map(({ name, extractor }) => {
        const effective = topicOptions?.get(name) ?? options;
        return { name, extractor, options: effective, keys: extractor.requiredModules(effective) };
      });
      const required = unique(requests.flatMap(r => r.keys));
      const requiredModules = unique([...required, ...requests.flatMap(r => r.extractor.optionalModules ?? [])]);
      const isComplete = (state: CarouselState) => requests.every(r => r.extractor.isComplete(state, r.options, r.keys));
      const collector = new CarouselCollector({ serviceId, requiredModules, isComplete });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const { missing } = references(collector.state, required);
          const error = new TimeoutError("TIMEOUT", `Timed out after ${timeoutMs} ms`, { missing });
          reject(error);
          controller.abort(error);
        }, timeoutMs);
      });
      const inputSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const state = await Promise.race([collector.collect(input.open(inputSignal)), deadline]);
      if (!isComplete(state))
        throw new DataFormatError("REQUIRED_MODULES_MISSING",
          "Input ended before all required modules were received", { missing: references(state, required).missing });
      return { requests, state };
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      clearTimeout(timer);
      controller.abort();
      try {
        await input.close();
      } catch (error) {
        if (!failed) throw error;
        onCloseError?.(error);
      }
    }
  };

  const { requests, state } = await collect();
  const fetchedAt = new Date().toISOString();
  const used: ModuleReference[] = [];
  const results = Object.fromEntries(requests.map(({ name, extractor, keys, options }) => {
    const { data, publishedAt, modulesUsed } = extractor.decode(state, options);
    used.push(...(modulesUsed ?? references(state, keys).used));
    return [name, { data, publishedAt }];
  }));
  const common = {
    schemaVersion: "1" as const,
    station: { ...station.station, serviceId },
    fetchedAt,
    broadcastTime: state.tot?.jst ?? null,
    meta: { source: input.sourceType, elapsedMs: Math.round(performance.now() - start), modulesUsed: unique(used) },
  };
  const names = requests.map(r => r.name);
  return names.length === 1 ? { ...common, topic: names[0]!, ...results[names[0]!]! } :
    { ...common, topics: names, results };
}
