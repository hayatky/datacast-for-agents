import type { CarouselState } from "../../arib/carousel.js";
import { UsageError } from "../../core/errors.js";
import { citiesFor, extractor, findModule, invalid, locationOptions, lookup, num, reader, schema, str, type ReadTable, type Row } from "./shared.js";

export type DisasterOptions = { region?: string; postalCode?: string; allRegions?: boolean; includeInactive?: boolean };
type Status = "active" | "none" | "unknown";
const spec = schema.topics.disaster;

function warningLocation(options: DisasterOptions) {
  if (options.allRegions && (options.region || options.postalCode))
    throw new UsageError("CONFLICTING_OPTIONS", "Cannot combine --all-regions with --region or --postal-code");
  return locationOptions(options);
}

function warnings(read: ReadTable, options: DisasterOptions, includeInactive: boolean, weather: ReadTable) {
  const { postalCode, region } = warningLocation(options);
  const places = citiesFor(read, postalCode);
  const areas = region ? new Map(weather("saibun-code2.btb").map(r => [num(r, 3), str(r, 5)])) : undefined;
  const selected = places.filter(c => !region || (c.prefecture + c.city).includes(region) ||
    [c.cityCode, c.areaCode, c.warningCode].includes(Number(region)) ||
    areas?.get(c.areaCode)?.includes(region));
  const keys = new Set(selected.map(c => c.warningCode));
  const rows = new Map<number, Row>();
  for (const row of read("city-keiho26.btb")) {
    const key = num(row, 0);
    const previous = rows.get(key);
    if (previous && row.some((value, i) => value !== previous[i])) invalid("city-keiho26.btb");
    rows.set(key, row);
  }
  const municipalities = selected.flatMap(place => {
    const row = rows.get(place.warningCode);
    const alerts = row ? spec.warningTypes.flatMap((name, i) => {
      const code = num(row, i + 1);
      if (!code) return [];
      const level = lookup(spec.warningLevels, code);
      return [{ type: code === 20 || code === 21 ? spec.advisoryTypes[i]! : name, code, level }];
    }) : [];
    const status: Status = alerts.some(a => a.level) ? "active" : !row || alerts.length ? "unknown" : "none";
    return alerts.length || includeInactive ? [{ ...place, status, alerts }] : [];
  });
  const summaries = ["east", "central", "west"].flatMap(zone => {
    let areaCode = 0;
    return read(`warn-${zone}26.btb`).flatMap(row => {
      areaCode = num(row, 3) || areaCode;
      const code = num(row, 4);
      if (((region || postalCode) && !keys.has(areaCode)) || (!code && !includeInactive)) return [];
      return [{ zone, areaCode, code, level: lookup(spec.warningLevels, code), text: str(row, 5) }];
    });
  });
  const active = municipalities.some(m => m.status === "active") || summaries.some(s => s.code && s.level);
  const unknown = !keys.size || selected.some(c => !rows.has(c.warningCode)) ||
    municipalities.some(m => m.status === "unknown") || summaries.some(s => !s.level);
  const status: Status = active ? "active" : unknown ? "unknown" : "none";
  return { status, municipalities, summaries };
}

function earthquakes(read: ReadTable, table: string) {
  const groups = new Map<number, ReturnType<ReadTable>>();
  for (const row of read(table)) {
    const group = num(row, 0);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(row);
  }
  return [...groups].flatMap(([group, rows]) => {
    const header = rows[0]!;
    const timeId = str(header, 1);
    const maxShindo = num(header, 2);
    if (!/^\d{12}$/.test(timeId)) return invalid(table);
    if (timeId === "000000000000" || !maxShindo) return [];
    const intensities = rows.slice(1).map(row => {
      const code = Number(str(row, 1));
      if (!Number.isInteger(code)) return invalid(table);
      return { code, shindo: lookup(spec.shindo, code), areaCode: num(row, 2), text: str(row, 3) };
    });
    return [{ group, timeId, maxShindo, maxShindoLabel: lookup(spec.shindo, maxShindo),
      summary: str(header, 3), intensities }];
  });
}

function evacuation(state: CarouselState, read: ReadTable) {
  const modules = spec.modules.filter(m => m.componentTag === 0x70);
  const received = modules.filter(m => findModule(state, m));
  const orders = received.flatMap(({ moduleId }) => read("dhinan.btb", moduleId)
    .filter(r => r[0] !== 0).map(r => ({
      moduleId, areaCode: num(r, 0), code: num(r, 1), type: lookup(spec.evacuationTypes, num(r, 1)),
      auxiliary: num(r, 2), district: str(r, 3), households: str(r, 4), people: str(r, 5),
      time: str(r, 6), flag: num(r, 7),
    })));
  const shelters = received.flatMap(({ moduleId }) => read("dss.btb", moduleId)
    .filter(r => r[0] !== 0).map(r => ({
      moduleId, areaCode: num(r, 0), code: num(r, 1), fields: r.slice(2, 6), time: str(r, 6), flag: num(r, 7),
    })));
  const status: Status = orders.some(o => o.type) || shelters.length ? "active" :
    orders.length || received.length !== modules.length ? "unknown" : "none";
  return { status, orders, shelters };
}

export const disaster = extractor("disaster", options => {
  warningLocation(options);
  return key => key.componentTag === 0x60;
}, (state, options: DisasterOptions) => {
  const read = reader(state, "disaster");
  const includeInactive = options.includeInactive === true;
  const conditions = new Map<string, string>();
  for (const row of read("eq-condition.btb")) {
    const key = str(row, 0);
    const value = str(row, 1);
    if (conditions.has(key) && conditions.get(key) !== value) invalid("eq-condition.btb");
    conditions.set(key, value);
  }
  const flag = conditions.get("最新地震|指定時間内");
  const earthquakeStatus: Status = flag === "1" ? "active" : flag === "0" ? "none" : "unknown";
  const flags = ["警報注意報", "観測結果入電", "沖合津波観測結果入電"].map(k => conditions.get("津波|" + k));
  const tsunamiStatus: Status = flags.includes("1") ? "active" : flags.every(v => v === "0") ? "none" : "unknown";
  const forecasts = read("tu-yoho.btb").flatMap(r => {
    const code = num(r, 0);
    // Observation flags alone do not establish a warning or a cancellation.
    if (flags[0] !== "1") return [];
    return [{ code, level: lookup(spec.tsunamiLevels, code), text: str(r, 1) }];
  });
  const reports = read("volcano-info2.btb").map(r => ({
    group: num(r, 0), type: num(r, 1), level: num(r, 2), name: str(r, 3),
    announcement: str(r, 4), date: str(r, 5), label: str(r, 6), text: str(r, 7),
  }));
  const active = reports.filter(r => r.level >= 2 && r.level <= 5);
  const volcanoStatus: Status = active.length ? "active" : reports.every(r => r.level <= 1) ? "none" : "unknown";
  const modulesUsed = spec.modules.flatMap(key => {
    const m = findModule(state, key);
    return m ? [{ componentTag: key.componentTag, moduleId: key.moduleId, version: m.moduleVersion }] : [];
  });
  return { publishedAt: null, modulesUsed, data: {
    warnings: warnings(read, options, includeInactive, reader(state, "weather")),
    earthquake: {
      status: earthquakeStatus, latest: conditions.get("最新地震|発現時刻") ?? null,
      maxShindo: conditions.get("最新地震|最大震度") ?? null,
      firstReport: earthquakeStatus === "active" || includeInactive
        ? read("eq-ippo.btb").map(r => str(r, 0)).filter(Boolean) : [],
      history: read("eq-history.btb").map(r => str(r, 0)).filter(Boolean),
      recent: earthquakes(read, "eq-shindo.btb"), strongest: earthquakes(read, "eq-shindo-max.btb"),
    },
    tsunami: { status: tsunamiStatus, forecasts, flags: Object.fromEntries([...conditions].filter(([k]) => k.startsWith("津波|"))) },
    volcano: { status: volcanoStatus, reports: includeInactive ? reports : active },
    evacuation: evacuation(state, read),
  } };
});
