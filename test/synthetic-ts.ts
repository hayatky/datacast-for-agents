import { withCrc } from "@danything/arib/psi";

const word = (n: number) => [(n >>> 8) & 255, n & 255];
const long = (n: number) => [...word(n >>> 16), ...word(n)];
const header = (table: number) => [table, 0, 0, 0, 1, 0xc1, 0, 0];

function packet(pid: number, data: Uint8Array, cc = 0, start = true) {
  const ts = Buffer.alloc(188, 255);
  ts.set([0x47, (start ? 64 : 0) | (pid >> 8), pid & 255, 0x10 | cc, 0]);
  ts.set(data, start ? 5 : 4);
  return ts;
}

const pat = packet(0, withCrc([...header(0), 0, 1, 0xe1, 0]));
const pmt = packet(
  256,
  withCrc([...header(2), 0xe1, 1, 0xf0, 0, 0x0d, 0xe1, 1, 0xf0, 7, 0x52, 1, 0x40, 0xfd, 2, 0, 12]),
);
const sdt = packet(
  17,
  withCrc([...header(0x42), 0, 1, 255, 0, 1, 255, 0x80, 8, 0x48, 6, 1, 0, 3, 0x0e, 77, 88]),
);
const tot = packet(20, withCrc([0x73, 0, 0, ...word(40587), 0x09, 0, 0, 0xf0, 0]));

function message(table: number, id: number, body: number[]) {
  return withCrc([
    ...header(table),
    17,
    3,
    16,
    table === 59 ? 2 : 3,
    ...long(id),
    255,
    0,
    ...word(body.length),
    ...body,
  ]);
}

function dii(size = 5, block = 3, original?: number, type = "text/plain", version = 3, cc = 0, pid = 257, moduleId = 2, downloadId = 7) {
  const descriptors = [1, type.length, ...Buffer.from(type)];
  if (original !== undefined) descriptors.push(0xc2, 5, 0, ...long(original));
  return packet(
    pid,
    message(59, 1, [
      ...long(downloadId),
      ...word(block),
      ...Array(12).fill(0),
      0,
      1,
      ...word(moduleId),
      ...long(size),
      version,
      descriptors.length,
      ...descriptors,
      0,
      0,
    ]),
    cc,
  );
}

function ddb(n: number, data: number[], id = 7, version = 3, module = 2) {
  return message(60, id, [...word(module), version, 255, ...word(n), ...data]);
}
const first = packet(257, ddb(0, [1, 2, 3]), 1);
const last = packet(257, ddb(1, [4, 5]), 2);
const capture = Buffer.concat([pat, sdt, tot, pmt, dii(), first, last]);

export { word, header, packet, pat, pmt, dii, ddb, first, last, capture };
