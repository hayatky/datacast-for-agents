import { UsageError } from "../../core/errors.js";
import { citiesFor, extractor, invalid, locationOptions, lookup, num, reader, schema, str, type Row } from "./shared.js";

export type WeatherOptions = { region?: string; postalCode?: string; includeAmedas?: boolean; includeWindWave?: boolean };
const { weatherCodes, weekly, amedasMissing, windDirections, windStrengths, weekdays, holidayLabels } = schema.topics.weather;

function condition(raw: number, hour?: number) {
  const code = raw === 10 && hour !== undefined && (hour >= 18 || hour < 6) ? 9 : raw;
  if (code === 255) return { weatherCode: null, weather: null };
  let weather = lookup(weatherCodes, code);
  if (code >= 100) {
    const join = lookup(weekly.hundreds, Math.floor(code / 100));
    const first = lookup(weekly.tensAndOnes, Math.floor(code / 10) % 10);
    const last = lookup(weekly.tensAndOnes, code % 10);
    if (join && first && last) weather = lookup(weatherCodes, first)! + join + lookup(weatherCodes, last);
  }
  return { weatherCode: code, weather };
}

function direction(code: number | null) {
  return code === null ? null : lookup(windDirections, code);
}

function observation(row: Row) {
  function value(i: number) {
    const raw = str(row, i).trim();
    if (!raw || amedasMissing["S:1V"].includes(raw)) return null;
    if (!Number.isFinite(Number(raw))) return invalid("amedas10min3.btb");
    return Number(raw);
  }
  function unsignedValue(i: number, type: "U:1B" | "U:2B") {
    const raw = num(row, i);
    return amedasMissing[type].includes(raw) ? null : raw;
  }
  const windDirectionCode = unsignedValue(6, "U:1B") || null;
  const secondWindDirectionCode = unsignedValue(11, "U:1B") || null;
  return {
    observedLabel: str(row, 1), precipitation1hMm: value(2), precipitation3hMm: value(3),
    precipitation24hMm: value(4), temperatureC: value(5),
    windDirectionCode, windDirection: direction(windDirectionCode),
    windSpeedMs: unsignedValue(7, "U:1B"), sunshineMinutes: unsignedValue(8, "U:1B"), minTemperatureC: value(9),
    maxTemperatureC: value(10),
    secondWindDirectionCode, secondWindDirection: direction(secondWindDirectionCode),
    secondWindSpeedMs: unsignedValue(12, "U:1B"), snowDepthCm: unsignedValue(14, "U:2B"),
  };
}

const unsigned = (value: number) => value === 255 ? null : value;
const temperature = (value: number) => value === 127 ? null : value;

// Use UTC arithmetic on JST calendar components, independent of the host time zone.
function resolveBroadcastDate(year: number, month: number, day: number, targetDay: number,
  minDeltaDays: number, maxDeltaDays: number, expectedWeekday?: number) {
  const reference = Date.UTC(year, month - 1, day);
  let match: string | null = null;
  for (const offset of [-1, 0, 1]) {
    const candidate = new Date(Date.UTC(year, month - 1 + offset, targetDay));
    if (candidate.getUTCDate() !== targetDay) continue;
    const delta = (candidate.getTime() - reference) / 86_400_000;
    if (delta < minDeltaDays || delta > maxDeltaDays) continue;
    if (expectedWeekday !== undefined && candidate.getUTCDay() !== expectedWeekday) continue;
    if (match !== null) return null;
    match = candidate.toISOString().slice(0, 10);
  }
  return match;
}

function broadcastCalendar(jst?: string) {
  const ref = /^(\d{4})-(\d{2})-(\d{2})T/.exec(jst ?? "");
  const year = Number(ref?.[1]), month = Number(ref?.[2]), day = Number(ref?.[3]);
  const valid = ref && new Date(Date.UTC(year, month - 1, day)).toISOString().startsWith(ref[0]);
  const date = (target: number, min: number, max: number, weekday?: number) =>
    valid ? resolveBroadcastDate(year, month, day, target, min, max, weekday) : null;
  function time(date: string | null, hour: number, minute = 0) {
    if (!date || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}+09:00`;
  }
  return {
    issued: (day: number, hour: number, minute = 0) => time(date(day, -7, 1), hour, minute),
    slot: (day: number, hour: number) => time(date(day, -1, 3), hour),
    weekly: (day: number, weekday: number) => date(day, -1, 10, weekday),
  };
}

function windWave(row: Row, calendar: ReturnType<typeof broadcastCalendar>) {
  const day = num(row, 1), hour = num(row, 2);
  return {
    day, hour, at: calendar.issued(day, hour),
    days: [3, 9].map(start => {
      const pair = (i: number) => [unsigned(num(row, start + i)), unsigned(num(row, start + i + 1))];
      const heights = pair(4).filter(v => v !== null);
      const windDirectionCodes = pair(0).map(v => v || null);
      const windStrengthCodes = pair(2);
      return {
        windDirectionCodes, windDirections: windDirectionCodes.map(v => v !== null && v % 2 === 0 ? direction(v) : null),
        windStrengthCodes, windStrengths: windStrengthCodes.map(v => v === null ? null : lookup(windStrengths, v)),
        waveHeightM: heights.length ? Math.max(...heights) / 10 : null,
      };
    }),
  };
}

export const weather = extractor("weather", options => {
  locationOptions(options);
  return ({ moduleId }) => moduleId !== 0x203 || options.includeAmedas !== false;
}, (state, options: WeatherOptions) => {
  const read = reader(state, "weather");
  const { postalCode, region } = locationOptions(options);
  const cities = citiesFor(read, postalCode);
  const areas = read("saibun-code2.btb").map(row => ({
    code: num(row, 3), jurisdiction: str(row, 2), name: str(row, 5),
  }));
  const areaMatch = areas.find(a => a.name === region || a.jurisdiction === region);
  const location = postalCode ? cities[0] : !region || region === "東京" ? cities.find(c => c.cityCode === 13101) :
    cities.find(c => c.cityCode === Number(region)) ??
    cities.find(c => c.pinpointCode === Number(region) || c.areaCode === Number(region)) ??
    cities.find(c => c.city === region || c.prefecture + c.city === region) ??
    cities.find(c => c.areaCode === areaMatch?.code || c.prefecture === region) ??
    cities.find(c => c.prefecture.startsWith(region) || c.city.includes(region));
  if (!location) throw new UsageError("INVALID_REGION", "Unknown NHK weather region");
  const area = areas.find(a => a.code === location.areaCode) ?? invalid("saibun-code2.btb");
  const point = (rows: Row[], name: string, skip = 1) =>
    rows.find((r, i) => i >= skip && r[0] === location.pinpointCode) ?? invalid(name);
  const week = read("week6d.btb");
  const dates = week[1] ?? invalid("week6d.btb");
  const daily = point(week, "week6d.btb", 2);
  const calendar = broadcastCalendar(state.tot?.jst);
  function issued(r: Row) {
    const day = num(r, 0), hour = num(r, 1), minute = num(r, 2);
    return { day, hour, minute, at: calendar.issued(day, hour, minute) };
  }

  function forecast(step: 1 | 3) {
    const base = `pinpoint${step}h`;
    const rows = read(base + ".btb");
    const header = rows[0]!;
    const main = point(rows, base);
    const wind = point(read(base + "-wind.btb"), base + "-wind");
    const rain = step === 1 ? point(read("pinpoint1h-kousui.btb"), "pinpoint1h-kousui") : main;
    const count = step === 1 ? 15 : 8;
    const day = num(header, 3);
    const start = num(header, 4);
    if (day < 1 || day > 31 || start > 23) return invalid(base);
    const days = [num(week[0]!, 0), ...dates.slice(1, 7)];
    const dayIndex = days.indexOf(day);
    const slots = Array.from({ length: count }, (_, i) => {
      const windDirectionCode = unsigned(num(wind, i + 1)) || null;
      const offset = start + i * step;
      const hour = offset % 24;
      const nextDay = dayIndex >= 0 ? days[dayIndex + 1] : undefined;
      const slotDay = offset < 24 ? day : typeof nextDay === "number" ? nextDay : invalid("week6d.btb");
      return {
        day: slotDay, hour, time: calendar.slot(slotDay, hour), ...condition(num(main, i + 1), hour),
        temperatureC: temperature(num(main, count + i + 1)),
        precipitationMm: unsigned(num(rain, (step === 1 ? 0 : count * 2) + i + 1)),
        windDirectionCode, windDirection: direction(windDirectionCode),
        windSpeedMs: unsigned(num(wind, count + i + 1)),
      };
    });
    return { issued: issued(header), slots };
  }
  const hourly = forecast(1);
  const threeHourly = forecast(3);
  const amedas = options.includeAmedas !== false
    ? observation(point(read("amedas10min3.btb"), "amedas10min3.btb", 0)) : undefined;
  const waves = options.includeWindWave !== false
    ? windWave(read("zenkoku-windwave.btb").find(r => r[0] === area.code) ?? invalid("zenkoku-windwave.btb"), calendar)
    : undefined;
  return { publishedAt: null, data: {
    location: { ...location, areaName: area.name },
    hourly: hourly.slots, hourlyIssued: hourly.issued,
    threeHourly: threeHourly.slots, threeHourlyIssued: threeHourly.issued,
    weeklyIssued: issued(week[0]!),
    weekly: Array.from({ length: 6 }, (_, i) => {
      const day = num(dates, i + 1), weekday = num(dates, i + 7);
      return {
        day, weekday, weekdayLabel: weekdays[weekday] ?? null, date: calendar.weekly(day, weekday),
        // The broadcast uses this flag for date styling, including Sundays.
        holidayFlag: num(dates, i + 13), holidayLabel: lookup(holidayLabels, num(dates, i + 13)),
        ...condition(num(daily, i + 1)), minTemperatureC: temperature(num(daily, i + 7)),
        maxTemperatureC: temperature(num(daily, i + 13)),
      };
    }), amedas, windWave: waves,
  } };
});
