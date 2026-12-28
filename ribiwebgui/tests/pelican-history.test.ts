import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { clearPelicanHistory, deletePelicanHistory, readPelicanHistory, savePelicanHistory } from "../src/components/pelicanHistory";
import { pelicanPrompt } from "../src/components/pelicanTest";

const first = "a".repeat(64), second = "b".repeat(64);
const names = new Map([[first, "First"], [second, "Second"]]);
const legacyKey = "rabiroute.codex.pelican.last.v1";
const row = (account: string, start: number) => ({
  account, service: "codex-sub-" + account.slice(0, 40), start, end: start + 10, phase: "ready",
  text: "<svg></svg>", html: "untrusted", name: "obsolete", tools: [],
});

// Exercise the public API under Node without a browser profile.
function storage(t: TestContext) {
  const records = new Map<string, unknown>(), local = new Map<string, string>();
  const store = {
    get(key: string) {
      const req = { result: records.get(key), onsuccess: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
    put(value: { account: string }) { records.set(value.account, structuredClone(value)); },
    delete(key: string) { records.delete(key); },
    clear() { records.clear(); },
  };
  const db = {
    transaction() {
      const tx = { objectStore: () => store, oncomplete: () => {} };
      setImmediate(() => tx.oncomplete());
      return tx;
    },
    close() {},
  };
  const indexedDB = { open() {
    const req = { result: db, onsuccess: () => {} };
    queueMicrotask(() => req.onsuccess());
    return req;
  } };
  const localStorage = { getItem: (key: string) => local.get(key), removeItem: (key: string) => local.delete(key) };
  for (const [key, value] of Object.entries({ indexedDB, localStorage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  return { records, local, db };
}

test("a subset retest updates only that account, including failures, and ignores late or unfinished writes", async t => {
  const { records } = storage(t);
  await savePelicanHistory([row(first, 1), row(second, 1)], "original", "low");
  const error = { ...row(first, 20), phase: "error", text: "", reason: "Unavailable" };
  await savePelicanHistory([error], "new", "high");
  await savePelicanHistory([row(first, 5), { ...row(second, 25), end: undefined }], "late", "high");
  const history = await readPelicanHistory(names);
  assert.equal(history.get(first)?.reason, "Unavailable");
  assert.equal(history.get(first)?.html, "");
  assert.equal(history.get(first)?.model, "new");
  assert.equal(history.get(second)?.model, "original");
  assert.equal(history.get(second)?.name, "Second");
  assert.match(history.get(second)!.html, /Content-Security-Policy/);
  assert.doesNotMatch(JSON.stringify([...records.values()]), /obsolete|untrusted/);
  await savePelicanHistory([{ ...row(second, 50), phase: "stopped" }], "new", "medium");
  assert.equal((await readPelicanHistory(names)).get(second)?.phase, "stopped");
  await deletePelicanHistory(first);
  assert.deepEqual([...(await readPelicanHistory(names)).keys()], [second]);
  await clearPelicanHistory();
  assert.equal((await readPelicanHistory(names)).size, 0);
});

test("migration recovers valid rows independently and only displays current account IDs", async t => {
  const { local, records } = storage(t);
  const old = { prompt: pelicanPrompt, model: "old", effort: "xhigh", rows: [
    null, { ...row(first, 1), phase: "recovered" }, row(second, 1), { ...row(first, 5), text: null },
  ] };
  local.set(legacyKey, JSON.stringify(old));
  const history = await readPelicanHistory(new Map([[first, "Current"]]));
  assert.equal(history.size, 1);
  assert.equal(history.get(first)?.name, "Current");
  assert.match(history.get(first)!.html, /<svg>/);
  assert.equal((await readPelicanHistory(names)).get(second)?.effort, "xhigh");
  assert.equal(local.has(legacyKey), false);
  records.set(first, { ...row(first, 5), prompt: "different", model: "test", effort: "high" });
  assert.deepEqual([...(await readPelicanHistory(names)).keys()], [second]);
});

test("failed migration leaves the previous batch available for a safe retry", async t => {
  const { local, db } = storage(t);
  const old = JSON.stringify({ prompt: pelicanPrompt, model: "legacy", effort: "low", rows: [row(first, 100)] });
  local.set(legacyKey, old);
  const failure = t.mock.method(db, "transaction", () => { throw Error("Storage unavailable"); });
  await assert.rejects(readPelicanHistory(names), /Storage unavailable/);
  assert.equal(local.get(legacyKey), old);
  failure.mock.restore();
  assert.equal((await readPelicanHistory(names)).get(first)?.model, "legacy");
  assert.equal(local.has(legacyKey), false);
});
