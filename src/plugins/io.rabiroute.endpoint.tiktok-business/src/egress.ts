import { config } from "@rabiroute/host-api/config";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput, MessageEndpointVariantSendResult } from "@rabiroute/plugin-sdk";
import { createCredentialStore, credentialInput } from "./credentials.js";
import { conversationPattern, endpointType, sendBusinessText, sourceConversation, verifyBusinessIdentity } from "./protocol.js";

export const tikTokBusinessTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: endpointType + ".text",
  contractVersion: 1,
  description: "向 TikTok 企业号的既有会话回复文本。使用消息记录里的完整会话 ID。",
  operation: "sendTikTokBusinessTextVariant",
  paramsSchema: { type: "object", additionalProperties: false, required: ["target", "conversationId"],
    properties: { target: { const: "private" }, conversationId: { type: "string", pattern: conversationPattern.source } } },
  dataSchema: { type: "object", additionalProperties: false, required: ["text"],
    properties: { text: { type: "string", minLength: 1, maxLength: 6000 } } },
  readText: data => String(data.text ?? "")
});

export async function sendTikTokBusinessTextVariant(
  input: MessageEndpointVariantSendInput, dataDir = config.dataDir
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target.conversationId ?? "");
  const source = sourceConversation(conversationId);
  if (!source) throw new Error("TikTok Business 需要消息记录提供的完整会话 ID。");
  if (!dataDir) throw new Error("找不到此 TikTok Business Route 的数据目录。");
  const credential = await createCredentialStore(dataDir).resolve();
  if (!credential || source.businessId !== credential.businessId) throw new Error("此 Route 的 TikTok 企业号与会话来源不匹配。");
  const messageId = await sendBusinessText(credential, source.conversationId, String(input.data.text ?? ""));
  return { messageId, conversationKey: conversationId,
    target: { targetType: "private", instanceId: credential.businessId } };
}

type AuthManager = Readonly<{
  access(request: unknown, url: unknown): boolean;
  readOnly: boolean;
  readRoute(routeId: string): Readonly<{ enabled?: boolean; messageAdapters?: string[]; messageAdapterType?: string }> | undefined;
  routeDataDir(routeId: string): string | undefined;
}>;

const object = { type: "object", additionalProperties: false } as const;
const secret = { type: "string", minLength: 1, maxLength: 4096 } as const;
const response = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } } as const;
const fields = { businessId: { type: "string", maxLength: 160 }, appId: { type: "string", maxLength: 160 }, accessToken: secret, appSecret: secret };
const authPath = "/api/message/tiktok-business/routes/:routeId/authorization";

export function createTikTokBusinessAuthorizationOperations(
  manager: AuthManager, lifetime: AbortSignal
): ApiOperationDefinition[] {
  const methods = [["GET", "read", "查看 TikTok 企业号授权"], ["PUT", "save", "验证并保存 TikTok 企业号授权"],
    ["DELETE", "delete", "移除本机 TikTok 企业号授权"]] as const;
  return methods.map(([method, action, title]) => ({
    contract: {
      operationId: `manager.tiktok-business.authorization.${action}`, contractVersion: "1.0.0",
      method, pathTemplate: authPath, exposure: "public", transport: "http", description: title,
      request: { path: { ...object, properties: { routeId: { type: "string", minLength: 1 } }, required: ["routeId"] },
        query: object, headers: { type: "object", additionalProperties: true },
        body: action === "save"
          ? { kind: "json", schema: { ...object, properties: fields, required: Object.keys(fields) }, maxBytes: 16_384 }
          : { kind: "none" } },
      responses: { "200": response, default: response },
      effects: { mode: action === "read" ? "read-only" : "credential-management", description: title },
      recovery: { strategy: "read-current-state", description: "重新读取同一 Route 的授权状态。" },
      validators: [{ id: "tiktok-business-route", description: "核对调用权限、Route 绑定和企业号会话访问。" }]
    },
    discovery: { title, summary: title, tags: ["TikTok Business", "授权"], provider: endpointType },
    async handler(input) {
      const fail = (status: number, message: string) => ({ status, body: { code: -1, message } });
      if (!manager.access(input.request, input.url)) return fail(403, "当前连接无权管理 TikTok 企业号。");
      const routeId = String(input.path.routeId ?? "");
      const route = manager.readRoute(routeId);
      const dataDir = route && manager.routeDataDir(routeId);
      if (!route || !dataDir || !(route.messageAdapters?.includes(endpointType) || route.messageAdapterType === endpointType)) {
        return fail(404, "请先保存 TikTok Business 消息端。");
      }
      const store = createCredentialStore(dataDir);
      const signal = input.signal ? AbortSignal.any([lifetime, input.signal]) : lifetime;
      try {
        if (action !== "read") {
          if (manager.readOnly || signal.aborted) return fail(503, "当前服务暂不可更新 TikTok 企业号授权。");
          if (action === "delete") store.clear(signal);
          else {
            const body = credentialInput(input.body as Readonly<Record<string, unknown>>);
            await verifyBusinessIdentity(body.accessToken, body.businessId, { signal });
            const selected = manager.readRoute(routeId);
            if (manager.routeDataDir(routeId) !== dataDir || !selected
              || !(selected.messageAdapters?.includes(endpointType) || selected.messageAdapterType === endpointType)) {
              return fail(409, "消息端在授权过程中已变化，请重新打开设置。");
            }
            await store.save(body, body.businessId, signal);
          }
        }
        return { status: 200, body: { code: 0, data: store.summary() ?? null } };
      } catch (error) {
        // Platform auth normalization originates in protocol.ts; file / crypto errors never leave the process.
        const message = error instanceof Error && /^(TikTok Business API|TikTok 未返回|填写有效|此消息端已)/.test(error.message)
          ? error.message : "TikTok 企业号授权操作未完成，请重新读取当前状态。";
        return fail(400, message);
      }
    }
  }));
}
