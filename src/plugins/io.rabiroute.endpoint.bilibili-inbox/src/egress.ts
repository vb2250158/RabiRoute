import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { createCredentialStore, credentialInput, verifyIdentity } from "./credentials.js";
const endpointType = "bilibili-inbox";

type AuthManager = Readonly<{
  access(request: unknown, url: unknown): boolean;
  readOnly: boolean;
  readRoute(routeId: string): Readonly<{ enabled?: boolean; messageAdapters?: string[]; messageAdapterType?: string }> | undefined;
  routeDataDir(routeId: string): string | undefined;
}>;

const object = { type: "object", additionalProperties: false } as const;
const secret = { type: "string", minLength: 1, maxLength: 4096 } as const;
const response = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } } as const;
const fields = { uid: { type:"string", pattern:"^[1-9][0-9]{0,15}$" }, sessdata: secret };
const authPath = "/api/message/bilibili-inbox/routes/:routeId/authorization";

export function createBilibiliInboxAuthorizationOperations(
  manager: AuthManager, lifetime: AbortSignal
): ApiOperationDefinition[] {
  const methods = [["GET", "read", "查看 B 站消息授权"], ["PUT", "save", "验证并保存 B 站消息授权"],
    ["DELETE", "delete", "移除本机 B 站消息授权"]] as const;
  return methods.map(([method, action, title]) => ({
    contract: {
      operationId: `manager.bilibili-inbox.authorization.${action}`, contractVersion: "1.0.0",
      method, pathTemplate: authPath, exposure: "public", transport: "http", description: title,
      request: { path: { ...object, properties: { routeId: { type: "string", minLength: 1 } }, required: ["routeId"] },
        query: object, headers: { type: "object", additionalProperties: true },
        body: action === "save"
          ? { kind: "json", schema: { ...object, properties: fields, required: Object.keys(fields) }, maxBytes: 16_384 }
          : { kind: "none" } },
      responses: { "200": response, default: response },
      effects: { mode: action === "read" ? "read-only" : "credential-management", description: title },
      recovery: { strategy: "read-current-state", description: "重新读取同一 Route 的授权状态。" },
      validators: [{ id: "bilibili-inbox-route", description: "核对调用权限、Route 绑定和消息访问。" }]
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
  }));
}
