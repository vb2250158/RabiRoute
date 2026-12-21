import { ReadSettingsError } from "@rabiroute/host-api/shared/readSettingsError";
import { AGENT_SEND_BUSINESS_VALIDATORS, AGENT_SEND_CHANNEL_HELP, AGENT_SEND_REQUEST_CONTRACT, AGENT_SEND_WIRE_SCHEMA } from "@rabiroute/host-api/agentSendContracts";
import type { AgentSendRequest } from "@rabiroute/host-api/agentSend";
import type { AgentCommunicationRoutesContext } from "./agentCommunicationRoutes.js";
import { getTrustedLanAgentSource, hasLanAgentBodyGuard } from "@rabiroute/host-api/manager/lanAgentBodyAuthority";
import { assertTrustedLanAgentPrincipal } from "@rabiroute/host-api/manager/lanAgentRequestAccess";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import { apiDigest, type ApiOperationContract, type ApiOperationDefinition, type ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import type { IncomingMessage } from "node:http";

type SendContext = Pick<AgentCommunicationRoutesContext, "send" | "receiptResponse" | "listSendVariants">;

const empty = { type: "object", properties: {}, additionalProperties: false } as const;
const deliveryId = { type: "string", maxLength: 200, pattern: "^[A-Za-z0-9._:-]+$" } as const;
const receiptBatchLimit = 32;
const json = (schema: Readonly<Record<string, unknown>>) => ({ mediaType: "application/json", schema });
const sendResult = json({ type: "object", required: ["code", "ok", "status"], properties: {
  code: { enum: [0, -1] }, ok: { type: "boolean" }, status: { enum: ["sent", "acknowledged", "draft", "blocked", "failed",
    "conversation_context_confirmation_required", "message_length_confirmation_required", "style_confirmation_required"] },
  reason: { type: "string" }, deliveryId, originalDeliveryId: deliveryId, sender: { type: "object", required: ["agentType", "sessionId"], additionalProperties: false,
    properties: { agentType: { type: "string" }, sessionId: { type: "string" } } },
  routeId: { type: "string" }, channel: { type: "string" }, target: { type: "object" },
  sentMessageId: {}, sentFileId: {}, receiptMode: { const: "ack-only" },
  idempotency: { type: "object", required: ["deliveryId", "state", "duplicate"], additionalProperties: false,
    properties: { deliveryId, state: { enum: ["completed", "missing", "in_progress", "uncertain", "conflict"] }, duplicate: { type: "boolean" } } }
}, additionalProperties: true, allOf: [{
  if: { properties: { status: { const: "acknowledged" } }, required: ["status"] },
  then: { properties: { receiptMode: { const: "ack-only" } }, required: ["receiptMode"], not: { anyOf: [
    { properties: { sentMessageId: {} }, required: ["sentMessageId"] },
    { properties: { sentFileId: {} }, required: ["sentFileId"] }
  ] } }
}] });
const blocked = json({ type: "object", required: ["code", "ok", "status", "message", "contract"], properties: {
  code: { const: -1 }, ok: { const: false }, status: { const: "blocked" }, message: { type: "string" },
  errorCode: { type: "string" }, supportedChannels: { type: "array", items: { type: "string" } },
  help: { type: "array", items: { type: "object" } }, repair: { type: "string" }, contract: { type: "object" }
}, additionalProperties: false });

export const agentSendOperationContract: ApiOperationContract = {
  operationId: "agent.send", contractVersion: "1.2.0", method: "POST", pathTemplate: "/api/agent/send",
  aliases: ["agent:POST:/api/agent/send"],
  description: "Send through an explicitly selected channel, using a durable delivery ID and the existing provider rules.",
  exposure: "public", transport: "http",
  request: { path: empty, query: empty, headers: { type: "object" },
    // The existing shared JSON reader has no route-specific byte ceiling. Do not
    // invent a smaller remote-only limit while migrating its executable contract.
    body: { kind: "json", schema: AGENT_SEND_WIRE_SCHEMA, maxBytes: Number.MAX_SAFE_INTEGER } },
  responses: { "200": sendResult, "202": sendResult, "400": blocked, "403": sendResult,
    "409": sendResult, "502": sendResult, "503": sendResult },
  effects: { mode: "external-send", description: "May deliver to an external provider, create a draft, or retain a blocked/failed/uncertain durable receipt. An acknowledged ack-only action records the platform response; it omits a native message ID and provides no visibility evidence." },
  recovery: { strategy: "receipt-first", receiptPath: "/api/agent/send/receipts/:deliveryId",
    description: "Keep the same deliveryId (body.deliveryId) and original request. On timeout, generation/contract mismatch or uncertainty query the original receipt; never automatically replay or change the target/channel." },
  validators: AGENT_SEND_BUSINESS_VALIDATORS
};

/** Shared by the executable route and the temporary raw-dispatch adapter. */
export async function runAgentSend(request: IncomingMessage, body: AgentSendRequest, context: SendContext): Promise<ApiOperationResult> {
  try {
    const remoteSource = getTrustedLanAgentSource(request);
    if (hasLanAgentBodyGuard(request) && !remoteSource) throw new Error("Remote Agent trusted source session is unavailable.");
    const requestAuthority = () => { assertTrustedLanAgentPrincipal(request); hasAuthenticatedConnectionRequest(request); };
    requestAuthority();
    const result = await context.send(body, { remoteSource, requestAuthority });
    requestAuthority();
    return { status: result.statusCode, body: { code: result.body.ok ? 0 : -1, ...result.body } };
  } catch (error) {
    return agentSendError(error);
  }
}

export function agentSendError(error: unknown): ApiOperationResult {
  if (error instanceof ReadSettingsError) return { status: 503, body: { code: -1, ok: false, status: "failed", message: error.message, errorCode: error.code, reason: "dependency_unavailable" } };
  if (error instanceof Error && error.name === "ManagerReadWorkerError") {
    const readError = error as Error & { code?: string };
    return { status: 503, body: { code: -1, ok: false, status: "failed", message: error.message,
      errorCode: `MANAGER_READ_${String(readError.code || "failed").toUpperCase()}`, reason: "dependency_unavailable",
      repair: "A Manager read dependency did not complete. Inspect the named read task and the original delivery receipt; do not upload again merely because the request timed out." } };
  }
  const detail = error && typeof error === "object" ? error as { code?: unknown; supportedChannels?: unknown; help?: unknown; repair?: unknown } : {};
  return { status: 400, body: { code: -1, ok: false, status: "blocked", message: error instanceof Error ? error.message : String(error),
    errorCode: typeof detail.code === "string" ? detail.code : "AGENT_SEND_CONTRACT_ERROR",
    ...(Array.isArray(detail.supportedChannels) ? { supportedChannels: detail.supportedChannels } : {}),
    ...(Array.isArray(detail.help) ? { help: detail.help } : {}), ...(typeof detail.repair === "string" ? { repair: detail.repair } : {}),
    contract: { method: agentSendOperationContract.method, path: agentSendOperationContract.pathTemplate,
      requiredFields: AGENT_SEND_WIRE_SCHEMA.required, senderFields: AGENT_SEND_WIRE_SCHEMA.properties.sender.required,
      retryRule: agentSendOperationContract.recovery.description } } };
}

export function agentSendCapabilities(variants: readonly Readonly<Record<string, unknown>>[] = []): ApiOperationResult {
  return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: {
    schemaVersion: "2", contractRevision: agentSendOperationContract.contractVersion,
    channelsDigest: apiDigest(AGENT_SEND_CHANNEL_HELP), requestContractDigest: apiDigest(AGENT_SEND_REQUEST_CONTRACT),
    requestContract: AGENT_SEND_REQUEST_CONTRACT,
    generatedAt: new Date().toISOString(), channels: AGENT_SEND_CHANNEL_HELP,
    ...(variants.length ? { variants, variantsDigest: apiDigest(variants) } : {}),
    contract: { deliveryId: "stable caller-generated ID", retryRule: agentSendOperationContract.recovery.description,
      variantReceipts: { message: "A successful message variant requires a genuine native message ID.",
        "ack-only": 'Status "acknowledged" confirms the originally dispatched platform action returned a positive reply; platform visibility is unverified.' },
      qq: "QQ/NapCat uses channel=napcat, params.target=group|private. Managed fileId supports group files only; private managed-file upload is not implemented." }
  } } };
}

function readAgentSendReceipt(context: SendContext, id: string) {
  const result = context.receiptResponse(id);
  return { status: result.statusCode, body: { code: result.statusCode < 400 ? 0 : -1, ...result.body } };
}

export function createAgentSendOperations(context: SendContext): readonly ApiOperationDefinition[] {
  return [
    { contract: agentSendOperationContract, discovery: {
      title: '发送渠道消息与附件', summary: '通过 QQ、企业微信等已配置渠道发送文字或附件。先读取发送能力与联系人，使用原 deliveryId 查询真实回执。',
      category: { id: 'messages', title: '消息' }, keywords: ['发送 QQ 消息', '发消息', '发送附件', 'send message', 'QQ', 'napcat'],
      relatedOperations: ['agent.send.capabilities', 'agent.qq.contacts.read', 'agent.send.receipt.read', 'agent.send.receipts.read']
    }, handler: input => runAgentSend(input.request, input.body as AgentSendRequest, context) },
    { discovery: { title: '查询渠道发送能力与参数', summary: '读取可用渠道、请求字段、校验规则和回执查询方式。', category: { id: 'messages', title: '消息' }, keywords: ['发送能力', '发送配置', 'send capabilities', 'message schema'], relatedOperations: ['agent.send'] }, contract: {
      operationId: "agent.send.capabilities", contractVersion: "2.2.0", method: "GET", pathTemplate: "/api/agent/send/capabilities",
      aliases: ["agent:GET:/api/agent/send/capabilities"],
      description: "Read the same channel definitions, wire schema and named business validators used by the send operation.",
      exposure: "public", transport: "http", request: { path: empty, query: empty, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": json({ type: "object", required: ["code", "data"], additionalProperties: false, properties: {
        code: { const: 0 }, data: { type: "object", required: ["schemaVersion", "contractRevision", "channelsDigest", "requestContractDigest", "requestContract", "generatedAt", "channels", "contract"],
          additionalProperties: false, properties: { schemaVersion: { const: "2" }, contractRevision: { type: "string" }, channelsDigest: { type: "string" }, requestContractDigest: { type: "string" },
            requestContract: { type: "object", required: ["version", "kind", "schema", "validators"], additionalProperties: false,
              properties: { version: { const: 2 }, kind: { const: "runtime-json-schema" }, schema: { type: "object" }, validators: { type: "array", items: { type: "object" } } } },
            generatedAt: { type: "string", format: "date-time" }, channels: { type: "array", items: { type: "object" } },
            variants: { type: "array", items: { type: "object" } }, variantsDigest: { type: "string" }, contract: { type: "object" } } }
      } }) }, effects: { mode: "read", description: "Reads immutable send definitions; does not send or reserve a delivery." },
      recovery: { strategy: "repeatable-read", description: "Refresh after the API catalog identity changes; discovery does not grant additional permissions." }, validators: []
    }, handler: () => agentSendCapabilities(context.listSendVariants?.()) },
    { discovery: { title: '读取原消息发送回执', summary: '使用原 deliveryId 查询渠道实际发送结果和待确认状态。', category: { id: 'messages', title: '消息' }, keywords: ['消息回执', '投递结果', 'send receipt', 'delivery status'], relatedOperations: ['agent.send.capabilities', 'agent.send.receipts.read'] }, contract: {
      operationId: "agent.send.receipt.read", contractVersion: "1.1.0", method: "GET", pathTemplate: "/api/agent/send/receipts/:deliveryId",
      aliases: ["agent:GET:/api/agent/send/receipts/:deliveryId"],
      description: "Read the original durable send receipt without creating or retrying a delivery.", exposure: "public", transport: "http",
      request: { path: { type: "object", required: ["deliveryId"], properties: { deliveryId }, additionalProperties: false },
        query: empty, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": sendResult, "202": sendResult, "403": sendResult, "404": sendResult, "409": sendResult, "502": sendResult },
      effects: { mode: "read", description: "Reads the stored receipt and checks whether the original execution is active. Does not send or settle." },
      recovery: { strategy: "repeatable-read", receiptPath: "/api/agent/send/receipts/:deliveryId", description: "Keep the same deliveryId. Missing, in_progress and uncertain states do not authorize another send." }, validators: []
    }, handler: input => readAgentSendReceipt(context, input.path.deliveryId!) },
    { discovery: {
      title: '批量读取原消息发送回执', summary: '使用原 deliveryId 一次查询多条消息，各自返回发送回执和查询状态。',
      category: { id: 'messages', title: '消息' }, keywords: ['批量回执', '消息积压', 'batch receipts', 'send recovery'],
      relatedOperations: ['agent.send.receipt.read']
    }, contract: {
      operationId: "agent.send.receipts.read", contractVersion: "1.0.0", method: "GET", pathTemplate: "/api/agent/send/receipts",
      description: "Read up to 32 original delivery IDs using repeated deliveryId query parameters. Results are ordered by the first occurrence of each ID.",
      exposure: "public", transport: "http",
      request: { path: empty, query: { type: "object", required: ["deliveryId"], additionalProperties: false, properties: {
        deliveryId: { anyOf: [deliveryId, { type: "array", minItems: 1, maxItems: receiptBatchLimit, items: deliveryId }] }
      } }, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": json({ type: "object", required: ["code", "data"], additionalProperties: false, properties: {
        code: { const: 0 }, data: { type: "object", required: ["items"], additionalProperties: false, properties: {
          items: { type: "array", minItems: 1, maxItems: receiptBatchLimit, items: {
            type: "object", required: ["deliveryId", "statusCode", "receipt"], additionalProperties: false,
            properties: { deliveryId, statusCode: { type: "integer" }, receipt: sendResult.schema }
          } }
        } }
      } }) },
      effects: { mode: "read", description: "Reads existing receipts with the same native owner as individual lookups. Does not send, settle or replay deliveries." },
      recovery: { strategy: "repeatable-read", receiptPath: "/api/agent/send/receipts/:deliveryId",
        description: "Inspect each item status independently. A missing or uncertain receipt does not authorize another send." }, validators: []
    }, handler: input => {
      const ids = input.query.deliveryId!;
      const items = [...new Set(typeof ids === "string" ? [ids] : ids)].map(id => {
        input.signal?.throwIfAborted();
        try {
          const result = readAgentSendReceipt(context, id);
          return { deliveryId: id, statusCode: result.status, receipt: result.body };
        } catch {
          return { deliveryId: id, statusCode: 503, receipt: { code: -1, ok: false, status: "failed", reason: "The original receipt could not be read." } };
        }
      });
      return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: { items } } };
    } }
  ];
}
