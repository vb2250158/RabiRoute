import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "./shared/filePersistence.js";
import type { ConversationSituation } from "./routing/conversationSituation.js";
import type { ForwardRouteKind } from "./routing/types.js";
import { recordDataMutationAudit } from "./observability/dataMutationAudit.js";

const MAX_RETAINED_SITUATIONS = 200;

export type ConversationSituationSnapshot = ConversationSituation & {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  routeId: string;
  routeKind: ForwardRouteKind;
};

function situationsDir(roleDir: string): string {
  return path.join(roleDir, "conversation", "situations");
}

function safeId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function snapshotId(routeId: string, routeKind: ForwardRouteKind, situation: ConversationSituation): string {
  return `situation-${safeId([routeId, routeKind, situation.conversationId ?? "", ...situation.messageIds].join("\u0000"))}`;
}

function parseSnapshot(contents: string): ConversationSituationSnapshot | undefined {
  try {
    const raw = JSON.parse(contents) as Partial<ConversationSituationSnapshot>;
    if (raw.schemaVersion !== 1 || typeof raw.id !== "string" || typeof raw.createdAt !== "string" || typeof raw.routeId !== "string" || typeof raw.routeKind !== "string") return undefined;
    if (!raw.speaker || !raw.addressing || !raw.topic || !raw.evidence || !raw.decisions || !Array.isArray(raw.messageIds)) return undefined;
    return raw as ConversationSituationSnapshot;
  } catch {
    return undefined;
  }
}

function readSnapshot(filePath: string): ConversationSituationSnapshot | undefined {
  try { return parseSnapshot(fs.readFileSync(filePath, "utf8")); }
  catch { return undefined; }
}

function newestSnapshots(items: ConversationSituationSnapshot[], limit: number): ConversationSituationSnapshot[] {
  return items.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
    .slice(0, Math.max(1, Math.min(1_000, Math.floor(limit))));
}

function isSnapshot(entry: fs.Dirent): boolean {
  return entry.isFile() && entry.name.endsWith(".json");
}

async function readSituationPage(directory: string, limit: number, signal?: AbortSignal): Promise<ConversationSituationSnapshot[]> {
  signal?.throwIfAborted();
  const files = await fs.promises.readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const entries = files.filter(isSnapshot);
  const snapshots: ConversationSituationSnapshot[] = [];
  // Limit outstanding file handles even if a damaged retention window is large.
  // Check cancellation between batches and never publish a partial page on abort.
  for (let start = 0; start < entries.length; start += 8) {
    signal?.throwIfAborted();
    const batch = await Promise.all(entries.slice(start, start + 8).map(async entry => {
      try { return parseSnapshot(await fs.promises.readFile(path.join(directory, entry.name), "utf8")); }
      catch { return undefined; } // Retention can remove a snapshot while a reader is active.
    }));
    for (const row of batch) if (row) snapshots.push(row);
  }
  signal?.throwIfAborted();
  return newestSnapshots(snapshots, limit);
}

// The retention writer owns a synchronous file lock. Interactive callers use
// the async option on the same store so both paths use identical validation and order.
export function listConversationSituations(roleDir: string, limit?: number): ConversationSituationSnapshot[];
export function listConversationSituations(roleDir: string, limit: number, options: { async: true; signal?: AbortSignal }): Promise<ConversationSituationSnapshot[]>;
export function listConversationSituations(roleDir: string, limit = 30, options?: { async: true; signal?: AbortSignal }) {
  const directory = situationsDir(roleDir);
  if (options?.async) return readSituationPage(directory, limit, options.signal);
  if (!fs.existsSync(directory)) return [];
  const items = fs.readdirSync(directory, { withFileTypes: true }).filter(isSnapshot)
    .flatMap(entry => readSnapshot(path.join(directory, entry.name)) ?? []);
  return newestSnapshots(items, limit);
}

export function recordConversationSituation(
  roleDir: string,
  routeId: string,
  routeKind: ForwardRouteKind,
  situation: ConversationSituation
): ConversationSituationSnapshot | undefined {
  if (!situation.conversationId || situation.messageIds.length === 0) return undefined;
  const directory = situationsDir(roleDir);
  const id = snapshotId(routeId, routeKind, situation);
  const filePath = path.join(directory, `${id}.json`);
  return withFileLockSync(path.join(directory, ".write.lock"), () => {
    const previous = readSnapshot(filePath);
    const snapshot: ConversationSituationSnapshot = {
      ...situation,
      schemaVersion: 1,
      id,
      createdAt: previous?.createdAt ?? new Date().toISOString(),
      routeId,
      routeKind
    };
    const beforeDigest = previous ? createHash("sha256").update(JSON.stringify(previous)).digest("hex") : undefined;
    const afterDigest = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
    try {
      atomicWriteFileSync(filePath, `${JSON.stringify(snapshot, null, 2)}\n`);
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "conversation",
        event: "conversation_situation_write_failed",
        owner: "conversation-situation",
        action: previous ? "replace" : "create",
        target: { type: "conversation-situation", id },
        dataSource: { kind: "file", id: "conversation/situations" },
        outcome: "failed",
        before: beforeDigest ? { digest: beforeDigest } : undefined,
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "conversation",
      event: "conversation_situation_written",
      owner: "conversation-situation",
      action: previous ? "replace" : "create",
      target: { type: "conversation-situation", id },
      dataSource: { kind: "file", id: "conversation/situations" },
      outcome: beforeDigest === afterDigest ? "no_change" : "committed",
      before: beforeDigest ? { digest: beforeDigest } : undefined,
      after: { digest: afterDigest }
    });
    const count = fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(".json")).length;
    if (count > MAX_RETAINED_SITUATIONS) {
      const stale = listConversationSituations(roleDir, 1_000).slice(MAX_RETAINED_SITUATIONS);
      let removed = 0;
      let failed = 0;
      for (const item of stale) {
        try {
          fs.unlinkSync(path.join(directory, `${item.id}.json`));
          removed += 1;
        } catch {
          failed += 1;
          /* Derived shadow records may be reconstructed from the ledger. */
        }
      }
      recordDataMutationAudit({
        level: failed > 0 ? "warn" : "info",
        group: "conversation",
        event: "conversation_situation_retention_applied",
        owner: "conversation-situation",
        action: "retention-cleanup",
        target: { type: "conversation-situation-set", id: routeId },
        dataSource: { kind: "file", id: "conversation/situations" },
        outcome: failed > 0 ? "failed" : "committed",
        changes: [
          { field: "removedCount", to: removed },
          { field: "failedCount", to: failed }
        ]
      });
    }
    return snapshot;
  });
}
