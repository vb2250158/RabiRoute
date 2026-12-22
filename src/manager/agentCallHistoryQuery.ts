import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CallHistoryQuery } from "./agentCallHistory.js";
import { deviceOperationFilter, deviceSequenceIndex, deviceSearchReady, deviceSearchText, searchTable } from "./agentCallHistorySearch.js";
export { createDeviceSequenceIndex, deviceOperationList, deviceOperationFilter, deviceSequenceIndex } from "./agentCallHistorySearch.js";

// Device-control summaries start with the recorded action, including in older databases.
export const actionExpression = (summary: string) => `substr(${summary}, 1, instr(${summary} || ' · ', ' · ') - 1)`;
export const controllerExpression = (prefix = "") => {
  const [device, session, agent, source] = ["controller_device_id", "session_id", "agent_type", "source"].map(column => prefix + column);
  return `COALESCE('device:' || ${device} || '/', '') || CASE WHEN NULLIF(${session},'') IS NOT NULL AND NULLIF(${agent},'') IS NOT NULL
    THEN 'session:' || ${agent} || ':' || ${session} WHEN NULLIF(${agent},'') IS NOT NULL THEN 'agent:' || ${agent} ELSE 'source:' || ${source} END`;
};
const actionColumn = actionExpression("summary");
const controllerColumn = controllerExpression();
export const facetTable = "device_call_facets";

/** Validate on the owner, before crossing IPC, so bad cursors still return 400. */
export function prepareCallHistoryQuery(query: CallHistoryQuery, watermark: number) {
  const limit = Number(query.limit ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Object.assign(new Error("limit must be between 1 and 200."), { statusCode: 400 });
  const filters = { source: query.source || "", status: query.status || "", sessionId: query.sessionId || "", query: query.query || "", from: query.from || "", to: query.to || "" };
  const deviceControl = query.deviceControl === "1";
  const grouped = deviceControl && query.grouped === "1";
  const scope = createHash("sha256").update(JSON.stringify(deviceControl
    ? { ...filters, deviceControl, match: query.match, controller: query.controller, targetKey: query.targetKey, action: query.action, grouped: query.grouped, groupKey: query.groupKey } : filters)).digest("hex");
  let before = Number.MAX_SAFE_INTEGER;
  if (query.cursor) {
    let cursor: any;
    try { cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")); } catch { throw Object.assign(new Error("Invalid call-history cursor."), { statusCode: 400 }); }
    if (cursor?.scope !== scope || !Number.isSafeInteger(cursor?.before) || !Number.isSafeInteger(cursor?.watermark)) throw Object.assign(new Error("Invalid call-history cursor."), { statusCode: 400 });
    before = cursor.before; watermark = cursor.watermark;
  }
  return { query, limit, filters, deviceControl, grouped, scope, before, watermark };
}

export type CallHistoryRead = ReturnType<typeof prepareCallHistoryQuery>;

/** Read worker only. The page, its grouped rows and facets share one WAL snapshot. */
export function readCallHistoryPage(databasePath: string, request: CallHistoryRead) {
  const { query, limit, filters, deviceControl, grouped, scope, before, watermark } = request;
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    db.exec("BEGIN");
    const where: string[] = [];
    const values: (string | number)[] = [watermark];
    if (!grouped) values.push(before);
    for (const [field, column] of [["source", "source"], ["status", "status"], ["sessionId", "session_id"]] as const) {
      if (filters[field]) { where.push(column + " = ?"); values.push(filters[field]); }
    }
    if (filters.from) { where.push("started_at >= ?"); values.push(filters.from); }
    if (filters.to) { where.push("started_at <= ?"); values.push(filters.to); }
    const columns = "COALESCE(operation_id,'') || ' ' || COALESCE(pathname,'') || ' ' || COALESCE(tool_name,'') || ' ' || call_id";
    let useSearch = false;
    let matchTerms: ((text: string) => string) | undefined;
    if (deviceControl) {
      where.push(deviceOperationFilter);
      if (query.groupKey) {
        where.push("(execution_key = ? OR (execution_key IS NULL AND call_id = ?))");
        values.push(query.groupKey, query.groupKey);
      }
      if (query.action) {
        where.push(`${actionColumn} = ?`);
        values.push(query.action);
      }
      if (query.controller) {
        where.push(`(${controllerColumn}) = ?`);
        values.push(query.controller);
      }
      if (query.targetKey) {
        const separator = query.targetKey.indexOf(":");
        const kind = query.targetKey.slice(0, separator), id = query.targetKey.slice(separator + 1);
        where.push("(target_key = ? OR (target_key IS NULL AND (instr(' · ' || summary || ' · ', ?) > 0 OR pathname = ?)))");
        values.push(query.targetKey, ` · ${kind} · ${id} · `, kind === "computer" ? `/api/lan-agent/instances/${encodeURIComponent(id)}/computer` : "");
      }
      const terms = [...new Set(filters.query.split(/[\s,，、]+/u).filter(Boolean))].slice(0, 20);
      if (terms.length) {
        matchTerms = (text: string) => "(" + terms.map(() => `instr(${text}, lower(?)) > 0`).join(query.match === "all" ? " AND " : " OR ") + ")";
        useSearch = !query.groupKey && deviceSearchReady(db);
        values.push(...terms);
      }
    } else if (filters.query) {
      where.push(`(instr(lower(${columns}), lower(?)) > 0)`);
      values.push(filters.query);
    }
    const conditions = (order: string, text: string) => [
      order + " <= ?", ...(grouped ? [] : [order + " < ?"]), ...where, ...(matchTerms ? [matchTerms(text)] : [])
    ].join(" AND ");
    const actionExists = !deviceControl || !query.action || db.prepare(
      `SELECT 1 FROM ${facetTable} WHERE kind = 'action' AND value = ?`
    ).get(query.action);
    // Compare against newer matching calls across the whole snapshot, including earlier pages.
    const newerGroupMember = (identity: string) => `SELECT 1 FROM calls AS newer
      WHERE ${identity} AND newer.sequence > calls.sequence AND ${conditions("sequence", deviceSearchText())}`;
    const groupKey = "COALESCE(calls.execution_key, calls.call_id)";
    // The generic operation index sorts every matching operation into a
    // temporary B-tree. The partial index already has exactly the device rows
    // in page order. Exact group lookups can still use calls_execution.
    const scan = deviceControl && !query.groupKey ? ` INDEXED BY ${deviceSequenceIndex}` : "";
    // Keep the narrow search table first. Reject text misses before fetching
    // the source row, then check every other filter against the original call.
    // Newer members of a group use the original, indexed execution-key lookup.
    const order = useSearch ? "hits.call_sequence" : "sequence";
    const source = useSearch ? `${searchTable} AS hits CROSS JOIN calls ON calls.sequence = hits.call_sequence` : `calls${scan}`;
    const outer = conditions(order, useSearch ? "hits.content" : deviceSearchText());
    const rows = (!actionExists ? [] : grouped
      ? db.prepare(`SELECT sequence, ${groupKey} AS group_key FROM ${source}
          WHERE ${outer} AND ${order} < ?
          AND NOT EXISTS (${newerGroupMember(`newer.execution_key = ${groupKey}`)})
          AND NOT EXISTS (${newerGroupMember(`newer.call_id = ${groupKey} AND newer.execution_key IS NULL`)})
          ORDER BY ${order} DESC LIMIT ?`).all(...values, before, ...values, ...values, limit + 1)
      : db.prepare(`SELECT calls.* FROM ${source} WHERE ${outer} ORDER BY ${order} DESC LIMIT ?`).all(...values, limit + 1)) as any[];
    const more = rows.length > limit;
    const mapRow = (row: any) => ({ callId: row.call_id, startedAt: row.started_at, updatedAt: row.updated_at,
      source: row.source, agentType: row.agent_type, sessionId: row.session_id, toolName: row.tool_name, operationId: row.operation_id,
      method: row.method, pathname: row.pathname, status: row.status, statusCode: row.status_code, durationMs: row.duration_ms,
      responseBytes: row.response_bytes, truncated: Boolean(row.truncated), boundary: row.boundary, requestId: row.request_id, summary: row.summary,
      captureState: row.truncated ? "partial" : row.capture_state, businessCode: row.business_code, intent: row.intent, targetKey: row.target_key,
      controllerDeviceId: row.controller_device_id, agentName: row.agent_name, executionKey: row.execution_key });
    const groupMembers = grouped ? db.prepare(`SELECT * FROM calls WHERE sequence <= ? AND (execution_key = ? OR (execution_key IS NULL AND call_id = ?)) ORDER BY started_at, sequence`) : undefined;
    const items = rows.slice(0, limit).map(row => {
      if (!groupMembers) return mapRow(row);
      const members = groupMembers.all(watermark, row.group_key, row.group_key) as any[];
      const first = members[0], last = members.at(-1);
      const statuses = new Set(members.map(member => member.status));
      const final = members.find(member => (member.summary || "").split(" · ")[0] === "shortcut.complete");
      const status = final?.status ?? ["running", "uncertain", "failed", "cancelled", "accepted"].find(value => statuses.has(value)) ?? last.status;
      return { ...mapRow(first), groupKey: row.group_key, stepCount: members.length, updatedAt: last.updated_at, status,
        intent: members.find(member => member.execution_intent)?.execution_intent ?? first.intent,
        actionTypes: [...new Set(members.map(member => (member.summary || "").split(" · ")[0]).filter(Boolean))],
        targetKeys: [...new Set(members.map(member => member.target_key).filter(Boolean))] };
    });
    const controllers = deviceControl && !query.cursor ? (db.prepare(
      `WITH options AS (SELECT json_extract(value, '$[0]') AS key, json_extract(value, '$[1]') AS deviceId,
        json_extract(value, '$[2]') AS agentType, json_extract(value, '$[3]') AS sessionId,
        json_extract(value, '$[4]') AS agentName, json_extract(value, '$[5]') AS source
        FROM ${facetTable} WHERE kind = 'controller')
        SELECT key, deviceId, agentType, sessionId, MIN(agentName) AS agentName, MIN(source) AS source
        FROM options GROUP BY key ORDER BY key`
    ).all() as { key: string; deviceId: string | null; agentType: string | null; sessionId: string | null; agentName: string | null; source: string }[]) : undefined;
    const actions = deviceControl && !query.cursor ? (db.prepare(
      `SELECT value AS action FROM ${facetTable} WHERE kind = 'action' ORDER BY value`
    ).all() as { action: string }[]).map(row => row.action) : undefined;
    return { items, nextCursor: more ? Buffer.from(JSON.stringify({ scope, watermark, before: rows[limit - 1].sequence })).toString("base64url") : null,
      controllers, actions };
  } finally {
    // A read transaction holds no writes. Closing releases the snapshot on errors too.
    db.close();
  }
}
