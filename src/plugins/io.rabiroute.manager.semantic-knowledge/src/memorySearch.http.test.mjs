import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { activate, createSemanticStatusOperation } from "../manager.mjs";
import { createMemorySearch } from "./memorySearch.mjs";
import { RoleKnowledgeSearchIndex } from "../../../roleKnowledgeSearch.ts";
import { ManagerPluginRouteRegistry, createManagerApiOperationsService } from "../../../manager/managerPluginRouteRegistry.ts";
import { createUnifiedSearchOperation } from "../../../manager/unifiedSearchOperations.ts";
import { createPersonaKnowledgeOperations } from "../../io.rabiroute.manager.persona/src/manager/personaKnowledgeOperations.ts";
import { GenerationRuntime } from "../../../plugin-kernel/generationRuntime.ts";

export async function createSearchFixture({ memories, embedder, minSimilarity = 0.55, roleIds }) {
  const roles = [{ roleId: "demo" }, { roleId: "other" }];
  const indexes = new Map();
  const roleDirectory = id => resolve("fixture", id);
  for (const { roleId } of roles) {
    const index = new RoleKnowledgeSearchIndex(roleId);
    for (const record of memories.filter(record => (record.roleId ?? "demo") === roleId)) {
      index.upsert({ kind: "recent", item: { keywords: [], focus: "", updatedAt: "2026-01-01", ...record } });
    }
    index.ready = true;
    indexes.set(roleId, index);
  }
  const knowledge = { ensure: id => indexes.get(id), status: () => ({ errors: 0 }) };
  const owner = { roles: () => roles.map(({ roleId }) => ({ roleId, directory: roleDirectory(roleId) })), index: roleId => indexes.get(roleId) };
  const context = { roles: () => roles, roleDirectory, knowledge };
  const registry = new ManagerPluginRouteRegistry();
  const searchRegistration = registry.registerOperations("fixture-search", [createUnifiedSearchOperation(registry, context)]);
  const knowledgeRegistration = registry.registerOperations("fixture-knowledge", createPersonaKnowledgeOperations({ service: knowledge, roleDirectory }));
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url, "http://localhost"), response)) response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  let semantic, registration, activation = 0;
  async function disable() {
    await semantic?.close();
    await registration?.dispose();
    semantic = registration = undefined;
  }
  return {
    base, indexes,
    async enable(threshold = minSimilarity, queryPrefix = "") {
      semantic = createMemorySearch({ owner, embedder, config: { minSimilarity: threshold, queryPrefix, roleIds, model: "qa-model" } });
      // An unmanaged fixture has no plugin activation ID. Give each owner distinct catalog identity.
      registration = registry.registerOperations(`fixture-semantic:${++activation}`, [createSemanticStatusOperation(semantic)]);
      await semantic.refreshNow();
      return semantic.status();
    },
    disable,
    async read(q, extra = {}) {
      const params = new URLSearchParams({ scope: "knowledge", agent: "demo", q, limit: "10", ...extra });
      const response = await fetch(`${base}/api/search?${params}`);
      const result = await response.json();
      return { status: response.status, ...result };
    },
    async close() {
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      await disable();
      await knowledgeRegistration.dispose();
      await searchRegistration.dispose();
    },
  };
}

test("the unified HTTP path merges semantic search, preserves scope and restores lexical behavior on unload", async t => {
  let error, queries = 0;
  const embedder = { digest: async () => "v1", async encode(inputs) {
    if (inputs.some(value => !value.includes("\n"))) queries++;
    if (error) throw error;
    return inputs.map(value => Float32Array.from(value.includes("送达") ? [0.8, 0.6] : [1, 0]));
  } };
  const memories = [
    { id: "message-receipt", title: "投递状态待确认", content: "核对原回执，保持当前任务。" },
    { id: "message-audit", title: "送达账本读取", content: "核对原始平台记录。" },
    { id: "already-match", title: "一直没动静", content: "查看记录。" },
    { id: "private-other", roleId: "other", title: "另一角色的记录", content: "需要独立归属。" },
  ];
  const api = await createSearchFixture({ memories, embedder });
  t.after(() => api.close());
  const q = "发出去一直没动静，要再发一遍吗？";
  const lexical = await api.read(q);
  assert.equal(lexical.status, 200);
  assert.deepEqual(lexical.data.items.map(item => item.origin.recordId), ["already-match"]);
  assert.equal((await api.enable()).indexedMemories, 4);
  const semantic = await api.read(q);
  assert.equal(semantic.status, 200);
  assert.deepEqual(semantic.data.items.map(item => item.origin.recordId), ["already-match", "message-receipt", "message-audit"]);
  assert.ok(semantic.data.items.every(item => item.agent === "demo" && item.semanticRank === undefined && item.confidence === null));
  assert.equal(semantic.data.items[1].handle.detailUrl, "/api/roles/demo/memory/recent/message-receipt");
  const beforeExact = queries;
  assert.equal((await api.read("message-receipt")).data.items[0].origin.recordId, "message-receipt");
  assert.equal(queries, beforeExact);

  const page = await api.read(q, { limit: "1" });
  const ids = [page.data.items[0].origin.recordId];
  let cursor = page.data.nextCursor;
  while (cursor) {
    const next = await api.read(q, { limit: "1", cursor });
    assert.equal(next.status, 200);
    ids.push(next.data.items[0].origin.recordId);
    cursor = next.data.nextCursor;
  }
  assert.equal(new Set(ids).size, 3);

  error = Object.assign(new Error("offline"), { code: "SEMANTIC_PROVIDER_UNAVAILABLE" });
  const fallback = await api.read(q);
  assert.deepEqual(fallback.data.items.map(item => item.origin.recordId), ["already-match"]);
  assert.equal(fallback.data.coverage.state, "partial");
  assert.ok(fallback.data.coverage.sources[0].coverage.some(entry => entry.gaps.some(gap => gap.code === error.code)));
  await api.disable();
  assert.deepEqual((await api.read(q)).data.items.map(item => item.origin.recordId), ["already-match"]);
  assert.equal((await fetch(api.base + "/api/search/semantic-status")).status, 404);
  error = undefined;
  await api.enable();
  assert.deepEqual((await api.read(q)).data.items.map(item => item.origin.recordId), ["already-match", "message-receipt", "message-audit"]);
});

test("Manager plugin lifecycle publishes the configured reader and withdraws it on retirement", async t => {
  let runtime;
  const registry = new ManagerPluginRouteRegistry(() => new Set(runtime.current().records
    .filter(record => record.status === "active").map(record => record.identity.activationId)));
  const manifest = JSON.parse(await readFile(new URL("../rabi.plugin.json", import.meta.url), "utf8"));
  const root = resolve("fixture");
  const index = new RoleKnowledgeSearchIndex("demo");
  index.upsert({ kind: "recent", item: { id: "fixture-entry", title: "匹配测试", content: "测试内容", focus: "", keywords: [], updatedAt: "2026-01-01" } });
  index.ready = true;
  const api = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/api/tags") return response.end(JSON.stringify({ models: [{ name: "fixture-model:latest", digest: "a" }] }));
    if (url.pathname === "/api/embed") {
      const parts = [];
      for await (const part of request) parts.push(part);
      const { input } = JSON.parse(Buffer.concat(parts));
      return response.end(JSON.stringify({ embeddings: input.map(() => [1, 0]) }));
    }
    if (!registry.handle(request, url, response)) response.writeHead(404).end();
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const base = `http://127.0.0.1:${api.address().port}`;
  runtime = new GenerationRuntime({ host: "manager", executor: { prepare: async () => ({ activate }) }, hostServices: [
    { capability: "host.manager.operations@1", value: createManagerApiOperationsService(registry) },
    { capability: "manager.persona@1", value: {} },
    { capability: "host.manager.persona@2", value: { rolesRoot: root, routeCatalogPersonas: () => [{ roleId: "demo", rolesRoot: root }],
      roleDirForApi: id => resolve(root, id), knowledgeSearchService: { ensure: () => index } } },
  ] });
  t.after(async () => {
    await runtime.dispose();
    api.closeAllConnections();
    await new Promise(done => api.close(done));
  });
  const candidate = (revision, config) => ({ instanceId: "manager:semantic-knowledge", revision, manifest, config,
    entry: { execution: "in_process", path: "virtual.mjs" } });
  const read = () => fetch(base + "/api/search/semantic-status").then(response => response.json());
  await runtime.switch([candidate("disabled", {})]);
  assert.equal((await read()).data.enabled, false);
  assert.equal(registry.catalogSnapshot().searchSources.length, 0);

  await runtime.switch([candidate("enabled", { model: "fixture-model", endpoint: base })]);
  let status;
  for (let attempt = 0; attempt < 50; attempt++) {
    ({ data: status } = await read());
    if (status.indexedMemories === 1) break;
    await delay(20);
  }
  assert.equal(status.enabled, true);
  assert.equal(status.indexedMemories, 1);
  assert.equal(registry.catalogSnapshot().searchSources[0].scope, "knowledge");
  await runtime.switch([]);
  assert.equal(registry.catalogSnapshot().searchSources.length, 0);
  assert.equal((await fetch(base + "/api/search/semantic-status")).status, 404);
});
