// SPDX-License-Identifier: MIT
// Adapted from otya128/web-bml client/zip_code.ts, Copyright (c) 2022 otya.
// See THIRD_PARTY_NOTICES.md for the source revision and license.
import { DataFormatError, UsageError } from "../core/errors.js";

export function isHyphenatedPostalCode(raw: string): boolean {
  return /^\d{3}-\d{4}$/.test(raw.trim());
}

export function normalizePostalCode(raw: string): string {
  if (typeof raw !== "string" || !/^\d{3}-?\d{4}$/.test(raw.trim()))
    throw new UsageError("INVALID_POSTAL_CODE", "Expected a postal code like 100-0001 or 1000001");
  return raw.trim().replace("-", "");
}

type Range = [start: number, end: number];

function invalid(): never {
  throw new DataFormatError("INVALID_BTB", "Invalid postal code field");
}

function ranges(bytes: Uint8Array): Range[] {
  const result: Range[] = [];
  function add(start: number, end: number, scale: number) {
    if (start > end) invalid();
    result.push([start * scale, (end + 1) * scale - 1]);
  }
  let pending: { flag: number; start: number } | undefined;
  for (let i = 0; i < bytes.length; i += 4) {
    const first = bytes[i]!, second = bytes[i + 1]!, third = bytes[i + 2]!, last = bytes[i + 3]!;
    const p = first & 0x7f;
    if (p > 99) invalid();
    if (!(first & 0x80)) {
      if (pending || (second & 0x7f) > 99) invalid();
      add(p, second & 0x7f, 100000);
      if (third & 0x80) {
        if ((last & 0x7f) > 99) invalid();
        add(third & 0x7f, last & 0x7f, 100000);
      }
      continue;
    }

    const flag = second >> 4;
    const a = second & 15, b = third >> 4, c = third & 15, d = last >> 4, e = last & 15;
    if (pending && flag !== pending.flag) invalid();
    if (flag === 8) {
      for (const digit of [a, b, c, d, e]) {
        if (digit === 15) continue;
        if (digit > 9) invalid();
        add(p * 10 + digit, p * 10 + digit, 10000);
      }
      continue;
    }
    if (b > 9 || c > 9 || (last !== 0xff && (d > 9 || e > 9))) invalid();
    if (flag === 9) {
      if (a !== 15) invalid();
      add(p * 10 + b, p * 10 + c, 10000);
      if (last !== 0xff) add(p * 10 + d, p * 10 + e, 10000);
      continue;
    }
    if (flag < 10 || a > 9) invalid();
    const prefix = (p * 10 + a) * 100 + b * 10 + c;
    if (flag === 10) {
      add(prefix, prefix, 100);
      if (last !== 0xff) {
        const other = (p * 10 + a) * 100 + d * 10 + e;
        add(other, other, 100);
      }
      continue;
    }
    // B/C encode five digits and D/E encode seven. Pairs cannot span lists.
    const five = flag === 0xb || flag === 0xc;
    if (five !== (last === 0xff)) invalid();
    const value = five ? prefix : prefix * 100 + d * 10 + e;
    if (flag === 0xf) add(value, value, 1);
    else if (flag === 0xb || flag === 0xd) pending = { flag: flag + 1, start: value };
    else {
      if (!pending) invalid();
      add(pending.start, value, five ? 100 : 1);
      pending = undefined;
    }
  }
  if (pending) invalid();
  return result;
}

export function decodeZipField(bytes: Uint8Array) {
  const length = bytes[0]!, excluded = bytes[1]!;
  if (length !== bytes.length - 1 || length < 1 || excluded > length - 1 ||
      excluded % 4 || (length - 1 - excluded) % 4) invalid();
  return { exclusions: ranges(bytes.subarray(2, 2 + excluded)), inclusions: ranges(bytes.subarray(2 + excluded)) };
}

export function matchesZipField(bytes: Uint8Array, postalCode: string): boolean {
  const code = Number(normalizePostalCode(postalCode));
  const { inclusions, exclusions } = decodeZipField(bytes);
  const contains = ([start, end]: Range) => start <= code && code <= end;
  return inclusions.some(contains) && !exclusions.some(contains);
}
