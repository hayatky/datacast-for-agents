import type { BroadcasterDefinition } from "../../core/types.js";
import { disaster } from "./disaster.js";
import { news } from "./news.js";
import { schema } from "./shared.js";
import { traffic } from "./traffic.js";
import { weather } from "./weather.js";

const { id, name, networkId, defaultServiceId: serviceId } = schema;

export const nhkGTokyoStation = {
  station: { id, name, networkId, serviceId },
  acceptedServiceIds: schema.acceptedServiceIds,
  remoteControlKeyId: schema.remoteControlKeyId,
  topics: {
    news: { ...news, description: "全国・地域のニュース", options: ["scope", "region", "headlines-only", "limit", "all"] },
    weather: { ...weather, description: "天気予報・アメダス・風と波", options: ["region", "postal-code", "no-amedas", "no-wind-wave"] },
    disaster: {
      ...disaster, description: "気象警報・避難情報", options: ["region", "postal-code", "all-regions", "include-inactive"],
      optionalModules: schema.topics.disaster.modules.filter(m => m.componentTag === 0x70),
    },
    traffic: { ...traffic, description: "道路交通情報・渋滞予測", options: ["region", "route", "include-forecast"] },
  },
} satisfies BroadcasterDefinition;

export type { NewsOptions } from "./news.js";
export type { WeatherOptions } from "./weather.js";
export type { DisasterOptions } from "./disaster.js";
export type { TrafficOptions } from "./traffic.js";
