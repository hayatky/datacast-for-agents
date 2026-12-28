import type { BroadcasterDefinition } from "../../core/types.js";
import { fx } from "./fx.js";
import { indices } from "./indices.js";
import { news } from "./news.js";
import { rankings } from "./rankings.js";
import { schema } from "./shared.js";
import { stocks } from "./stocks.js";

const { id, name, networkId, defaultServiceId: serviceId, acceptedServiceIds, remoteControlKeyId } = schema;

export const tokyoMxStation = {
  station: { id, name, networkId, serviceId },
  acceptedServiceIds,
  remoteControlKeyId,
  topics: {
    stocks: { ...stocks, description: "個別銘柄の株価", options: ["code", "market", "query", "limit", "all", "include-raw"] },
    rankings: { ...rankings, description: "株式ランキング", options: ["type", "include-raw"] },
    news: { ...news, description: "ニュース見出し", options: ["limit"] },
    indices: { ...indices, description: "株価指数", options: ["include-raw"] },
    fx: { ...fx, description: "外国為替相場", options: ["include-raw"] },
  },
} satisfies BroadcasterDefinition;
