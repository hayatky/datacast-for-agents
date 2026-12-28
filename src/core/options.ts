import { UsageError } from "./errors.js";

export function limit(value: unknown, fallback: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new UsageError("INVALID_LIMIT", "Expected a positive integer limit");
  return value;
}
