import { createReadStream, type ReadStream } from "node:fs";
import { InputError } from "../core/errors.js";
import type { TsInput } from "./types.js";

export class TsFileInput implements TsInput {
  readonly sourceType = "ts-file";
  private active?: ReadStream;

  constructor(readonly path: string) {}

  async *open(signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted();
    if (this.active) throw new InputError("INPUT_ALREADY_OPEN");
    let stream: ReadStream | undefined;
    try {
      // Opening directly checks existence and permissions without an access/open race.
      stream = createReadStream(this.path, { signal });
      this.active = stream;
      for await (const chunk of stream) {
        signal.throwIfAborted();
        if (this.active !== stream) return;
        yield chunk;
      }
      signal.throwIfAborted();
    } catch (cause) {
      signal.throwIfAborted();
      // Explicit close can interrupt a pending read.
      if (stream && this.active !== stream) return;
      throw new InputError("FILE_READ_ERROR", `Cannot read TS file: ${this.path}`,
        { path: this.path, systemCode: (cause as NodeJS.ErrnoException)?.code }, { cause });
    } finally {
      if (stream && this.active === stream) await this.close();
    }
  }

  async close(): Promise<void> {
    const stream = this.active;
    this.active = undefined;
    if (!stream || stream.closed) return;
    await new Promise<void>((resolve) => {
      stream.once("close", resolve);
      stream.destroy();
    });
  }
}
