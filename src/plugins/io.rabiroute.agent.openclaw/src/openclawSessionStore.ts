import fs from "node:fs";
import path from "node:path";
import type { OpenClawSessionRecord } from "./openclawCli.js";

/**
 * OpenClaw keeps one JSON map per agent under
 * `<state>/agents/<agent>/sessions/sessions.json`. Reading it is a read-only
 * snapshot and takes milliseconds, while `openclaw sessions --json` pays the
 * full CLI cold start (~12-17s on the measured host). The CLI stays as the
 * fallback whenever the store is missing or unparsable, and the scan labels the
 * list as coming from the local store.
 */
export function readSessionStore(configDir: string | null): OpenClawSessionRecord[] | null {
  if (!configDir) return null;
  const agentsDir = path.join(configDir, "agents");
  let agentDirs: string[];
  try {
    agentDirs = fs.readdirSync(agentsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
  } catch (error) {
    // A missing `agents` directory means OpenClaw has not created a session store
    // yet, which is an empty list, not an unknown one.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return null;
  }
  const records: OpenClawSessionRecord[] = [];
  let readable = false;
  for (const agentDir of agentDirs) {
    const storePath = path.join(agentsDir, agentDir, "sessions", "sessions.json");
    let raw: string;
    try { raw = fs.readFileSync(storePath, "utf8"); } catch { continue; }
    readable = true;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { continue; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const row = value as Record<string, unknown>;
      const sessionId = firstString(row.sessionId, row.id, row.sessionKey);
      if (!sessionId) continue;
      const agentId = firstString(row.agentId) ?? agentDir;
      const updatedAt = toIsoString(row.updatedAt, row.updatedAtMs, row.lastActivityAt);
      records.push({
        sessionId,
        agentId,
        key: firstString(row.key) ?? key,
        name: `${agentId} · ${(firstString(row.key) ?? key).replace(/^agent:/, "").replace(/:/g, " / ")}`,
        updatedAt,
        model: firstString(row.model, row.modelId),
        kind: firstString(row.kind, row.sessionKind)
      });
    }
  }
  if (!readable) return null;
  return records.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function toIsoString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      // OpenClaw stores epoch milliseconds; tolerate seconds from older stores.
      const millis = value < 1e12 ? value * 1000 : value;
      return new Date(millis).toISOString();
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    }
  }
  return undefined;
}
