import type { CarouselState } from "../arib/carousel.js";

export type InputSourceType = "ts-file" | "mirakurun" | (string & {});

export interface Station {
  id: string;
  name: string;
  serviceId: number;
  networkId: number;
  transportStreamId?: number;
}

export interface ModuleReference {
  componentTag: number;
  moduleId: number;
  version: number;
}

export interface DatacastResponse<T> {
  schemaVersion: "1";
  station: Station;
  topic: string;
  /** ISO 8601 timestamp with time zone. */
  fetchedAt: string;
  broadcastTime: string | null;
  publishedAt: string | null;
  data: T;
  meta: {
    source: InputSourceType;
    elapsedMs: number;
    modulesUsed?: ModuleReference[];
  };
}

export interface MultiTopicResponse extends Omit<DatacastResponse<unknown>, "topic" | "data" | "publishedAt"> {
  topics: string[];
  results: Record<string, Pick<DatacastResponse<unknown>, "data" | "publishedAt">>;
}

export type ServiceSelector =
  | { id: number }
  | { serviceId: number; networkId?: number };

export type ExtractionOptions = Readonly<Record<string, unknown>>;
export type ModuleKey = Pick<ModuleReference, "componentTag" | "moduleId">;

export interface TopicExtractor<T = unknown> {
  description: string;
  options: readonly string[];
  defaultTimeoutMs: number;
  optionalModules?: readonly ModuleKey[];
  requiredModules(options: ExtractionOptions): readonly ModuleKey[];
  isComplete(state: CarouselState, options: ExtractionOptions, required?: readonly ModuleKey[]): boolean;
  decode(state: CarouselState, options: ExtractionOptions): {
    data: T;
    publishedAt: string | null;
    modulesUsed?: ModuleReference[];
  };
}

export interface BroadcasterDefinition {
  station: Station;
  acceptedServiceIds: readonly number[];
  remoteControlKeyId: number;
  topics: Readonly<Record<string, TopicExtractor>>;
}
