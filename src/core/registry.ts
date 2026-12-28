import { UsageError } from "./errors.js";
import type { BroadcasterDefinition } from "./types.js";

export function getTopic(station: BroadcasterDefinition, topic: string) {
  if (!Object.hasOwn(station.topics, topic)) {
    const topics = Object.keys(station.topics);
    throw new UsageError("UNKNOWN_TOPIC",
      `Unknown topic for ${station.station.id}: ${topic}. Choose from ${topics.join(", ")}`, { topics });
  }
  return station.topics[topic]!;
}

export function selectTopics(station: BroadcasterDefinition, names: string[]) {
  if (!names.length || names.some(name => !name) || new Set(names).size !== names.length)
    throw new UsageError("INVALID_TOPICS", "Expected distinct, nonempty topic names");
  return names.map(name => ({ name, extractor: getTopic(station, name) }));
}
