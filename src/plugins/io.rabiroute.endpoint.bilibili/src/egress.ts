import { EventEmitter, once } from "node:events";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { createCredentialStore, credentialInput, verifyIdentity } from "./credentials.js";
import { createBilibiliQrLogin } from "./qrLogin.js";
const endpointType = "bilibili";

type AuthManager = Readonly<{
  access(request: unknown, url: unknown): boolean;
  readOnly: boolean;
  readRoute(routeId: string): Readonly<{ enabled?: boolean; messageAdapters?: string[]; messageAdapterType?: string }> | undefined;
  routeDataDir(routeId: string): string | undefined;
  lifecycleFence?: { applicationGenerationId: string; managerInstanceId: string };
}>;

const object = { type: "object", additionalProperties: false } as const;
const secret = { type: "string", minLength: 1, maxLength: 4096 } as const;
const response = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } } as const;
const fields = { uid: { type:"string", pattern:"^[1-9][0-9]{0,15}$" }, sessdata: secret };
const authPath = "/api/message/bilibili/routes/:routeId/authorization";

export function createBilibiliInboxAuthorizationOperations(
  manager: AuthManager, lifetime: AbortSignal
): ApiOperationDefinition[] {
  const qr = createBilibiliQrLogin({ lifetime, routeDataDir: routeId => manager.routeDataDir(routeId) });
  const qrPath = authPath + "/qr/:id";
  const qrMethods = [["POST", "start", "生成 B 站扫码登录二维码"],
    ["GET", "status", "查询 B 站扫码登录结果"], ["DELETE", "cancel", "取消 B 站扫码登录"]] as const;

  function routeOf(input: { path: Record<string, unknown> }) {
    const routeId = String(input.path.routeId ?? "");
    const route = manager.readRoute(routeId);
    const dataDir = route && manager.routeDataDir(routeId);
    if (!route || !dataDir || !(route.messageAdapters?.includes(endpointType) || route.messageAdapterType === endpointType)) {
      return undefined;
    }
    return { routeId, route, dataDir };
  }

  const qrDefinitions: ApiOperationDefinition[] = qrMethods.map(([method, action, title]) => ({
    contract: {
      operationId: `manager.bilibili.authorization.qr.${action}`, contractVersion: "1.0.0",
      method, pathTemplate: qrPath, exposure: "public", transport: "http", description: title,
      request: {
        path: { ...object, properties: { routeId: { type: "string", minLength: 1 },
          id: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" } }, required: ["routeId", "id"] },
        query: object, headers: { type: "object", additionalProperties: true }, body: { kind: "none" }
      },
      responses: { "200": response, default: response },
      effects: { mode: method === "GET" ? "native-read" : "credential-management", description: title },
      recovery: { strategy: "original-qr-session", receiptPath: qrPath, description: "查询原扫码会话以确认状态。" },
      validators: [{ id: "bilibili-route", description: "核对调用权限、Route 绑定和消息访问。" }]
    },
    discovery: { title, summary: title, tags: ["哔哩哔哩消息", "授权", "扫码"], provider: endpointType },
    handler(input) {
      const fail = (status: number, message: string) => ({ status, body: { code: -1, message } });
      if (!manager.access(input.request, input.url)) return fail(403, "当前连接无权管理 B 站消息。");
      if (manager.readOnly || lifetime.aborted) return fail(503, "当前服务暂不可更新 B 站消息授权。");
      const target = routeOf(input as { path: Record<string, unknown> });
      if (!target) return fail(404, "请先保存 B 站消息端。");
      const id = String(input.path.id ?? "");
      if (method === "POST") return { status: 200, body: { code: 0, data: (qr.session(id) ?? qr.start(id, target.routeId)).result } };
      if (method === "DELETE") return { status: 200, body: { code: 0, data: qr.cancel(id) ?? { state: "cancelled" } } };
      const session = qr.session(id);
      if (!session) return fail(404, "扫码会话已结束，请重新扫码。");
      return { status: 200, body: { code: 0, data: session.result } };
    }
  }));

  qrDefinitions.push({
    contract: {
      operationId: "manager.bilibili.authorization.qr.events", contractVersion: "1.0.0", method: "GET",
      pathTemplate: qrPath + "/events", transport: "sse", exposure: "public",
      description: "订阅当前 B 站扫码会话的二维码、确认和结束状态。",
      request: {
        path: qrDefinitions[1].contract.request.path, headers: { type: "object", additionalProperties: true },
        query: { ...object, properties: {}, required: [] }, body: { kind: "none" }
      },
      responses: {
        "200": { mediaType: "text/event-stream", stream: { framing: "sse-json", maxFrameBytes: 256 * 1024,
          frameSchema: { ...object, required: ["event", "data"], properties: { event: { const: "qr_status" },
            data: { type: "object", additionalProperties: true } } },
          completion: "Return the latest state on connection, then each newer state until the terminal one.",
          cancellation: "Detach this reader when the stream closes. The QR session belongs to the original start and cancel requests." } },
        default: response
      },
      effects: { mode: "subscription", description: "Read only the original QR session's display and result changes." },
      recovery: { strategy: "original-qr-session", receiptPath: qrPath, description: "Reconnect to the same session." },
      validators: [{ id: "bilibili-route", description: "Subscribe to an existing session under the same Route." }]
    },
    handler(input) {
      const fail = (status: number, message: string) => ({ status, body: { code: -1, message } });
      if (!manager.access(input.request, input.url)) return fail(403, "当前连接无权管理 B 站消息。");
      if (lifetime.aborted) return fail(503, "当前服务暂不可更新 B 站消息授权。");
      if (!routeOf(input as { path: Record<string, unknown> })) return fail(404, "请先保存 B 站消息端。");
      const session = qr.session(String(input.path.id ?? ""));
      if (!session) return fail(404, "扫码会话已结束，请重新扫码。");
      const reader = new AbortController();
      const active = AbortSignal.any([lifetime, reader.signal]);
      const frames = (async function* () {
        let sent: unknown;
        try {
          while (!active.aborted) {
            if (sent !== session.result) {
              sent = session.result;
              yield { event: "qr_status", data: sent };
              if ((sent as { state?: string }).state !== "waiting") return;
            } else {
              await once(session.updates, "changed", { signal: active });
            }
          }
        } catch (error) { if (!active.aborted) throw error; }
      })();
      return { status: 200, headers: { "cache-control": "private, no-store, no-transform", "x-accel-buffering": "no" },
        stream: { frames, signal: active, cancel: () => reader.abort() } };
    }
  });

  const methods = [["GET", "read", "查看 B 站消息授权"], ["PUT", "save", "验证并保存 B 站消息授权"],
    ["DELETE", "delete", "移除本机 B 站消息授权"]] as const;
  return qrDefinitions.concat(methods.map(([method, action, title]) => ({
    contract: {
      operationId: `manager.bilibili.authorization.${action}`, contractVersion: "1.0.0",
      method, pathTemplate: authPath, exposure: "public", transport: "http", description: title,
      request: { path: { ...object, properties: { routeId: { type: "string", minLength: 1 } }, required: ["routeId"] },
        query: object, headers: { type: "object", additionalProperties: true },
        body: action === "save"
          ? { kind: "json", schema: { ...object, properties: fields, required: Object.keys(fields) }, maxBytes: 16_384 }
          : { kind: "none" } },
      responses: { "200": response, default: response },
      effects: { mode: action === "read" ? "read-only" : "credential-management", description: title },
      recovery: { strategy: "read-current-state", description: "重新读取同一 Route 的授权状态。" },
      validators: [{ id: "bilibili-route", description: "核对调用权限、Route 绑定和消息访问。" }]
    },
    discovery: { title, summary: title, tags: ["哔哩哔哩消息", "授权"], provider: endpointType },
    async handler(input) {
      const fail = (status: number, message: string) => ({ status, body: { code: -1, message } });
      if (!manager.access(input.request, input.url)) return fail(403, "当前连接无权管理 B 站消息。");
      const routeId = String(input.path.routeId ?? "");
      const route = manager.readRoute(routeId);
      const dataDir = route && manager.routeDataDir(routeId);
      if (!route || !dataDir || !(route.messageAdapters?.includes(endpointType) || route.messageAdapterType === endpointType)) {
        return fail(404, "请先保存 B 站消息端。");
      }
      const store = createCredentialStore(dataDir);
      const signal = input.signal ? AbortSignal.any([lifetime, input.signal]) : lifetime;
      try {
        if (action !== "read") {
          if (manager.readOnly || signal.aborted) return fail(503, "当前服务暂不可更新 B 站消息授权。");
          if (action === "delete") store.clear(signal);
          else {
            const body = credentialInput(input.body as Readonly<Record<string, unknown>>);
            const name = await verifyIdentity(body, signal);
            const selected = manager.readRoute(routeId);
            if (manager.routeDataDir(routeId) !== dataDir || !selected
              || !(selected.messageAdapters?.includes(endpointType) || selected.messageAdapterType === endpointType)) {
              return fail(409, "消息端在授权过程中已变化，请重新打开设置。");
            }
            await store.save(body, name, signal);
          }
        }
        return { status: 200, body: { code: 0, data: store.summary() ?? null } };
      } catch (error) {
        const message = error instanceof Error && /^(哔哩哔哩账号校验失败|填写有效|此消息端已)/.test(error.message)
          ? error.message : "B 站消息授权操作未完成，请重新读取当前状态。";
        return fail(400, message);
      }
    }
  })));
}
