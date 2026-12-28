import { ApiContractError, apiDigest, freezeApiData, isFrozenApiJsonData, type ApiOperationContract, type ApiOperationDefinition, type ApiOperationInput, type ApiSchema } from "@rabiroute/host-api/manager/apiOperationContract";
import { apiCatalogOpenApi, type ApiCatalogSnapshot, type ApiPublishedOperation } from "@rabiroute/host-api/manager/apiOperationCatalog";
import type { ManagerPluginRouteRegistry } from "@rabiroute/host-api/manager/managerPluginRouteRegistry";
import { apiContractPrecision } from "@rabiroute/host-api/manager/apiContractPrecision";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { PluginSynchronousExecutionTimeoutError, runPluginSynchronousWork } from "@rabiroute/host-api/plugin-kernel/synchronousExecution";
import { prepareApiJsonBody } from "@rabiroute/host-api/manager/apiPreparedJson";
import { apiDiscoveryIndex, prepareApiDiscoveryIndex, apiOperationDescription, apiOperationPage, apiDiscoveryQuality, type ApiOperationFilters } from "./apiDiscoveryIndex.js";

const discoveryUsageHint = "This is an API catalog, not a business resource list. Totals count matching APIs. Read the discovered contract and parameter sources, then invoke that business operation to query its actual resources.";
const shortcutOperations = ["manager.personas.shortcuts.list", "manager.personas.shortcuts.detail", "manager.personas.shortcuts.run", "manager.personas.shortcuts.save"];
const shortcutUsageHint = " For repeatable game, app, or device workflows, first search saved shortcuts (快捷操作) with manager.search and query.scope=shortcuts. Use the task's role when known. Check the definition and target, then reuse a matching shortcut through manager.personas.shortcuts.run. If none fits, carry out the authorized workflow and save the verified reusable steps for that role with manager.personas.shortcuts.save. Read the saved definition back before reporting it reusable.";
const empty = { type: "object", properties: {}, additionalProperties: false } as const;
const identityProperties = {
  applicationGenerationId: { type: "string" }, managerInstanceId: { type: "string" }, pluginGenerationId: { type: "string" },
  catalogRevision: { type: "integer", minimum: 1 }, catalogDigest: { type: "string", pattern: "^sha256:[a-f0-9]{64}$" }
} as const;
const dataSchema: ApiSchema = { type: "object", required: ["schemaVersion", ...Object.keys(identityProperties)],
  properties: { schemaVersion: { const: "2" }, ...identityProperties }, additionalProperties: true };
const successSchema: ApiSchema = { type: "object", required: ["code", "data"], additionalProperties: false,
  properties: { code: { const: 0 }, data: dataSchema } };

function identity(snapshot: ApiCatalogSnapshot) {
  return { schemaVersion: snapshot.schemaVersion, applicationGenerationId: snapshot.applicationGenerationId,
    managerInstanceId: snapshot.managerInstanceId, pluginGenerationId: snapshot.pluginGenerationId,
    catalogRevision: snapshot.catalogRevision, catalogDigest: snapshot.catalogDigest };
}

function catalogUsageHint(snapshot: ApiCatalogSnapshot) {
  const { byId } = apiDiscoveryIndex(snapshot);
  return byId.has("manager.search") && shortcutOperations.every(operationId => byId.has(operationId))
    ? discoveryUsageHint + shortcutUsageHint : discoveryUsageHint;
}

export function projectApiHelp({ contract, contractDigest, owner, binding, access, discovery, discoveryIssues }: ApiPublishedOperation) {
  const fields = typeof contract.request.query === "object" ? contract.request.query.properties as Record<string, { type?: string }> ?? {} : {};
  return {
    id: contract.operationId, method: contract.method, pathTemplate: contract.pathTemplate, description: contract.description,
    contractVersion: contract.contractVersion, contractDigest, owner, contract, ...(binding ? { binding } : {}), ...(access ? { access } : {}),
    ...(discovery ? { discovery } : {}), discoveryQuality: apiDiscoveryQuality(discoveryIssues),
    queryParameters: Object.keys(fields), repeatableQueryParameters: Object.entries(fields).filter(([, schema]) => schema.type === "array").map(([name]) => name),
    limitations: contract.validators.map(rule => rule.description),
    help: { operationId: contract.operationId, method: contract.method, pathTemplate: contract.pathTemplate,
      description: contract.description, request: contract.request, response: contract.responses,
      effects: contract.effects, idempotency: contract.recovery, validators: contract.validators,
      contractLevel: "declared", auditLevel: "runtime-schema", coverage: apiContractPrecision(contract) }
  };
}

function queryValue(input: ApiOperationInput, name: string): string | undefined {
  const value = input.query[name];
  return typeof value === "string" ? value.trim() : undefined;
}

// Cache only the unfiltered body. Headers, authority and cancellation still belong to each request.
const fullHelpBodies = new WeakMap<ApiCatalogSnapshot, object>();
const projectionLabel = "project API operation help batch";
const maxProjectionResumes = 3;
const projectedOperations = new WeakMap<ApiPublishedOperation, ReturnType<typeof projectApiHelp>>();

async function projectOperations(snapshot: ApiCatalogSnapshot, operations: readonly ApiPublishedOperation[], signal?: AbortSignal) {
  const owned = isFrozenApiJsonData(snapshot);
  const projected: ReturnType<typeof projectApiHelp>[] = [];
  let resumes = 0;
  while (projected.length < operations.length) {
    await yieldToEventLoop(undefined, { signal });
    const batchStart = projected.length;
    try {
      runPluginSynchronousWork(() => {
        const started = performance.now();
        for (let count = 0; count < 256 && projected.length < operations.length; count++) {
          signal?.throwIfAborted();
          const operation = operations[projected.length]!;
          let result = owned ? projectedOperations.get(operation) : undefined;
          if (!result) {
            result = projectApiHelp(operation);
            if (owned) projectedOperations.set(operation, freezeApiData(result));
          }
          projected.push(result);
          if (performance.now() - started >= 5) break;
        }
      }, projectionLabel);
    } catch (error) {
      signal?.throwIfAborted();
      // Only resume a pure projection of host-owned, deeply immutable JSON. An
      // interrupted item never advances the offset until its whole result is appended.
      if (!owned || !(error instanceof PluginSynchronousExecutionTimeoutError) || error.operation !== projectionLabel
        || projected.length === batchStart || resumes >= maxProjectionResumes) throw error;
      resumes++;
    }
  }
  return projected;
}

async function activeSnapshot(registry: ManagerPluginRouteRegistry, signal?: AbortSignal) {
  await yieldToEventLoop(undefined, { signal });
  return runPluginSynchronousWork(() => registry.catalogSnapshot(), "read API discovery snapshot");
}

function readPage(input: ApiOperationInput, snapshot: ApiCatalogSnapshot) {
  const filters = { operationId: queryValue(input, "operationId"), path: queryValue(input, "path"), method: queryValue(input, "method")?.toUpperCase() };
  const operations = snapshot.operations.filter(({ contract }) => (!filters.operationId || contract.operationId === filters.operationId || contract.aliases?.includes(filters.operationId))
    && (!filters.path || contract.pathTemplate === filters.path) && (!filters.method || contract.method === filters.method || contract.method === "*"));
  if (filters.operationId && !operations.length) throw new ApiContractError(404, "AGENT_HELP_NOT_FOUND", "operationId", "manager.api.help");
  const cursor = queryValue(input, "cursor");
  const filterDigest = apiDigest(Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)));
  let offset = 0;
  if (cursor) {
    let page: Record<string, unknown>;
    try { page = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
    catch { throw new ApiContractError(400, "API_CATALOG_CURSOR_INVALID", "cursor", "manager.api.help"); }
    if (!page || typeof page !== "object" || Array.isArray(page)) {
      throw new ApiContractError(400, "API_CATALOG_CURSOR_INVALID", "cursor", "manager.api.help");
    }
    if (page.manager !== snapshot.managerInstanceId || page.revision !== snapshot.catalogRevision || page.digest !== snapshot.catalogDigest || page.filters !== filterDigest) {
      throw new ApiContractError(409, "API_CATALOG_SNAPSHOT_CHANGED", "cursor", "manager.api.help");
    }
    if (!Number.isSafeInteger(page.offset) || Number(page.offset) < 0 || Number(page.offset) > operations.length) throw new ApiContractError(400, "API_CATALOG_CURSOR_INVALID", "cursor", "manager.api.help");
    offset = Number(page.offset);
  }
  const limit = queryValue(input, "limit");
  const end = limit ? Math.min(offset + Number(limit), operations.length) : operations.length;
  const nextCursor = end < operations.length ? Buffer.from(JSON.stringify({ manager: snapshot.managerInstanceId,
    revision: snapshot.catalogRevision, digest: snapshot.catalogDigest, filters: filterDigest, offset: end })).toString("base64url") : "";
  return { operations: operations.slice(offset, end), count: end - offset, total: operations.length, nextCursor };
}

function cacheHeaders(etag: string) {
  return { etag, "cache-control": "private, no-cache", vary: "authorization, x-rabiroute-agent-id" };
}

function response(input: ApiOperationInput, snapshot: ApiCatalogSnapshot, body: unknown) {
  const etag = `"${apiDigest({ snapshot: snapshot.etag, path: input.url.pathname, query: input.url.search }).slice(7)}"`;
  const condition = String(input.request.headers["if-none-match"] ?? "");
  if (condition.split(",").some(value => value.trim() === etag || value.trim() === "*")) return { status: 304, headers: cacheHeaders(etag) };
  return { status: 200, headers: cacheHeaders(etag), body };
}

const querySchema = { type: "object", additionalProperties: false, properties: {
  operationId: { type: "string", pattern: "\\S", maxLength: 4096 }, path: { type: "string", pattern: "\\S", maxLength: 4096 },
  method: { type: "string", maxLength: 64, pattern: "^\\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+\\s*$" },
  cursor: { type: "string", minLength: 1, maxLength: 4096 }, limit: { type: "string", pattern: "^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$" }
} } as const;

const operationListQuerySchema = { type: "object", additionalProperties: false, properties: {
  category: { type: "string", maxLength: 512 }, query: { type: "string", maxLength: 4096 },
  provider: { type: "string", maxLength: 512 }, owner: { type: "string", maxLength: 512 },
  method: querySchema.properties.method, pathPrefix: { type: "string", maxLength: 4096 },
  match: { enum: ["any", "all"] },
  cursor: querySchema.properties.cursor, limit: querySchema.properties.limit
} } as const;
const describeQuerySchema = { type: "object", additionalProperties: false, properties: {
  view: { enum: ["input", "result", "full"] },
  action: { type: "string", minLength: 1, maxLength: 160, description: "Exact action for view=input, for example screen.capture or open." },
  targetKind: { type: "string", minLength: 1, maxLength: 80, description: "Target kind for view=input, for example computer." }
} } as const;

export function createApiDiscoveryOperations(registry: ManagerPluginRouteRegistry): readonly ApiOperationDefinition[] {
  const define = (operationId: string, pathTemplate: string, description: string, query: ApiSchema, schema: ApiSchema,
    handler: ApiOperationDefinition["handler"], pathSchema: ApiSchema = empty): ApiOperationDefinition => ({
    discovery: { title: description, category: { id: "runtime", title: "插件与运行" }, tags: ["discovery", "接口发现"] },
    contract: { operationId, contractVersion: "1.0.0", method: "GET", pathTemplate, description, exposure: "public", transport: "http",
      ...(operationId === "manager.api.operations.list" ? { searchable: { scope: "operations", legend: "活动接口合同与真实调用入口 / registered operation contracts", kinds: ["operation"] } } : {}),
      ...(pathTemplate === "/api/agent/help" ? { aliases: [`agent:GET:${pathTemplate}`] } : {}),
      request: { path: pathSchema, query, headers: { type: "object", properties: { "if-none-match": { type: "string" } }, additionalProperties: true }, body: { kind: "none" } },
      responses: { "200": { mediaType: "application/json", schema }, "304": { mediaType: "application/json", schema: false } },
      effects: { mode: "read", description: "Reads the active API contract snapshot without executing business operations." },
      recovery: { strategy: "repeatable-read", description: "Refresh the snapshot after generation changes or expired pagination cursors." }, validators: []
    } satisfies ApiOperationContract, handler
  });
  return [
    define("manager.api.categories.list", "/api/agent/categories", "List API business categories and active operation counts.", empty, successSchema, async input => {
      const snapshot = await activeSnapshot(registry, input.signal);
      const conditional = response(input, snapshot, undefined);
      if (conditional.status === 304) return conditional;
      await prepareApiDiscoveryIndex(snapshot, input.signal);
      const categories = runPluginSynchronousWork(() => apiDiscoveryIndex(snapshot).categories, "read API discovery categories");
      return { ...conditional, body: { code: 0, data: { ...identity(snapshot), resultScope: "api-categories", usageHint: catalogUsageHint(snapshot), categories } } };
    }),
    define("manager.api.operations.list", "/api/agent/operations", "Search lightweight API summaries globally or within a business category.", operationListQuerySchema, successSchema, async input => {
      const snapshot = await activeSnapshot(registry, input.signal);
      const conditional = response(input, snapshot, undefined);
      if (conditional.status === 304) return conditional;
      await prepareApiDiscoveryIndex(snapshot, input.signal);
      const filters: Record<string, string> = {};
      for (const key of ["category", "query", "provider", "owner", "method", "pathPrefix", "match"] as const) {
        const value = queryValue(input, key);
        if (value) filters[key] = key === "method" ? value.toUpperCase() : value;
      }
      const page = runPluginSynchronousWork(() => apiOperationPage(snapshot, filters as ApiOperationFilters,
        Number(queryValue(input, "limit") ?? 20), queryValue(input, "cursor")), "read API discovery summary page");
      return { ...conditional, body: { code: 0, data: { ...identity(snapshot), resultScope: "api-operations", usageHint: catalogUsageHint(snapshot), ...page } } };
    }),
    define("manager.api.operations.describe", "/api/agent/operations/:operationId", "Describe one API operation's input, result or full executable contract.", describeQuerySchema, successSchema, async input => {
      const snapshot = await activeSnapshot(registry, input.signal);
      const conditional = response(input, snapshot, undefined);
      if (conditional.status === 304) return conditional;
      await prepareApiDiscoveryIndex(snapshot, input.signal);
      const operation = runPluginSynchronousWork(() => apiOperationDescription(snapshot, input.path.operationId!,
        (queryValue(input, "view") ?? "full") as "input" | "result" | "full", {
          action: queryValue(input, "action"), targetKind: queryValue(input, "targetKind")
        }), "read one API operation description");
      const body = await prepareApiJsonBody({ code: 0, data: { ...identity(snapshot), resultScope: "api-operation-description", usageHint: catalogUsageHint(snapshot), operation } }, operation, input.signal);
      return { ...conditional, body };
    }, { type: "object", required: ["operationId"], properties: { operationId: { type: "string", minLength: 1 } }, additionalProperties: false }),
    define("manager.api.help", "/api/agent/help", "Discover operations from the active route and contract snapshot.", querySchema, successSchema, async input => {
      const snapshot = await activeSnapshot(registry, input.signal);
      const full = Object.keys(input.query).length === 0;
      const page = full
        ? { operations: snapshot.operations, count: snapshot.operations.length, total: snapshot.operations.length, nextCursor: "" }
        : runPluginSynchronousWork(() => readPage(input, snapshot), "select API help page");
      const conditional = response(input, snapshot, undefined);
      if (conditional.status === 304) return conditional;
      input.signal?.throwIfAborted();
      const cacheable = full && isFrozenApiJsonData(snapshot);
      const cached = cacheable ? fullHelpBodies.get(snapshot) : undefined;
      if (cached) return { ...conditional, body: cached };
      const operations = await projectOperations(snapshot, page.operations, input.signal);
      const body = await prepareApiJsonBody({ code: 0, data: { ...identity(snapshot), ...page, operations, coverage: snapshot.coverage,
        listeners: snapshot.listeners,
        refreshRule: "Invalidate on api.catalog.changed and re-read on event reconnect or identity changes.",
        errorRule: "Preserve original write keys and inspect receipts before any retry." } }, operations, input.signal);
      input.signal?.throwIfAborted();
      if (cacheable) fullHelpBodies.set(snapshot, body);
      return { ...conditional, body };
    }),
    define("manager.api.capabilities", "/api/lan-agent/capabilities", "Discover public operations without a second remote permission list.", empty,
      { type: "object", required: ["code", "schemaVersion", ...Object.keys(identityProperties), "operations", "coverage", "resources"],
        properties: { code: { const: 0 }, schemaVersion: { const: "2" }, ...identityProperties,
          operations: { type: "array", items: { type: "object" } }, coverage: { type: "object" }, resources: { type: "string" } }, additionalProperties: true }, async input => {
        const snapshot = await activeSnapshot(registry, input.signal);
        const conditional = response(input, snapshot, undefined);
        if (conditional.status === 304) return conditional;
        const operations = await projectOperations(snapshot, snapshot.operations, input.signal);
        const body = await prepareApiJsonBody({ code: 0, ...identity(snapshot), operations, listeners: snapshot.listeners, coverage: snapshot.coverage,
          resources: "/api/lan-agent/resources", help: { refreshRule: "Refresh on api.catalog.changed, reconnect, or Manager identity changes." } }, operations, input.signal);
        return { ...conditional, body };
      }),
    define("manager.api.openapi", "/api/agent/openapi", "Export OpenAPI from the same executable contracts used for dispatch and validation.", empty,
      { type: "object", required: ["openapi", "info", "paths", "x-rabiroute-snapshot", "x-rabiroute-coverage"],
        properties: { openapi: { const: "3.1.0" }, info: { type: "object" }, paths: { type: "object" },
          "x-rabiroute-snapshot": { type: "object" }, "x-rabiroute-coverage": { type: "object" } }, additionalProperties: true }, async input => {
        const snapshot = await activeSnapshot(registry, input.signal);
        const conditional = response(input, snapshot, undefined);
        if (conditional.status === 304) return conditional;
        const document = await apiCatalogOpenApi(snapshot, input.signal);
        const external = document["x-rabiroute-external-listeners"] as readonly { paths: Readonly<Record<string, unknown>> }[];
        const body = await prepareApiJsonBody(document, document.paths as Readonly<Record<string, unknown>>, input.signal, external.map(listener => listener.paths));
        return { ...conditional, body };
      })
  ];
}
