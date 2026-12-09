import path from "node:path";
import { definePlugin } from "@rabiroute/plugin-sdk";
import { createLocalEmbedder, parseSemanticConfig } from "./src/ollama.mjs";
import { createMemorySearch } from "./src/memorySearch.mjs";

export function createSemanticStatusOperation(search) {
  const empty = { type: "object", additionalProperties: false };
  return {
    contract: {
      operationId: "manager.semantic-knowledge.status", contractVersion: "1.0.0", method: "GET",
      pathTemplate: "/api/search/semantic-status", exposure: "public", transport: "http",
      description: "Read the optional local semantic memory index status.",
      ...(search ? { searchable: { scope: "knowledge", legend: "角色计划、近期记忆与沉淀记忆 / plans and memories", kinds: ["plan", "recent", "consolidated"] } } : {}),
      request: { path: empty, query: empty, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": { mediaType: "application/json", schema: { type: "object", required: ["code", "data"],
        properties: { code: { const: 0 }, data: { type: "object", required: ["enabled", "readyRoles", "indexedMemories", "refreshing", "lastError"], properties: {
          enabled: { type: "boolean" }, model: { type: ["string", "null"] }, readyRoles: { type: "integer" }, indexedMemories: { type: "integer" },
          refreshing: { type: "boolean" }, lastError: { type: ["string", "null"] },
        } } } } } },
      effects: { mode: "diagnostic-read", description: "Read aggregate semantic index readiness without retrieving memory text or starting the model." },
      recovery: { strategy: "repeatable-read", description: "Check the configured local model and its index readiness. Existing text search remains available." },
      validators: [],
    },
    discovery: { title: "查询语义知识搜索状态", summary: "查看本地模型及记忆索引是否就绪。", category: { id: "knowledge", title: "记忆与计划" }, tags: ["语义搜索", "Embedding", "模型状态"] },
    ...(search ? { searchLanes: ({ roles }) => search.lanes(roles) } : {}),
    handler: () => ({ status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: {
      enabled: Boolean(search), ...(search?.status() ?? { model: null, readyRoles: 0, indexedMemories: 0, refreshing: false, lastError: null }),
    } } }),
  };
}

export const activate = definePlugin({
  async activate(context) {
    const config = parseSemanticConfig(context.config);
    const api = context.services.require("host.manager.operations@1");
    const persona = context.services.require("host.manager.persona@2");
    const owner = {
      roles: () => persona.routeCatalogPersonas().filter(role => path.resolve(role.rolesRoot) === path.resolve(persona.rolesRoot))
        .map(({ roleId }) => ({ roleId, directory: persona.roleDirForApi(roleId) })),
      index: (roleId, directory) => path.resolve(persona.roleDirForApi(roleId)) === path.resolve(directory)
        ? persona.knowledgeSearchService?.ensure(roleId, directory) : undefined,
    };
    const search = config.model ? createMemorySearch({ owner, embedder: createLocalEmbedder(config), config }) : undefined;
    context.services.provide("manager.semantic-knowledge@1", Object.freeze({ instanceId: context.identity.instanceId }));
    if (search) context.effects.adopt(() => search.close(), "close semantic index owner");
    context.effects.add(async () => {
      const registration = await api.registerOperationsAsync([createSemanticStatusOperation(search)], context.lifecycle.signal);
      return () => registration.dispose();
    }, "register semantic memory reader");
    if (search) context.publication.add({ publish() {}, rollback() {}, async afterPublish({ previousRetirement, signal }) {
      await previousRetirement;
      signal.throwIfAborted();
      void search.refreshNow();
    } }, "warm semantic indexes after publication");
  },
}).activate;
