import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import { clearPelicanHistory, deletePelicanHistory, readPelicanHistory, savePelicanHistory, syncPelicanHistory } from "../src/components/pelicanHistory";
import { pelicanPrompt } from "../src/components/pelicanTest";

const first = "a".repeat(64), second = "b".repeat(64);
const names = new Map([[first, "First"], [second, "Second"]]);
const legacyKey = "rabiroute.codex.pelican.last.v1";
const row = (account: string, start: number, model = "old") => ({
  account, service: "codex-sub-" + createHash("sha256").update(account + "\0" + model).digest("hex").slice(0, 40), start, end: start + 10, phase: "ready",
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
  await savePelicanHistory([row(first, 1, "original"), row(second, 1, "original")], "original", "low");
  const error = { ...row(first, 20, "new"), phase: "error", text: "", reason: "Unavailable" };
  await savePelicanHistory([error], "new", "high");
  await savePelicanHistory([row(first, 5, "late"), { ...row(second, 25, "late"), end: undefined }], "late", "high");
  const history = await readPelicanHistory(names);
  assert.equal(history.get(first)?.reason, "Unavailable");
  assert.equal(history.get(first)?.html, "");
  assert.equal(history.get(first)?.model, "new");
  assert.equal(history.get(second)?.model, "original");
  assert.equal(history.get(second)?.name, "Second");
  assert.match(history.get(second)!.html, /Content-Security-Policy/);
  assert.doesNotMatch(JSON.stringify([...records.values()]), /obsolete|untrusted/);
  await savePelicanHistory([{ ...row(second, 50, "new"), phase: "stopped" }], "new", "medium");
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
  const old = JSON.stringify({ prompt: pelicanPrompt, model: "legacy", effort: "low", rows: [row(first, 100, "legacy")] });
  local.set(legacyKey, old);
  const failure = t.mock.method(db, "transaction", () => { throw Error("Storage unavailable"); });
  await assert.rejects(readPelicanHistory(names), /Storage unavailable/);
  assert.equal(local.get(legacyKey), old);
  failure.mock.restore();
  assert.equal((await readPelicanHistory(names)).get(first)?.model, "legacy");
  assert.equal(local.has(legacyKey), false);
});

const stored = (id: string, start: number) => ({ ...row(id, start), prompt: pelicanPrompt, model: "old", effort: "medium" });
const identity = { applicationGenerationId: "gen", managerInstanceId: "manager" };
function response(rows: unknown[], clearedThrough = {}, target = identity) {
  return Response.json({ code: 0, data: { rows, identity: target, clearedThrough } });
}

test("a saved CSS scene with an SVG reference in a comment stays scriptless without changing the stored row", async t => {
  const { records } = storage(t);
  const text = "<html><style>@keyframes bob{}.wing{animation:bob 1s}</style><body><!-- no <svg> --><div class=wing></div></body></html>";
  const old = { ...stored(first, 10), text };
  records.set(first, old);
  const saved = (await readPelicanHistory(names)).get(first)!;
  assert.equal(saved.phase, "css");
  assert.match(saved.html, /script-src 'none'/);
  assert.equal(saved.text, text);
  assert.equal(records.get(first), old);
  assert.equal(old.phase, "ready");
});

test("old and synced CSS results use the original non-SVG wire format without rewriting history", async t => {
  const { records } = storage(t);
  const text = "<html><style>@keyframes bob{}.wing{animation:bob 1s}</style><body><div class=wing></div></body></html>";
  const old = { ...stored(first, 10), text, phase: "error", reason: "未找到 SVG" };
  records.set(first, old);
  const remote = { ...stored(second, 20), text, phase: "error", reason: "No SVG found" };
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    assert.equal(init.method, undefined);
    return response([old, remote]);
  });
  const results = await syncPelicanHistory(names);
  for (const id of [first, second]) {
    assert.equal(results.get(id)?.phase, "css");
    assert.match(results.get(id)!.html, /script-src 'none'/);
  }
  await savePelicanHistory([{ ...results.get(first)!, end: 60 }], "old", "medium");
  assert.deepEqual(records.get(first), {
    account: first, service: old.service, start: 10, end: 60, phase: "error", reason: old.reason,
    model: "old", effort: "medium", text, prompt: pelicanPrompt, tools: [],
  });
  records.set(second, { ...remote, reason: "Unauthorized" });
  assert.equal((await readPelicanHistory(names)).get(second)?.html, "");
});

test("imports only newer roster results by end, pulls new results and never sends cached markup or names", async t => {
  const { records } = storage(t);
  records.set(first, { ...stored(first, 1), end: 31 });
  records.set(second, stored(second, 5));
  const other = "c".repeat(64);
  records.set(other, stored(other, 20));
  let posts = 0;
  let remote = [stored(first, 15), stored(second, 17)];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/model-services/codex-pelican-history");
    if (init.method === "POST") {
      posts++;
      const headers = new Headers(init.headers);
      assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), "gen");
      assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), "manager");
      const { rows, mode } = JSON.parse(String(init.body));
      assert.equal(mode, "merge");
      assert.deepEqual(rows.map((item: typeof remote[number]) => item.account), [first]);
      assert.doesNotMatch(String(init.body), /obsolete|untrusted|First|Second/);
      remote = [rows[0], remote[1]];
    }
    return response(remote);
  });
  const merged = await syncPelicanHistory(names);
  assert.equal(merged.get(first)?.end, 31);
  assert.equal(merged.get(second)?.end, 27);
  assert.equal(merged.get(second)?.name, "Second");
  assert.match(merged.get(second)!.html, /Content-Security-Policy/);
  assert.equal((await readPelicanHistory(names)).get(second)?.end, 27);
  remote[0] = { ...stored(first, 21), phase: "stopped" };
  assert.equal((await syncPelicanHistory(names)).get(first)?.phase, "ready");
  assert.equal(posts, 1);
});

test("mismatched services and cleared results never upload or reappear", async t => {
  const { records } = storage(t);
  records.set(first, stored(first, 5));
  records.set(second, { ...stored(second, 9), service: row(first, 9).service });
  const manager = t.mock.method(globalThis, "fetch", async () => response([
    { ...stored(first, 30), model: "wrong" }, stored("c".repeat(64), 9),
  ], { [first]: 15 }));
  assert.equal((await syncPelicanHistory(names)).size, 0);
  assert.equal((await readPelicanHistory(names)).size, 0);
  assert.equal(manager.mock.callCount(), 1);
});

test("clear requires an acknowledged scoped removal and never wipes another account", async t => {
  const { records } = storage(t);
  records.set(first, stored(first, 5));
  records.set(second, stored(second, 9));
  let accepted = false;
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    if (init.method !== "POST") return response([stored(first, 5)]);
    assert.deepEqual(JSON.parse(String(init.body)), { mode: "clear", rows: [], ids: [first] });
    return accepted ? response([], { [first]: 15 }) : response([stored(first, 5)]);
  });
  await assert.rejects(clearPelicanHistory([first]));
  assert.equal(records.size, 2);
  accepted = true;
  await clearPelicanHistory([first]);
  assert.deepEqual([...records.keys()], [second]);
});

test("restricted or unavailable histories preserve cached results and never report success", async t => {
  const { records } = storage(t);
  records.set(first, stored(first, 1));
  const issues: string[] = [];
  const manager = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  assert.equal((await syncPelicanHistory(names, issue => issues.push(issue))).get(first)?.end, 11);
  manager.mock.mockImplementation(async (_path: string, init: RequestInit) => init.method === "POST"
    ? new Response(null, { status: 403 }) : response([stored(second, 10)]));
  assert.equal((await syncPelicanHistory(names, issue => issues.push(issue))).get(second)?.end, 20);
  assert.deepEqual(issues, ["manager", "manager"]);
  await assert.rejects(syncPelicanHistory(names), /HTTP_403/);
  await assert.rejects(clearPelicanHistory([first]), /HTTP_403/);
  assert.equal(records.size, 2);
});

test("missing identity or a different Manager receipt cannot confirm a merge", async t => {
  const { records } = storage(t);
  records.set(first, stored(first, 20));
  const manager = t.mock.method(globalThis, "fetch", async () => response([], {}, { ...identity, managerInstanceId: "" }));
  await assert.rejects(syncPelicanHistory(names), /UNCONFIRMED/);
  assert.equal(manager.mock.callCount(), 1);
  manager.mock.mockImplementation(async (_path: string, init: RequestInit) => init.method === "POST"
    ? response([stored(first, 100)], {}, { ...identity, managerInstanceId: "other" }) : response([]));
  await assert.rejects(syncPelicanHistory(names), /UNCONFIRMED/);
  assert.equal((await readPelicanHistory(names)).get(first)?.end, 30);
});

test("splits by encoded bytes, keeps oversized rows local and imports other results", async t => {
  const { records } = storage(t);
  const other = "c".repeat(64);
  for (const id of [first, second, other]) {
    records.set(id, { ...stored(id, 10), phase: "stopped", text: "字".repeat(id === first ? 700000 : 360000) });
  }
  const posted: string[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    if (!init.body) return response([]);
    assert.ok(Buffer.byteLength(String(init.body)) <= 1.8 * 1024 * 1024);
    const {rows} = JSON.parse(String(init.body));
    assert.equal(rows.length, 1);
    posted.push(rows[0].account);
    return response(rows);
  });
  await assert.rejects(syncPelicanHistory(new Map([...names, [other, "Other"]])), /TOO_LARGE/);
  assert.deepEqual(posted, [second, other]);
  assert.equal(records.size, 3);
});
