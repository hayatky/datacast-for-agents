import { expect, it } from "vitest";
import { decodeZipField, matchesZipField, normalizePostalCode, isHyphenatedPostalCode } from "../src/arib/zip-code.js";

function field(records: number[], excluded: number[] = []) {
  return Uint8Array.of(1 + records.length + excluded.length, excluded.length, ...excluded, ...records);
}

it("preserves leading zeros and distinguishes warning codes from hyphenated codes", () => {
  expect(normalizePostalCode(" 060-0001 ")).toBe("0600001");
  expect(normalizePostalCode("0010000")).toBe("0010000");
  expect(isHyphenatedPostalCode(" 100-0001 ")).toBe(true);
  expect(isHyphenatedPostalCode("1310100")).toBe(false);
  for (const value of ["", "123", "12-34567", "12345678", "１２３４５６７", "123 4567"])
    expect(() => normalizePostalCode(value)).toThrow(expect.objectContaining({ code: "INVALID_POSTAL_CODE" }));
});

it.each([
  [[0, 1, 0, 0], [[0, 199999]]],
  [[6, 7, 0x80 | 98, 99], [[600000, 799999], [9800000, 9999999]]],
  [[0x80, 0x81, 0xf3, 0x9f], [[10000, 19999], [30000, 39999], [90000, 99999]]],
  [[0x86, 0x9f, 0x12, 0x49], [[610000, 629999], [640000, 699999]]],
  [[0x86, 0x9f, 0x12, 0xff], [[610000, 629999]]],
  [[0x86, 0xa1, 0x23, 0x45], [[612300, 612399], [614500, 614599]]],
  [[0x86, 0xa1, 0x23, 0xff], [[612300, 612399]]],
  [[0x86, 0xb1, 0x23, 0xff, 0x87, 0xc4, 0x56, 0xff], [[612300, 745699]]],
  [[0x86, 0xd1, 0x23, 0x45, 0x86, 0xe1, 0x23, 0x49], [[612345, 612349]]],
  [[0x86, 0xf0, 0, 1], [[600001, 600001]]],
] as [number[], number[][]][])("decodes %j", (records, ranges) => {
  expect(decodeZipField(field(records)).inclusions).toEqual(ranges);
});

it("excludes exact codes even within an included range", () => {
  const bytes = field([0, 6, 0, 0], [0x86, 0xf0, 0, 1]);
  expect(matchesZipField(bytes, "0600001")).toBe(false);
  expect(matchesZipField(bytes, "0600002")).toBe(true);
  expect(matchesZipField(bytes, "0010000")).toBe(true);
  expect(matchesZipField(bytes, "0700000")).toBe(false);
  expect(matchesZipField(field([]), "0000000")).toBe(false);
});

it("rejects malformed lengths, decimal digits, flags, and range pairs", () => {
  const start = [0x86, 0xb1, 0, 255], end = [0x86, 0xc0, 0, 255];
  const from = [0x86, 0xd1, 0, 0], to = [0x86, 0xe0, 0, 0];
  const records = [
    [100, 100, 0, 0], [6, 5, 0, 0], [1, 100, 0, 0], [1, 2, 0x84, 3], [1, 2, 0x84, 100],
    [0xe4, 0xf0, 0, 0], [0x86, 0x8a, 0, 0], [0x86, 0x90, 0, 0], [0x86, 0x9f, 0x32, 255],
    [0x86, 0x9f, 0x12, 0x43], [0x86, 0xaf, 0, 255], [0x86, 0xa0, 0xfa, 255], [0x86, 0xa0, 0, 0x1f],
    [0x86, 0xb0, 0, 0, ...end], [0x86, 0xf0, 0, 255], [0x86, 0xf0, 0, 0x1a],
    start, end, from, to, [...start, ...end], [...from, ...to], [...start, ...to], [...from, ...end],
    [...start, 0, 1, 0, 0, ...end], [...from, 0x86, 0xf0, 0, 0, ...to],
    ...Array.from({ length: 8 }, (_, flag) => [0x86, flag << 4, 0, 0]),
  ];
  for (const bytes of [Uint8Array.of(), Uint8Array.of(0), Uint8Array.of(5, 0), Uint8Array.of(1, 4),
    field([1]), field([1, 2, 3], [0]), field(end, start), ...records.map(r => field(r))])
    expect(() => decodeZipField(bytes)).toThrow(expect.objectContaining({ code: "INVALID_BTB" }));
});
