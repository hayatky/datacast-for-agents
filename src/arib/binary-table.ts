// SPDX-License-Identifier: MIT
// Adapted from otya128/web-bml client/binary_table.ts, Copyright (c) 2022 otya.
// See THIRD_PARTY_NOTICES.md for the source revision and license.
import { decodeEucJp } from "./text.js";

const MAX_TABLE_ROWS = 16_384;

export class BinaryTableError extends Error {
  readonly byteOffset: number;
  readonly bitOffset: number;

  constructor(
    message: string,
    readonly rowIndex: number,
    position: number,
  ) {
    const byte = Math.floor(position / 8);
    super(`${message} (row ${rowIndex}, byte ${byte}, bit ${position % 8})`);
    this.name = "BinaryTableError";
    this.byteOffset = byte;
    this.bitOffset = position % 8;
  }
}

export type BinaryTableValue = boolean | number | string | Uint8Array;

function parseStructure(structure: string) {
  const [prefix, ...specs] = structure.split(",");
  if (!/^[0-4]$/.test(prefix ?? "") || !specs.length)
    throw new BinaryTableError("Expected a 0–4 byte row prefix and fields", 0, 0);

  let alignment = 0;
  const fields = specs.map((spec) => {
    const match = /^([BUISPZ]):([1-9]\d*)([BbVv])$/.exec(spec);
    if (!match) throw new BinaryTableError(`Invalid or unsupported field "${spec}"`, 0, 0);
    const type = match[1]!;
    const length = Number(match[2]);
    const unit = match[3] === "v" ? "V" : match[3]!;
    const bits = unit === "b" ? length : length * 8;
    if (
      !Number.isSafeInteger(bits) ||
      (unit === "V" && (!["S", "Z"].includes(type) || length > 4)) ||
      (type === "Z" && (unit !== "V" || alignment !== 0)) ||
      (type === "S" && (unit === "b" || alignment !== 0)) ||
      (type === "B" && bits !== 1) ||
      ((type === "I" || type === "U") && bits > 32) ||
      (type === "I" && unit === "B" && ![1, 2, 4].includes(length))
    )
      throw new BinaryTableError(`Invalid width, unit or alignment for ${spec}`, 0, 0);
    alignment = (alignment + (bits % 8)) % 8;
    return { type, length, unit, bits };
  });
  return { rowLengthBytes: Number(prefix), fields };
}

export interface BinaryTableOptions {
  decode?: typeof decodeEucJp;
  /** Reject extension bytes in length-prefixed rows. */
  strictRowLength?: boolean;
}

export class BinaryTable {
  readonly rows: BinaryTableValue[][] = [];
  readonly fields: ReturnType<typeof parseStructure>["fields"];

  /** String fields default to EUC-JP with U+FFFD replacement. Supply a custom decoder for strict input. */
  constructor(data: Uint8Array, structure: string, options: BinaryTableOptions | typeof decodeEucJp = {}) {
    const { decode = decodeEucJp, strictRowLength = false } =
      typeof options === "function" ? { decode: options } : options;
    const { rowLengthBytes, fields } = parseStructure(structure);
    this.fields = fields.filter((f) => f.type !== "P");
    let pos = 0;
    const end = data.length * 8;
    let limit = end;
    const check = (bits: number, label: string) => {
      if (bits > limit - pos)
        throw new BinaryTableError(
          `${label} needs ${bits} bits, only ${limit - pos} remain`,
          this.rows.length,
          pos,
        );
    };
    const read = (bits: number, label: string) => {
      check(bits, label);
      let value = 0;
      for (let i = 0; i < bits; i++, pos++)
        value = (value << 1) | ((data[Math.floor(pos / 8)]! >> (7 - (pos % 8))) & 1);
      return value >>> 0;
    };
    while (pos < end) {
      if (this.rows.length >= MAX_TABLE_ROWS)
        throw new BinaryTableError("Too many rows", this.rows.length, pos);
      limit = end;
      if (rowLengthBytes) {
        const size = read(rowLengthBytes * 8, "Row length") * 8;
        check(size, "Declared row");
        limit = pos + size;
      }
      const row: BinaryTableValue[] = [];
      for (const { type, bits, unit } of fields) {
        if (type === "P") {
          check(bits, "Padding");
          pos += bits;
        } else if (type === "Z") {
          const size = read(bits, "Zip length") * 8;
          check(size, "Zip");
          row.push(new Uint8Array(data.subarray(pos / 8, (pos + size) / 8)));
          pos += size;
        } else if (type === "S") {
          const size = unit === "V" ? read(bits, "String length") * 8 : bits;
          check(size, "String");
          const bytes = data.subarray(pos / 8, (pos + size) / 8);
          const nul = bytes.indexOf(0);
          try {
            row.push(decode(nul < 0 ? bytes : bytes.subarray(0, nul)));
          } catch {
            throw new BinaryTableError("Invalid string encoding", this.rows.length, pos);
          }
          pos += size;
        } else {
          const value = read(bits, type);
          const shift = 32 - bits;
          row.push(type === "B" ? Boolean(value) : type === "I" ? (value << shift) >> shift : value);
        }
      }
      pos = Math.ceil(pos / 8) * 8;
      if (rowLengthBytes && pos < limit) {
        if (strictRowLength)
          throw new BinaryTableError("Unexpected trailing bytes in row", this.rows.length, pos);
        pos = limit;
      }
      this.rows.push(row);
    }
  }

  get nrow() {
    return this.rows.length;
  }
  get ncolumn() {
    return this.fields.length;
  }
}
