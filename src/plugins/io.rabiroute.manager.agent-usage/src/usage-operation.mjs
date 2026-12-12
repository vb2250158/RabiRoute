import { parseUsageRange } from "./usage-range.mjs";

const string = { type: "string" };
const envelope = {
  mediaType: "application/json",
  schema: {
    type: "object", required: ["code"], additionalProperties: false,
    properties: { code: { type: "integer" }, data: { type: "object" }, message: string }
  }
};

export function usageOperation(owner) {
  return {
    contract: {
      operationId: "manager.agent-usage.snapshot.read", contractVersion: "1.1.0",
      method: "GET", pathTemplate: "/api/agent-usage/snapshot", exposure: "public", transport: "http",
      description: "Read this computer's Agent token totals by local calendar day, Agent and model.",
      request: {
        body: { kind: "none" }, headers: { type: "object" },
        path: { type: "object", additionalProperties: false },
        query: {
          type: "object", required: ["from", "to", "timeZone"], additionalProperties: false,
          properties: { from: { ...string, pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, to: { ...string, pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, timeZone: { ...string, minLength: 1, maxLength: 80 }, refresh: { ...string, enum: ["1"] }, wait: { ...string, enum: ["1"] } }
        }
      },
      responses: { "200": envelope, "400": envelope },
      effects: { mode: "read", description: "Reads a local derived snapshot and schedules a bounded refresh of supported Agent logs. Exposes only daily aggregates and coverage through existing Manager connection authorization." },
      recovery: { strategy: "repeatable-read", description: "Request wait=1 to return when the range's worker job settles. Without wait, read the available snapshot immediately. Offline or missing sources report coverage independently." },
      validators: [{ id: "agent-usage.date-range", description: "Inclusive calendar dates, recognized IANA time zone and up to 90 days." }]
    },
    discovery: {
      title: "Agent 用量统计", summary: "按日期、Agent 和模型查询当前电脑的输入、缓存、输出及请求数。",
      category: { id: "agent-usage", title: "用量统计" },
      tags: ["token", "usage", "用量", "模型", "Agent"]
    },
    handler: async ({ query, signal }) => {
      const range = parseUsageRange(query);
      const headers = { "cache-control": "private, no-store" };
      if (!range) return { status: 400, headers, body: { code: -1, message: "INVALID_USAGE_RANGE" } };
      const refresh = query.refresh === "1";
      const data = query.wait === "1" ? await owner.readSettled(range, refresh, signal) : owner.read(range, refresh);
      return { status: 200, headers, body: { code: 0, data } };
    }
  };
}
