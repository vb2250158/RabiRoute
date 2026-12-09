import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ampThreadEntries,
  ampThreadLedgerPath,
  emptyAmpThreadLedger,
  parseAmpThreadLedger,
  readAmpLedgerEntries,
  readAmpThreadLedger,
  recordAmpThreadDelivery,
  resolveAmpThreadTarget,
  sortAmpThreadEntries,
  writeAmpThreadLedger,
  type AmpThreadEntry
} from "./ampThreads.js";

const A = "T-aaa111";
const B = "T-bbb222";

function entry(threadId: string, extra: Partial<AmpThreadEntry> = {}): AmpThreadEntry {
  return { threadId, updatedAt: "2026-12-01T00:00:00.000Z", deliveries: 1, ...extra };
}

test("the ledger rejects foreign shapes and non-Amp thread keys", () => {
  assert.deepEqual(parseAmpThreadLedger(undefined), emptyAmpThreadLedger());
  assert.deepEqual(parseAmpThreadLedger({ version: 2, threads: {} }), emptyAmpThreadLedger());
  const parsed = parseAmpThreadLedger({
    version: 1,
    threads: {
      [A]: { threadId: A, name: "Rabi", workspace: "C:\\work", updatedAt: "2026-12-02T00:00:00.000Z", deliveries: 3, gatewayId: "gw-1" },
      "not-a-thread": { threadId: "not-a-thread" }
    }
  });
  assert.deepEqual(Object.keys(parsed.threads), [A]);
  assert.equal(parsed.threads[A]!.deliveries, 3);
  assert.equal(parsed.threads[A]!.gatewayId, "gw-1");
});

test("each delivery updates the timestamp and keeps the known name", () => {
  let ledger = emptyAmpThreadLedger();
  ledger = recordAmpThreadDelivery(ledger, { threadId: A, name: "Rabi", workspace: "C:\\work", gatewayId: "gw-1", deliveredAt: "2026-12-01T00:00:00.000Z" });
  ledger = recordAmpThreadDelivery(ledger, { threadId: A, deliveredAt: "2026-12-03T00:00:00.000Z" });
  assert.equal(ledger.threads[A]!.deliveries, 2);
  assert.equal(ledger.threads[A]!.name, "Rabi");
  assert.equal(ledger.threads[A]!.updatedAt, "2026-12-03T00:00:00.000Z");
  assert.equal(ledger.threads[A]!.gatewayId, "gw-1");
  assert.equal(recordAmpThreadDelivery(ledger, { threadId: "oops", deliveredAt: "x" }), ledger);
});

test("resolution prefers the exact thread ID over any name or gateway hint", () => {
  const entries = [entry(A, { name: "Rabi", updatedAt: "2026-12-01T00:00:00.000Z" }), entry(B, { name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z" })];
  assert.deepEqual(resolveAmpThreadTarget({ savedId: B, savedName: "Rabi", entries }), { mode: "resume", threadId: B, reason: "id" });
  assert.deepEqual(resolveAmpThreadTarget({ savedId: "garbage", savedName: "Rabi", entries }), { mode: "resume", threadId: B, reason: "name" });
  assert.deepEqual(resolveAmpThreadTarget({ savedName: "Rabi", entries }), { mode: "resume", threadId: B, reason: "name" });
  assert.deepEqual(resolveAmpThreadTarget({ savedName: "Missing", entries }), { mode: "create", reason: "name-missing" });
  assert.deepEqual(resolveAmpThreadTarget({ entries: [] }), { mode: "create", reason: "no-id" });
});

test("equal newest timestamps are ambiguous instead of silently picked", () => {
  const entries = [
    entry(A, { name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z" }),
    entry(B, { name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z" })
  ];
  const resolved = resolveAmpThreadTarget({ savedName: "Rabi", entries });
  assert.equal(resolved.mode, "ambiguous");
  assert.deepEqual(resolved.mode === "ambiguous" ? sorted(resolved.candidates) : [], sorted([A, B]));
});

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

test("a Route without a bound ID resumes the newest thread it already delivered into", () => {
  const entries = [
    entry(A, { gatewayId: "gw-1", updatedAt: "2026-12-01T00:00:00.000Z" }),
    entry(B, { gatewayId: "gw-1", updatedAt: "2026-12-04T00:00:00.000Z" }),
    entry("T-ccc333", { gatewayId: "gw-2", updatedAt: "2026-12-06T00:00:00.000Z" })
  ];
  assert.deepEqual(resolveAmpThreadTarget({ gatewayId: "gw-1", entries }), { mode: "resume", threadId: B, reason: "gateway-latest" });
  // Another Gateway ID still resolves inside this one Route's ledger, because the
  // entries handed in are never mixed across Routes.
  assert.deepEqual(resolveAmpThreadTarget({ gatewayId: "gw-3", entries }), { mode: "resume", threadId: "T-ccc333", reason: "route-latest" });
  assert.deepEqual(resolveAmpThreadTarget({ gatewayId: "gw-3", entries: [] }), { mode: "create", reason: "gateway-missing" });
  assert.deepEqual(resolveAmpThreadTarget({ entries }), { mode: "resume", threadId: "T-ccc333", reason: "route-latest" });
});

test("a workspace narrows name lookup only when the entry recorded one", () => {
  const entries = [
    entry(A, { name: "Rabi", workspace: "C:\\one", updatedAt: "2026-12-05T00:00:00.000Z" }),
    entry(B, { name: "Rabi", workspace: "C:\\two", updatedAt: "2026-12-01T00:00:00.000Z" })
  ];
  assert.deepEqual(resolveAmpThreadTarget({ savedName: "Rabi", workspace: "C:\\two", entries }), { mode: "resume", threadId: B, reason: "name" });
  assert.deepEqual(
    resolveAmpThreadTarget({ savedName: "Rabi", workspace: "C:\\three", entries }),
    { mode: "create", reason: "name-missing" }
  );
  const unrecorded = [entry(A, { name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z" })];
  assert.deepEqual(resolveAmpThreadTarget({ savedName: "Rabi", workspace: "C:\\anywhere", entries: unrecorded }), { mode: "resume", threadId: A, reason: "name" });
});

test("newest-first ordering puts unreadable times last", () => {
  const ordered = sortAmpThreadEntries([entry(A, { updatedAt: "" }), entry(B, { updatedAt: "2026-12-05T00:00:00.000Z" })]);
  assert.deepEqual(ordered.map(item => item.threadId), [B, A]);
});

test("the ledger persists through an atomic write and reads every Route", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "amp-ledger-"));
  try {
    const routeOne = path.join(root, "route", "one");
    const routeTwo = path.join(root, "route", "two");
    const ledger = recordAmpThreadDelivery(emptyAmpThreadLedger(), {
      threadId: A,
      name: "Rabi",
      workspace: "C:\\work",
      deliveredAt: "2026-12-01T00:00:00.000Z"
    });
    await writeAmpThreadLedger(routeOne, ledger);
    assert.equal(ampThreadLedgerPath(routeOne), path.join(routeOne, "amp", "threads.json"));
    const reread = await readAmpThreadLedger(routeOne);
    assert.deepEqual(ampThreadEntries(reread), ampThreadEntries(ledger));

    await writeAmpThreadLedger(routeTwo, recordAmpThreadDelivery(emptyAmpThreadLedger(), {
      threadId: B,
      deliveredAt: "2026-12-04T00:00:00.000Z"
    }));
    const all = readAmpLedgerEntries(path.join(root, "route"));
    assert.deepEqual(all.map(item => item.threadId), [B, A]);
    assert.deepEqual(readAmpLedgerEntries(path.join(root, "missing")), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
