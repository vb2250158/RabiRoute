import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DeliveryReplayLedgerIncompleteError, deliveryReplayLedgerPath, findDeliveryReplayAttempt,
  listDeliveryReplayAttemptSnapshot, listDeliveryReplayAttempts, readDeliveryReplayAttempts, readDeliveryReplayLedger } from "./deliveryReplayLedger.js";

const attempt = (attemptId: string, status = "failed") => ({ attemptId, time: 1, routeKind: "manual_trigger", messageId: `message-${attemptId}`,
  record: { messageId: `message-${attemptId}` }, extraValues: {}, packets: [],
  result: { status, matchedRuleCount: 0, sentPacketCount: 0, adapterOutcomes: [] } });

test("recent and exact replay lookups can read a ledger that cannot fit in one string", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "replay-ledger-large-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = deliveryReplayLedgerPath(root);
  const first = { ...attempt("first"), record: { messageId: "message-first", text: "夜雨".repeat(24_000) } };
  const last = attempt("last");
  await fs.writeFile(file, [first, attempt("middle", "delivered"), last].map(row => JSON.stringify(row)).join("\r\n"));
  const originalReadFile = fsSync.readFileSync;
  t.mock.method(fsSync, "readFileSync", (...args: Parameters<typeof fsSync.readFileSync>) => {
    if (args[0] === file) throw new RangeError("Cannot create a string longer than the runtime limit");
    return originalReadFile(...args);
  });
  assert.deepEqual((await listDeliveryReplayAttemptSnapshot(root, { limit: 1 })).attempts, [last]);
  assert.deepEqual(await findDeliveryReplayAttempt(root, "first"), first);
});

test("a damaged ledger row keeps healthy attempts available with line diagnostics and original IDs", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "replay-ledger-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = deliveryReplayLedgerPath(root);
  const content = [JSON.stringify(attempt("first")), "{broken", JSON.stringify({ attemptId: "damaged", result: null }),
    JSON.stringify(attempt("last")), ""].join("\n");
  await fs.writeFile(file, content);
  const snapshot = await listDeliveryReplayAttemptSnapshot(root, { limit: 1 });
  assert.equal(snapshot.partial, true);
  assert.deepEqual(snapshot.attempts.map(row => row.attemptId), ["last"]);
  assert.deepEqual(snapshot.diagnostics.map(row => [row.lineNumber, row.code, row.attemptId]), [
    [2, "invalid_json", undefined], [3, "invalid_attempt", "damaged"]
  ]);
  assert.deepEqual(await findDeliveryReplayAttempt(root, "first"), attempt("first"));
  await assert.rejects(() => findDeliveryReplayAttempt(root, "damaged"), DeliveryReplayLedgerIncompleteError);
  await assert.rejects(() => findDeliveryReplayAttempt(root, "unknown"), DeliveryReplayLedgerIncompleteError);
  await assert.rejects(() => listDeliveryReplayAttempts(root), DeliveryReplayLedgerIncompleteError);
  await assert.rejects(() => readDeliveryReplayAttempts(root), DeliveryReplayLedgerIncompleteError);
  assert.equal(await fs.readFile(file, "utf8"), content);
});

test("missing files, healthy empty ledgers and complete filtered lists keep their distinct results", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "replay-ledger-complete-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.deepEqual(await readDeliveryReplayLedger(root), { attempts: [], diagnostics: [], partial: false });
  await fs.writeFile(deliveryReplayLedgerPath(root), "\n \n");
  assert.deepEqual(await listDeliveryReplayAttempts(root), []);
  const rows = [attempt("old"), attempt("delivered", "delivered"), attempt("new")];
  await fs.writeFile(deliveryReplayLedgerPath(root), rows.map(row => JSON.stringify(row)).join("\r\n"));
  assert.deepEqual((await listDeliveryReplayAttempts(root, { status: "failed", limit: 1 })).map(row => row.attemptId), ["new"]);
  assert.equal(await findDeliveryReplayAttempt(root, "absent"), null);
  assert.deepEqual(await readDeliveryReplayAttempts(root), rows);
  t.mock.method(fs, "open", async () => { throw Object.assign(new Error("read denied"), { code: "EACCES" }); });
  await assert.rejects(() => readDeliveryReplayLedger(root), error => (error as NodeJS.ErrnoException).code === "EACCES");
});
