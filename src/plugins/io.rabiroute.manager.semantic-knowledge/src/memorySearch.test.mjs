import assert from "node:assert/strict";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import test from "node:test";
import { createLocalEmbedder, parseSemanticConfig } from "./ollama.mjs";
import { createMemorySearch } from "./memorySearch.mjs";

const text = "发出去一直没动静，要再发一遍吗？";
const item = (id, title) => ({ id, kind: "recent", title, focus: "", excerpt: title,
  detailUrl: `/api/roles/one/memory/recent/${id}`, updatedAt: "2026-01-01T00:00:00Z", searchEvidence: { state: "unknown" } });

async function fixture(t) {
  const calls = [];
  let digest = "a", nextDigest, slow = false, failed = false;
  const known = item("delivery-receipt", "投递结果待确认时核对原回执");
  const additional = item("delivery-attempt", "保留仍未送达的消息");
  const other = item("sound", "音色求解");
  const exact = item("record-11", "原文包含发出去一直没动静");
  const indexes = new Map();
  const roles = [{ roleId: "one", directory: "one" }, { roleId: "two", directory: "two" }];
  for (const role of roles) {
    const state = { version: 1, records: role.roleId === "one" ? [known, other, exact, additional] : [known] };
    state.index = { ready: true, status: () => ({ version: state.version }), candidates: ({ query }) => ({
      version: state.version, items: state.records.filter(record => !query || record === exact || query === record.id),
    }) };
    indexes.set(role.roleId, state);
  }
  const server = http.createServer(async (request, response) => {
    if (request.url === "/api/tags") {
      response.end(JSON.stringify({ models: [{ name: "my-model:latest", digest }] }));
      return;
    }
    assert.equal(request.url, "/api/embed");
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    calls.push(body);
    if (slow) await delay(500);
    if (failed) { response.writeHead(503).end(); return; }
    if (nextDigest) { digest = nextDigest; nextDigest = undefined; }
    response.end(JSON.stringify({ embeddings: body.input.map(value => value.includes("音色") ? [0, 1] : value.includes("未送达") ? [0.8, 0.6] : [1, 0]) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = parseSemanticConfig({ model: "my-model", endpoint: `http://127.0.0.1:${server.address().port}` });
  const search = createMemorySearch({ owner: { roles: () => roles, index: roleId => indexes.get(roleId)?.index },
    embedder: createLocalEmbedder(config), config });
  t.after(async () => { await search.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await search.refreshNow();
  const query = (q = text, extra) => ({ q, sort: "relevance", kinds: [], mode: "keywords", match: "any", ...extra });
  const read = (lane, request = query()) => lane.read({ query: request, signal: new AbortController().signal, deadlineAt: performance.now() + 1500 });
  return { search, roles, read, query, calls, indexes, slow: value => { slow = value; }, fail: value => { failed = value; }, swap: value => { nextDigest = value; } };
}

test("parallel role lanes encode the question once, skip lexical hits and keep source identifiers", async t => {
  const f = await fixture(t);
  const before = f.calls.length;
  const request = f.query();
  const [first, second] = await Promise.all(f.search.lanes(f.roles).map(lane => f.read(lane, request)));
  assert.deepEqual(first.items.map(item => item.origin.recordId), ["delivery-receipt", "delivery-attempt"]);
  assert.deepEqual(first.items.map(item => item.semanticRank), [1, 2]);
  assert.equal(second.items[0].agent, "two");
  assert.equal(f.calls.length, before + 1);
  assert.deepEqual(f.calls.at(-1).input, [text]);
  assert.equal(first.items[0].detailUrl, "/api/roles/one/memory/recent/delivery-receipt");
  for (const request of [f.query("delivery-receipt"), f.query("12345678-1234-4abc-9abc-1234567890ab"), f.query("linked:sha256:abc"), f.query(text, { match: "all" }), f.query(text, { sort: "recent" })]) {
    assert.deepEqual((await f.read(f.search.lanes(f.roles)[0], request)).items, []);
  }
  assert.equal(f.calls.length, before + 1);
});

test("deletion and updates invalidate old results; unchanged vectors survive an incremental refresh", async t => {
  const f = await fixture(t);
  const lane = f.search.lanes(f.roles)[0];
  const state = f.indexes.get("one");
  state.records = [state.records[1], item("new", "核实消息送达记录")];
  state.version++;
  assert.equal((await f.read(lane)).gaps[0].code, "SEMANTIC_INDEX_WARMING");
  const before = f.calls.length;
  await f.search.refreshNow();
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls.at(-1).input.length, 1);
  assert.deepEqual((await f.read(lane)).items.map(item => item.origin.recordId), ["new"]);
});

test("a replaced model invalidates the result; a slow provider yields a bounded coverage gap", async t => {
  const f = await fixture(t);
  const lane = f.search.lanes(f.roles)[0];
  f.swap("b");
  assert.equal((await f.read(lane)).gaps[0].code, "SEMANTIC_MODEL_CHANGED");
  await f.search.refreshNow();
  assert.match((await f.read(lane)).version, /semantic:b:/);
  f.slow(true);
  assert.equal((await f.read(lane)).gaps[0].code, "SEMANTIC_QUERY_TIMEOUT");
  f.slow(false);
  f.fail(true);
  assert.equal((await f.read(lane)).gaps[0].code, "SEMANTIC_PROVIDER_UNAVAILABLE");
});

test("configuration limits model traffic to an explicitly selected loopback origin", () => {
  assert.equal(parseSemanticConfig({ model: "bge-m3" }).model, "bge-m3:latest");
  assert.throws(() => parseSemanticConfig({ endpoint: "https://external.invalid" }), /loopback/);
  assert.throws(() => parseSemanticConfig({ endpoint: "http://127.0.0.1:11434/service" }), /loopback/);
});
