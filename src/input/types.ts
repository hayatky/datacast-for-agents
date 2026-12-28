import type { InputSourceType } from "../core/types.js";

export interface TsInput {
  readonly sourceType: InputSourceType;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
  close(): Promise<void>;
}
