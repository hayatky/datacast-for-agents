import type { CarouselState } from "../src/arib/carousel.js";

type Part = number | string | Uint8Array;
function bytes(...parts: Part[]) {
  return Buffer.concat(parts.map(p => typeof p === "number" ? Buffer.from([p]) :
    typeof p === "string" ? Buffer.from(p, "ascii") : p));
}
const u16 = (n: number) => bytes(n >> 8, n);
const u24 = (n: number) => bytes(n >> 16, u16(n));
function short(...parts: Part[]) {
  const b = bytes(...parts);
  return bytes(b.length, b);
}
function long(...parts: Part[]) {
  const b = bytes(...parts);
  return bytes(u16(b.length), b);
}
const line = (s: string) => short(short(s));
const repeat = (count: number, n = 0) => Buffer.alloc(count, n);
type Module = [number, number, Record<string, Uint8Array>];
function state(...modules: Module[]): CarouselState {
  return {
    services: [], tot: null, rejectedBlocks: 0, rejectedModules: 0, discontinuities: 0,
    components: modules.map(([tag]) => ({ serviceId: 1024, pid: 256 + tag, componentTag: tag, dataComponentId: 12 })),
    modules: modules.map(([tag, moduleId, tables]) => ({
      pid: 256 + tag, moduleId, moduleVersion: 1, moduleSize: 0, name: null, contentType: null,
      downloadId: 0, compression: null, data: bytes(),
      files: Object.entries(tables).map(([name, data]) => ({ contentLocation: name + ".btb", data, contentType: "" })),
    })),
  };
}
const locationModule: Module = [96, 513, {
  "city-yubin": bytes(short(u24(13101), short("Test"), short("Town"), short(), short(), u24(44132), 44,
    u24(130010), u24(1310100), u24(1), u24(1234567), short(short(0, 0x8a, 0xf0, 0, 1))),
    short(u24(1101), short("North"), short("Sapporo"), short("North"), short("North"), u24(44132), 44,
      u24(130010), u24(110100), u24(1), u24(1234567), short(short(0, 0x86, 0xf0, 0, 1)))),
  "saibun-code2": short(44, u16(123), short("Test"), u24(130010), short("130010"), short("Area")),
}];
function weatherInput(snowDepth = 9999, day = 31, nextDay = 1, weekdays = [0, 1, 7, 3, 4, 5]) {
  const fixed = (size: number, ...fields: Part[]) =>
    bytes(u24(day), 17, 40, day, 18, repeat(size - 4), u24(44132), ...fields);
  return state(locationModule, [96, 514, {
    pinpoint1h: fixed(30, repeat(15, 10), 127, repeat(14, -1)),
    "pinpoint1h-kousui": fixed(15, 255, repeat(14)),
    "pinpoint1h-wind": fixed(30, repeat(15), repeat(15, 255)),
    pinpoint3h: fixed(24, repeat(8, 20), repeat(8, 2), repeat(8, 3)),
    "pinpoint3h-wind": fixed(16, repeat(16, 4)),
    week6d: bytes(u24(day), 17, 35, repeat(16), u24(0), nextDay, 2, 3, 4, 5, 6, ...weekdays, 1, 0, 2, 0, 0, 0,
      u24(44132), 112, 223, 255, 10, 20, 30, repeat(12, 127)),
    "zenkoku-windwave": bytes(u24(130010), day, 17, 16, 2, 3, 4, 15, 20, repeat(6, 255)),
  }], [96, 515, { amedas10min3: short(u24(44132), short("31/1/17:30"), short("9998"), short("9999"),
    short("0.0"), short("-1.5"), 1, 2, 254, short("-2"), short("0"), 255, 255, 0, u16(snowDepth)) }]);
}

function disasterInput(code: number, withEvacuation: boolean, area = 0) {
  // EUC-JP for the three tsunami status keys.
  const flag = (hex: string) => short(short(Buffer.from(hex, "hex")), short("0"));
  const warning = short(2, 44, u16(1), u24(1310100), code, short("fixture"));
  const dummy = short(2, short("000000000000"), 0, short());
  const optional: Module[] = withEvacuation ? [2098, 2103, 2104, 2105].map(id => [112, id, {
    dhinan: long(u16(id === 2098 ? area : 0), 3, 0, long("district"), short("1"), short("2"), repeat(13), 0),
    dss: short(u16(0), 0, short(), short(), short(), short(), repeat(13), 0),
  }]) : [];
  return state(locationModule, [96, 514, {
    "city-keiho26": bytes(u24(1310100), code << 2, repeat(11)),
    "warn-east26": warning, "warn-central26": warning, "warn-west26": warning,
  }], [96, 1537, {
    "eq-condition": bytes(flag("c4c5c7c87cb7d9caf3c3edb0d5caf3"), flag("c4c5c7c87cb4d1c2acb7ebb2ccc6fec5c5"), flag("c4c5c7c87cb2adb9e7c4c5c7c8b4d1c2acb7ebb2ccc6fec5c5")),
    "eq-ippo": line(""),
  }], [96, 1538, {
    "eq-history": line("test"),
    "eq-shindo": bytes(short(1, short("250203123400"), 55, short("event")),
      short(1, short("55"), 1, short("region")), dummy),
    "eq-shindo-max": dummy,
  }], [96, 1540, { "tu-yoho": short(0, short("inactive")) }],
  [96, 1543, { "volcano-info2": long(u16(2), 3, 2, short("A"), short("B"), short("C"), short("D"), long("E")) }],
  ...optional);
}

export { disasterInput, bytes, u16, u24, short, long, line, repeat, state, weatherInput, locationModule, type Module };
