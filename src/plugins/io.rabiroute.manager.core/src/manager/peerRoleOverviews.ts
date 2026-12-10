import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import type { GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { routeFlow, type RouteFlow } from "./roleRouteFlow.js";

export type PeerRoleRoute = { roleId: string; flow: RouteFlow };
export type PeerRoleOverview = { routes: PeerRoleRoute[]; fetchedAt: number; stale: boolean };
type Snapshot = Omit<PeerRoleOverview, "stale">;
type CacheFile = { schemaVersion: 1; snapshots: Record<string, Snapshot> };
type Peer = { deviceId: string; trusted: boolean; online: boolean };
type Source = {
  scope: string;
  peer: Peer;
  readRoutes(signal: AbortSignal): Promise<unknown>;
  assertCurrent(): Promise<void>;
};

const freshForMs = 60_000;
const keepForMs = 24 * 60 * 60_000;
const maxCacheBytes = 512 * 1024;
const routeLimit = 500;

/** A failed or malformed peer response can never replace a saved preview. */
export function projectPeerRoleRoutes(value: unknown): PeerRoleRoute[] {
  const gateways = (value as { data?: { config?: { gateways?: unknown } } } | null)?.data?.config?.gateways;
  if (!Array.isArray(gateways)) throw new Error("Remote route configuration is unavailable.");
  const result: PeerRoleRoute[] = [];
  for (const route of gateways as GatewayDefinition[]) {
    if (typeof route?.id !== "string" || !route.id || typeof route.agentRoleId !== "string" || !route.agentRoleId || route.agentRoleDeviceId) continue;
    try { result.push({ roleId: route.agentRoleId, flow: routeFlow(route) }); }
    catch { /* One malformed route does not hide another role's routes. */ }
    if (result.length >= routeLimit) break;
  }
  return result;
}

function retained(snapshot: Snapshot, now: number): boolean {
  return Number.isFinite(snapshot?.fetchedAt) && snapshot.fetchedAt <= now
    && now - snapshot.fetchedAt < keepForMs && Array.isArray(snapshot.routes) && snapshot.routes.length <= routeLimit;
}

export class PeerRoleOverviewCache {
  private readonly flights = new Map<string, Promise<Snapshot>>();
  private writes = Promise.resolve();

  constructor(private readonly file: string, private readonly lifecycle: AbortSignal) {}

  private async readFile(): Promise<CacheFile["snapshots"]> {
    try {
      const handle = await fs.open(this.file, "r");
      try {
        if ((await handle.stat()).size > maxCacheBytes) return {};
        const content = JSON.parse(await handle.readFile("utf8")) as CacheFile;
        return content?.schemaVersion === 1 && content.snapshots ? content.snapshots : {};
      } finally { await handle.close(); }
    } catch { return {}; }
  }

  private save(key: string, snapshot: Snapshot | null, source: Source): Promise<void> {
    const write = this.writes.then(async () => {
      this.lifecycle.throwIfAborted();
      await source.assertCurrent();
      const previous = await this.readFile();
      const snapshots: CacheFile["snapshots"] = snapshot ? { [key]: snapshot } : {};
      const now = Date.now();
      for (const [id, item] of Object.entries(previous)) {
        if (id !== key && retained(item, now) && Object.keys(snapshots).length < 32) snapshots[id] = item;
      }
      const serialize = () => JSON.stringify({ schemaVersion: 1, snapshots } satisfies CacheFile);
      let data = serialize();
      for (const id of Object.keys(snapshots).reverse()) {
        if (Buffer.byteLength(data) <= maxCacheBytes || id === key) break;
        delete snapshots[id];
        data = serialize();
      }
      if (Buffer.byteLength(data) > maxCacheBytes) return;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
        await source.assertCurrent();
        this.lifecycle.throwIfAborted();
        await fs.rename(temp, this.file);
      } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
    });
    this.writes = write.catch(() => {});
    return this.writes;
  }

  async read(source: Source, refresh: boolean): Promise<PeerRoleOverview | null> {
    const key = createHash("sha256").update(JSON.stringify([source.scope, source.peer.deviceId])).digest("hex");
    const stored = (await this.readFile())[key];
    const now = Date.now();
    const preview = retained(stored, now) ? stored : null;
    if (preview && (!refresh || !source.peer.online)) {
      return { ...preview, stale: !source.peer.online || now - preview.fetchedAt >= freshForMs };
    }
    if (!source.peer.online) return null;
    let flight = this.flights.get(key);
    if (!flight) {
      const signal = AbortSignal.any([this.lifecycle, AbortSignal.timeout(15_000)]);
      flight = source.readRoutes(signal).then(async body => {
        const snapshot = { fetchedAt: Date.now(), routes: projectPeerRoleRoutes(body) };
        await source.assertCurrent();
        signal.throwIfAborted();
        await this.save(key, snapshot, source);
        return snapshot;
      }).finally(() => this.flights.delete(key));
      this.flights.set(key, flight);
    }
    try { return { ...await flight, stale: false }; }
    catch (error) {
      await source.assertCurrent();
      if ([401, 403].includes((error as { statusCode?: number }).statusCode ?? 0)) {
        await this.save(key, null, source);
        throw error;
      }
      if (preview) return { ...preview, stale: true };
      throw error;
    }
  }
}

export function createPeerRoleOverviewOperation(cache: PeerRoleOverviewCache,
  authorize: (input: ApiOperationInput) => Promise<Source>): ApiOperationDefinition {
  return {
    contract: {
      operationId: "manager.rabilink.peer.role-overview.read", contractVersion: "1.0.0", method: "GET",
      pathTemplate: "/api/rabilink/peer/role-overview/:deviceId", exposure: "public", transport: "http",
      description: "Read a trusted computer's role-card route summary with a file-backed preview.",
      request: {
        path: { type: "object", required: ["deviceId"], additionalProperties: false,
          properties: { deviceId: { type: "string", minLength: 1, maxLength: 128 } } },
        query: { type: "object", additionalProperties: false, properties: { refresh: { const: "1" } } },
        headers: { type: "object" }, body: { kind: "none" }
      },
      responses: {
        "200": { mediaType: "application/json", schema: { type: "object", properties: { code: { const: 0 }, data: { type: ["object", "null"] } }, required: ["code", "data"] } },
        default: { mediaType: "application/json", schema: { type: "object", properties: { code: { const: -1 }, message: { type: "string" } }, required: ["code", "message"] } }
      },
      effects: { mode: "connection-observation", description: "Reads the configured routes and persists only display summaries in a bounded local file." },
      recovery: { strategy: "repeatable-read", description: "Read the same computer again to refresh the cached display summary." },
      validators: []
    },
    discovery: { title: "查询远端角色路由摘要", summary: "读取已连接电脑的角色卡片入口和主 Agent 摘要，支持刷新文件缓存。",
      category: { id: "devices", title: "电脑与设备" }, keywords: ["角色列表", "自动化入口", "路由摘要"],
      inputSources: [{ field: "path.deviceId", operationId: "manager.rabilink.peer.servers.read", resultPath: "/peers", valuePath: "/deviceId" }] },
    async handler(input) {
      const headers = { "cache-control": "no-store" };
      try {
        const source = await authorize(input);
        const data = await cache.read(source, input.query.refresh === "1");
        input.signal?.throwIfAborted();
        await source.assertCurrent();
        return { status: 200, headers, body: { code: 0, data } };
      } catch (error) {
        input.signal?.throwIfAborted();
        const status = [401, 403].includes((error as { statusCode?: number }).statusCode ?? 0) ? 403 : 502;
        return { status, headers, body: { code: -1, message: status === 403 ? "无法访问这台电脑的角色路由。" : "暂时无法读取远端角色路由。" } };
      }
    }
  };
}
