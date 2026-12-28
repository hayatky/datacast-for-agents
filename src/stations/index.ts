import { UsageError } from "../core/errors.js";
import type { BroadcasterDefinition } from "../core/types.js";
import type { SchemaName } from "../core/schema-loader.js";

// Import only the selected station, including its schema and decoding tables.
const stations: Record<SchemaName, () => Promise<BroadcasterDefinition>> = {
  "nhk-g-tokyo": async () => (await import("./nhk-g-tokyo/index.js")).nhkGTokyoStation,
  "tokyo-mx": async () => (await import("./tokyo-mx/index.js")).tokyoMxStation,
};

export function getStation(id: string) {
  if (!Object.hasOwn(stations, id)) {
    const ids = Object.keys(stations);
    throw new UsageError("UNKNOWN_STATION",
      `Unknown station: ${id}. Choose from ${ids.join(", ")}`, { stations: ids });
  }
  return stations[id as SchemaName]();
}

export function listStations() {
  return Promise.all(Object.values(stations).map(load => load()));
}
