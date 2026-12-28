import { expect, it } from "vitest";
import { BinaryTable, BinaryTableError } from "../src/arib/binary-table.js";
import { decodeEucJp, decodeEucJpWithDrcs } from "../src/arib/text.js";

const table = (spec: string, ...data: number[]) => new BinaryTable(Uint8Array.from(data), spec);

it("reads big-endian integers including their signed and unsigned boundaries", () => {
  expect(table("0,U:4B,I:1B,I:2B,I:4B", 255, 255, 255, 255, 255, 128, 0, 128, 0, 0, 0).rows).toEqual([
    [0xffffffff, -1, -32768, -2147483648],
  ]);
  expect(table("0,U:32b", 128, 0, 0, 0).rows).toEqual([[0x80000000]]);
});

it("aligns fixed rows and omits padding", () => {
  const t = table("0,B:1b,I:3b,P:1b,U:2b", 0b11101011, 0);
  expect(t.rows).toEqual([
    [true, -2, 1],
    [false, 0, 0],
  ]);
  expect([t.nrow, t.ncolumn]).toEqual([2, 3]);
});

it("decodes EUC-JP up to NUL and allows Shift_JIS", () => {
  expect(table("0,S:4B,P:1B", 0xa4, 0xa2, 0, 65, 0).rows).toEqual([["あ"]]);
  expect(new BinaryTable(Uint8Array.of(0x82, 0xa0), "0,S:2B", bytes => new TextDecoder("shift_jis").decode(bytes)).rows).toEqual([["あ"]]);
});

it("honors row boundaries, extension bytes and both variable units", () => {
  expect(table("2,S:1V,S:2v", 0, 5, 1, 65, 0, 0, 99, 0, 4, 0, 0, 1, 66).rows).toEqual([
    ["A", ""],
    ["", "B"],
  ]);
});

it.each([
  "",
  "0",
  "5,U:1B",
  "0,S:1b",
  "0,B:2b",
  "0,U:33b",
  "0,I:3B",
  "0,P:1v",
  "0,U:1b,S:1B",
  "0,S:5V",
  "0,U:0B",
  "0,Z:1B",
  "0,Z:5V",
  "0,U:1b,Z:1V",
])("rejects invalid structure %s", (spec) => {
  expect(() => table(spec)).toThrow(BinaryTableError);
});

it("checks prefixes, row lengths, field widths and padding", () => {
  expect(() => table("2,U:1B", 0)).toThrow(/Row length/);
  expect(() => table("1,U:1B", 2, 1)).toThrow(/Declared row/);
  expect(() => table("1,U:2B", 1, 0, 2, 1, 2)).toThrow(/row 0, byte 1/);
  expect(() => table("1,S:1V", 2, 2, 65, 1, 0)).toThrow(/String needs/);
  expect(() => table("1,S:2v", 1, 0, 1, 0)).toThrow(/String length/);
  expect(() => table("0,B:1b,P:8b", 0, 0, 0)).toThrow(/row 1, byte 2, bit 1/);
});

it("replaces incomplete EUC-JP and Shift_JIS sequences without affecting the next field", () => {
  expect(table("0,S:1B,S:1B", 0xa4, 65).rows).toEqual([["\ufffd", "A"]]);
  expect(new BinaryTable(Uint8Array.of(0x82, 65), "0,S:1B,S:1B", bytes => new TextDecoder("shift_jis").decode(bytes)).rows)
    .toEqual([["\ufffd", "A"]]);
});

it("preserves binary zip fields and checks both prefix and payload within each row", () => {
  expect(table("1,Z:1V,U:1B", 4, 2, 0, 255, 42, 2, 0, 7).rows).toEqual([
    [Uint8Array.of(0, 255), 42], [new Uint8Array(), 7],
  ]);
  expect(table("0,Z:2v", 0, 1, 4).rows).toEqual([[Uint8Array.of(4)]]);
  expect(() => table("1,Z:1V", 0, 1, 0)).toThrow(/Zip length/);
  expect(() => table("1,Z:1V", 2, 2, 1, 1, 0)).toThrow(/Zip needs/);
  expect(() => table("0,Z:1V", 2, 1)).toThrow(/Zip needs/);
});

it("applies DRCS only at EUC-JP boundaries and only for the supplied component", () => {
  const road = new Map([[0xf7a1, "トン"], [0xf7a2, "ネル"]]);
  const bytes = Uint8Array.of(65, 0xf7, 0xa1, 0xf7, 0xa2, 0xa4, 0xa2);
  expect(decodeEucJpWithDrcs(Uint8Array.of(0xf7, 0xa1, 0xff), road)).toBe("トン\uFFFD");
  expect(decodeEucJpWithDrcs(bytes, road)).toBe("Aトンネルあ");
  expect(decodeEucJpWithDrcs(bytes)).toBe(decodeEucJp(bytes));
  expect(decodeEucJpWithDrcs(bytes, new Map([[0xf7a1, "X"]]))).toBe("AX" + decodeEucJp(bytes.subarray(3)));
  const other = Uint8Array.of(0x8e, 0xa1, 0x8f, 0xf7, 0xa1, 0xa1, 0xf7, 0xa1, 0xa1, 0xf7);
  expect(decodeEucJpWithDrcs(other, road)).toBe(decodeEucJp(other));
});

it("strict rows allow bit alignment but reject extension bytes", () => {
  const strict = { strictRowLength: true };
  expect(new BinaryTable(Uint8Array.of(1, 255), "1,U:3b", strict).rows).toEqual([[7]]);
  expect(new BinaryTable(Uint8Array.of(255, 0), "0,U:3b", strict).rows).toEqual([[7], [0]]);
  expect(() => new BinaryTable(Uint8Array.of(2, 255, 0), "1,U:3b", strict)).toThrow(BinaryTableError);
});

it("bounds short rows before decoding the first excess row", () => {
  const limit = 16_384;
  expect(new BinaryTable(new Uint8Array(limit), "0,U:1B").nrow).toBe(limit);
  let decoded = 0;
  expect(() => new BinaryTable(new Uint8Array(limit + 1), "0,S:1B", () => {
    decoded++;
    return "";
  })).toThrow(expect.objectContaining({ name: "BinaryTableError", rowIndex: limit, byteOffset: limit }));
  expect(decoded).toBe(limit);
});
