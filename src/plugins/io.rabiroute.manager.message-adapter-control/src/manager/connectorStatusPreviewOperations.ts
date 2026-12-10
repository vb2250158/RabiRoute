import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { connectorPreviewPath, reusableConnectorStatuses, type ConnectorStatusPreviews } from "../connectorStatusPreview.js";

type CacheFile = { schemaVersion: 1; routes: [string, ConnectorStatusPreviews][] };

const statusesSchema = {
  type: "object",
  additionalProperties: { enum: reusableConnectorStatuses }
} as const;

export function createConnectorStatusPreviewOperations(rootDir: string): readonly ApiOperationDefinition[] {
  const file = join(rootDir, "data", ".runtime", "connector-status-previews.json");

  function readRoutes(): Map<string, ConnectorStatusPreviews> {
    try {
      const cache = JSON.parse(readFileSync(file, "utf8")) as CacheFile;
      if (cache.schemaVersion === 1 && Array.isArray(cache.routes)) return new Map(cache.routes);
    } catch { /* Missing or corrupt display snapshots can be rebuilt by the next successful refresh. */ }
    return new Map();
  }

  return (["GET", "PATCH"] as const).map((method): ApiOperationDefinition => ({
    contract: {
      operationId: `manager.message-adapters.connector-preview.${method === "GET" ? "read" : "update"}`,
      contractVersion: "1.0.0",
      method,
      pathTemplate: connectorPreviewPath,
      exposure: "public",
      transport: "http",
      description: method === "GET" ? "Read the last connector card statuses from disk." : "Merge newly observed connector card statuses into the display cache.",
      request: {
        path: { type: "object" },
        query: {
          type: "object", required: ["routeId", "view"], additionalProperties: false,
          properties: { routeId: { type: "string", minLength: 1, maxLength: 256 }, view: { enum: ["role", "route"] } }
        },
        headers: { type: "object" },
        body: method === "GET" ? { kind: "none" } : { kind: "json", maxBytes: 16 * 1024, schema: statusesSchema }
      },
      responses: { "200": { mediaType: "application/json", schema: statusesSchema } },
      effects: { mode: method === "GET" ? "read" : "write", description: "Access display-only status labels. Connector configuration and live probes retain their existing owners." },
      recovery: { strategy: "rebuild-from-observations", description: "Missing snapshots are empty. New observations replace the status of the matching card." },
      validators: [{ id: "connector-preview-status", description: "Only stable card status labels are stored, scoped by Route and view." }]
    },
    handler: input => {
      const key = JSON.stringify([input.query.routeId, input.query.view]);
      const routes = readRoutes();
      const previous = routes.get(key) ?? {};
      if (method === "GET") return { status: 200, body: previous };
      const updated = new Map(Object.entries(previous));
      for (const [card, status] of Object.entries(input.body as ConnectorStatusPreviews)) {
        updated.delete(card);
        updated.set(card, status);
      }
      const statuses = Object.fromEntries([...updated].slice(-128));
      routes.delete(key);
      routes.set(key, statuses);
      const cache: CacheFile = { schemaVersion: 1, routes: [...routes].slice(-32) };
      atomicWriteFileSync(file, JSON.stringify(cache), { mode: 0o600, maxRenameAttempts: 2 });
      return { status: 200, body: statuses };
    }
  }));
}
