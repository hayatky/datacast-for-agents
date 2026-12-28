import { decodeEucJpWithDrcs } from "../../arib/text.js";
import { extractor, invalid, lookup, num, option, reader, schema, str, type ReadTable } from "./shared.js";

export type TrafficOptions = { region?: string; route?: string; includeForecast?: boolean };
const { directions, noInfo, drcs } = schema.topics.traffic;
const replacements = new Map(Object.entries(drcs.codes).map(([key, value]) => [Number(key), value]));

function forecast(read: ReadTable, names?: Set<string>) {
  // Forecast search IDs belong to a separate namespace from current route IDs.
  const menu = read("d-yosokumenu.btb");
  const routes = new Map(menu.map(r => [num(r, 0), str(r, 1)]));
  return read("d-jyutaiyosoku.btb").flatMap(r => {
    if (!str(r, 1).trim()) return [];
    const searchId = num(r, 0);
    const route = routes.get(searchId) ?? invalid("d-yosokumenu.btb");
    if (names && ![...names].some(name => name === route || name === "東京湾" + route)) return [];
    const directionCode = num(r, 4);
    return [{
      searchId, route, day: str(r, 1).normalize("NFKC").trim(), weekday: num(r, 2), weekdayFlag: num(r, 3),
      directionCode, direction: directions[directionCode] ?? invalid("d-jyutaiyosoku.btb"),
      location: str(r, 6), timeRange: str(r, 8), peak: str(r, 10), length: str(r, 12), notes: str(r, 13),
    }];
  });
}

export const traffic = extractor("traffic", options => key =>
  key.componentTag === 0x71 || options.includeForecast === true, (state, options: TrafficOptions) => {
  const read = reader(state, "traffic", bytes => decodeEucJpWithDrcs(bytes, replacements));
  const region = option(options, "region");
  const route = option(options, "route").normalize("NFKC");
  const names = read("d-routename.btb");
  const areas = new Map(names.filter(r => r[2] === 1).map(r => [num(r, 0), str(r, 3)]));
  const routes = new Map<number, { id: number; name: string; regions: string[] }>();
  for (const row of names) {
    if (row[2] === 1) continue;
    if (row[2] !== 0) return invalid("d-routename.btb");
    const area = areas.get(num(row, 0)) ?? invalid("d-routename.btb");
    const id = num(row, 1);
    const item = routes.get(id) ?? { id, name: str(row, 3), regions: [] };
    item.regions.push(area);
    routes.set(id, item);
  }
  const lines = read("d-routeinfo.btb").map(row => {
    const id = num(row, 0);
    const directionCode = num(row, 1);
    const display = num(row, 2);
    const code = num(row, 3);
    if (!routes.has(id) || display > 1) return invalid("d-routeinfo.btb");
    return { id, directionCode, direction: directions[directionCode] ?? invalid("d-routeinfo.btb"),
      display, code, status: lookup(noInfo, code) ?? invalid("d-routeinfo.btb"),
      text: code === 0 ? str(row, 4) : null };
  });
  const selected = [...routes.values()].filter(r =>
    (!region || (/^\d+$/.test(region) ? r.regions.includes(areas.get(Number(region)) ?? "") : r.regions.some(name => name.includes(region)))) &&
    (!route || (/^\d+$/.test(route) ? r.id === Number(route) : r.name.normalize("NFKC").includes(route))));
  const alert = read("d-alert.btb")[0]!;
  if (num(alert, 0) > 1) return invalid("d-alert.btb");
  const overview = read("d-overview.btb").map(r => str(r, 0));
  if (/^\d+$/.test(overview[0]!)) overview.shift();
  return { publishedAt: null, data: {
    time: str(read("d-time.btb")[0]!, 0), overview,
    alert: { active: alert[0] === 1, text: alert[0] === 1 ? str(alert, 1) : null },
    routes: selected.map(r => ({ ...r, lines: lines.filter(line => line.id === r.id) })),
    forecast: options.includeForecast === true ?
      forecast(read, region || route ? new Set(selected.map(r => r.name)) : undefined) : undefined,
  } };
});
