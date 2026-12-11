import { randomUUID } from "node:crypto";
import type { MessageEndpointSendVariant } from "@rabiroute/plugin-sdk";
import WebSocket from "ws";

/**
 * 钉钉 Stream 模式协议实现。
 *
 * 本模块只依赖 Node 内置能力与 `ws`，不引用宿主模块：单测在无网络、无宿主的情况下
 * 直接导入这份实现。连接编排（重连、状态回写、投递）放在 adapter 里。
 */

export const DINGTALK_USER_AGENT = "rabiroute-dingtalk/0.1.1";
export const DINGTALK_DEFAULT_API_BASE_URL = "https://api.dingtalk.com";
/** 机器人单聊话题；开放连接时作为唯一订阅项。 */
export const DINGTALK_BOT_MESSAGE_TOPIC = "/v1.0/im/bot/messages/get";

const ACCESS_TOKEN_DEFAULT_TTL_SECONDS = 7200;
/** accessToken 到期前 5 分钟即视为过期，避免临界时刻拿到刚失效的 token。 */
const ACCESS_TOKEN_TTL_MARGIN_SECONDS = 5 * 60;
const DEFAULT_DEDUPE_LIMIT = 500;

export type DingtalkEndpoint = {
  clientId: string;
  clientSecret: string;
  robotCode?: string;
  /** 群自定义机器人的会话 Webhook；配置后外发优先走它。 */
  webhookUrl?: string;
  apiBaseUrl?: string;
};

export type DingtalkSendParams = {
  /** 钉钉 userId 或 staffId；机器人接口必填。 */
  userId?: string;
  chatId?: string;
  conversationId?: string;
  text?: string;
};

export type DingtalkSendResult = {
  method: "webhook" | "robot";
  /**
   * 钉钉回执 ID。机器人接口给的是 processQueryKey；群会话 Webhook 不返回任何 ID，
   * 这里给一个本地投递 ID，保证上层回执链路始终有可引用的消息标识。
   */
  messageId: string;
  raw?: unknown;
};

export type DingtalkHttpResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  json(): Promise<unknown>;
};

export type DingtalkFetch = (
  input: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<DingtalkHttpResponse>;

export type DingtalkRequestDependencies = {
  fetch?: DingtalkFetch;
  /** 注入时钟便于测试 token 缓存临界行为。 */
  now?: () => number;
};

const defaultFetch: DingtalkFetch = (input, init) => fetch(input, init);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** 标识符按 trim 读取；正文另用 readRaw，保留内容本身的空白。 */
function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readRaw(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readMessageId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function apiBaseUrl(endpoint: DingtalkEndpoint): string {
  const raw = (endpoint.apiBaseUrl || "").trim() || DINGTALK_DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export function assertDingtalkEndpoint(endpoint: Partial<DingtalkEndpoint>): asserts endpoint is DingtalkEndpoint {
  if (!endpoint.clientId?.trim()) {
    throw new Error("缺少钉钉 AppKey（dingtalkClientId）。");
  }
  if (!endpoint.clientSecret?.trim()) {
    throw new Error("缺少钉钉 AppSecret（dingtalkClientSecret）。");
  }
}

function readCode(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return readText(value);
}

export function normalizeDingtalkError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" && code ? `${code}: ${error.message}` : error.message;
  }
  if (isRecord(error)) {
    const code = readCode(error.code) || readCode(error.errcode) || readCode(error.errorCode);
    const message = readText(error.message) || readText(error.errmsg) || readText(error.errorMessage);
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return String(error);
}

/**
 * 入站正文归一。附件类消息给占位符，让上层仍能看到"收到了一张图"，
 * 富文本按段落拼接，避免整条消息被当成空消息丢弃。
 */
export function textFromDingtalkMessage(data: unknown): string {
  const record = toRecord(data);
  if (!record) return "";
  const msgType = readText(record.msgtype);
  if (msgType === "text") {
    const text = isRecord(record.text) ? record.text : undefined;
    return readRaw(text?.content);
  }
  if (msgType === "richText") {
    const content = isRecord(record.content) ? record.content : undefined;
    const fallback = isRecord(record.richText) ? record.richText : undefined;
    const items = content?.richText ?? fallback?.richText;
    if (!Array.isArray(items)) return "";
    return items.map(item => {
      if (!isRecord(item)) return "";
      const label = readRaw(item.text);
      if (label) return label;
      return readText(item.pictureDownloadCode) || readText(item.downloadCode) ? "[image]" : "";
    }).join("");
  }
  if (msgType === "picture") return "[image]";
  if (msgType === "file") return "[file]";
  if (msgType === "audio") return "[voice]";
  if (msgType === "video") return "[video]";
  return "";
}

/**
 * 会话稳定键。钉钉 conversationType：1 单聊、2 群聊。
 * 单聊以发送者 staffId 为准（conversationId 是临时会话号）；群聊用群会话 ID。
 */
export function sessionKeyFromDingtalk(data: unknown): string {
  const record = toRecord(data) ?? {};
  const conversationType = readText(record.conversationType);
  const conversationId = readText(record.conversationId);
  const staffId = readText(record.senderStaffId) || readText(record.senderId);
  if (conversationType === "1") return staffId ? `dm:${staffId}` : "";
  return conversationId ? `group:${conversationId}` : "";
}

export type DingtalkMessageFields = {
  msgId: string;
  msgType: string;
  text: string;
  sessionKey: string;
  conversationId: string;
  conversationType: string;
  conversationTitle: string;
  senderId: string;
  senderStaffId: string;
  senderName: string;
  robotCode: string;
  chatbotUserId: string;
  /** 毫秒时间戳；0 表示平台未提供。 */
  createAt: number;
  repliedMessageId: string;
};

export function describeDingtalkMessage(data: unknown): DingtalkMessageFields {
  const record = toRecord(data) ?? {};
  const createAt = Number(record.createAt);
  return {
    msgId: readMessageId(record.msgId),
    msgType: readText(record.msgtype),
    text: textFromDingtalkMessage(record),
    sessionKey: sessionKeyFromDingtalk(record),
    conversationId: readText(record.conversationId),
    conversationType: readText(record.conversationType),
    conversationTitle: readText(record.conversationTitle),
    senderId: readText(record.senderId),
    senderStaffId: readText(record.senderStaffId),
    senderName: readText(record.senderNick),
    robotCode: readText(record.robotCode),
    chatbotUserId: readText(record.chatbotUserId),
    createAt: Number.isFinite(createAt) && createAt > 0 ? createAt : 0,
    repliedMessageId: readText(record.originalMsgId)
  };
}

export type DingtalkSelfIdentity = { clientId?: string; robotCode?: string };

/**
 * 防回环。
 *
 * 钉钉会把接收方机器人自己的 robotCode 放进每一帧 bot 回调，所以"robotCode 相同"
 * 不能单独作为回显判据，否则所有真实用户消息都会被丢掉。这里先看发送方是否就是
 * 机器人自身标识；只有在完全没有人类发送方字段时才用 robotCode 兜底。
 */
export function isSelfDingtalkMessage(data: unknown, self: DingtalkSelfIdentity = {}): boolean {
  const record = toRecord(data) ?? {};
  const senderId = readText(record.senderId);
  const senderStaffId = readText(record.senderStaffId);
  const robotCode = readText(record.robotCode);
  const chatbotUserId = readText(record.chatbotUserId);
  const ownClientId = readText(self.clientId);
  const ownRobotCode = readText(self.robotCode);
  const own = new Set([ownClientId, ownRobotCode, chatbotUserId].filter(Boolean));
  if (senderId && own.has(senderId)) return true;
  if (senderStaffId && own.has(senderStaffId)) return true;
  if (!senderId && !senderStaffId) {
    if (!robotCode) return false;
    return robotCode === ownRobotCode || own.has(robotCode);
  }
  return false;
}

/** 哪些入站类型值得唤醒 Agent；其余（语音、视频）只作为对话证据记录。 */
export function isRoutableDingtalkMessage(fields: { msgType: string; isSelf: boolean }): boolean {
  if (fields.isSelf) return false;
  return ["text", "richText", "picture", "file"].includes(fields.msgType);
}

export type DingtalkDedupeGate = {
  (messageId: unknown): boolean;
  size(): number;
};

/** 按 msgId 去重的入站闸门；超出容量时淘汰最早的一条。 */
export function createDingtalkDeduplicator(limit = DEFAULT_DEDUPE_LIMIT): DingtalkDedupeGate {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_DEDUPE_LIMIT;
  const seen = new Map<string, true>();
  const admit = ((messageId: unknown): boolean => {
    const key = readMessageId(messageId);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.set(key, true);
    while (seen.size > capacity) {
      const oldest = seen.keys().next();
      if (oldest.done) break;
      seen.delete(oldest.value);
    }
    return true;
  }) as DingtalkDedupeGate;
  admit.size = () => seen.size;
  return admit;
}

export type DingtalkAck = {
  code: number;
  headers: Record<string, string>;
  message: string;
  data: string;
};

/**
 * Stream 帧回执。钉钉要求回显 headers.messageId：
 * - SYSTEM/ping 必须回 topic，否则服务端认为连接不健康；
 * - CALLBACK 回 contentType，表示业务已接收。
 * 没有 messageId 的帧无从回显，直接返回 undefined（调用方不回包）。
 */
export function buildDingtalkAck(frame: unknown): DingtalkAck | undefined {
  const record = toRecord(frame);
  if (!record) return undefined;
  const headers = toRecord(record.headers) ?? {};
  const messageId = readMessageId(headers.messageId);
  if (!messageId) return undefined;
  const type = readText(record.type).toUpperCase();
  const topic = readText(headers.topic);
  if (type === "SYSTEM") {
    if (topic.toLowerCase() !== "ping") return undefined;
    return { code: 200, headers: { messageId, topic }, message: "OK", data: "{}" };
  }
  if (type === "CALLBACK") {
    return { code: 200, headers: { messageId, contentType: "application/json" }, message: "OK", data: "{}" };
  }
  return undefined;
}

export type DingtalkFrameKind = "ping" | "message" | "disconnect" | "unknown";

export type DingtalkFrameInterpretation = {
  kind: DingtalkFrameKind;
  ack?: DingtalkAck;
  data?: Record<string, unknown>;
};

/** 把一帧归类为心跳、业务消息、断开通知或未知，并带上应回的回执。 */
export function interpretDingtalkFrame(frame: unknown): DingtalkFrameInterpretation {
  const record = toRecord(frame);
  if (!record) return { kind: "unknown" };
  const headers = toRecord(record.headers) ?? {};
  const type = readText(record.type).toUpperCase();
  const topic = readText(headers.topic).toLowerCase();
  const ack = buildDingtalkAck(record);
  if (type === "SYSTEM") {
    if (topic === "ping") return { kind: "ping", ack };
    if (topic === "disconnect") return { kind: "disconnect" };
    return { kind: "unknown", ack };
  }
  if (type === "CALLBACK") {
    const data = toRecord(record.data);
    return data ? { kind: "message", ack, data } : { kind: "unknown", ack };
  }
  return { kind: "unknown", ack };
}

/** WS 帧可能是 JSON 文本，也可能已被上游解析成对象。 */
export function parseDingtalkFrame(payload: unknown): Record<string, unknown> | undefined {
  if (isRecord(payload)) return payload;
  const text = typeof payload === "string" ? payload : "";
  if (!text.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export type DingtalkStreamOpenRequest = {
  url: string;
  init: { method: "POST"; headers: Record<string, string>; body: string };
};

export function dingtalkStreamOpenRequest(endpoint: DingtalkEndpoint): DingtalkStreamOpenRequest {
  return {
    url: `${apiBaseUrl(endpoint)}/v1.0/gateway/connections/open`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // 钉钉 Stream 开放连接用 clientId/clientSecret 直接鉴权，不走 accessToken。
        clientId: endpoint.clientId,
        clientSecret: endpoint.clientSecret
      },
      body: JSON.stringify({
        clientId: endpoint.clientId,
        clientSecret: endpoint.clientSecret,
        subscriptions: [{ type: "CALLBACK", topic: DINGTALK_BOT_MESSAGE_TOPIC }],
        ua: DINGTALK_USER_AGENT
      })
    }
  };
}

/** ticket 必须整体编码：它含 URL 保留字符，裸露会截断查询串。 */
export function dingtalkStreamUrl(gatewayEndpoint: string, ticket: string): string {
  const separator = gatewayEndpoint.includes("?") ? "&" : "?";
  return `${gatewayEndpoint}${separator}ticket=${encodeURIComponent(ticket)}`;
}

export type DingtalkStreamOpenResult = { endpoint: string; ticket: string };

async function readJsonBody(response: DingtalkHttpResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function httpFailure(message: string, response: DingtalkHttpResponse, body: unknown): Error {
  const record = isRecord(body) ? body : {};
  const detail = readText(record.code) || readText(record.errmsg) || readText(record.message);
  const suffix = detail ? `：${detail}` : "";
  return new Error(`${message} HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${suffix}`);
}

export async function openDingtalkStream(
  endpoint: DingtalkEndpoint,
  dependencies: DingtalkRequestDependencies = {}
): Promise<DingtalkStreamOpenResult> {
  assertDingtalkEndpoint(endpoint);
  const request = dingtalkStreamOpenRequest(endpoint);
  const fetchImpl = dependencies.fetch ?? defaultFetch;
  const response = await fetchImpl(request.url, request.init);
  const body = await readJsonBody(response);
  if (!response.ok) throw httpFailure("钉钉 Stream 开放连接失败。", response, body);
  const record = toRecord(body) ?? {};
  const gatewayEndpoint = readText(record.endpoint);
  const ticket = readText(record.ticket);
  if (!gatewayEndpoint) throw new Error("钉钉 Stream 开放连接未返回 endpoint。");
  if (!ticket) throw new Error("钉钉 Stream 开放连接未返回 ticket。");
  return { endpoint: gatewayEndpoint, ticket };
}

export type DingtalkStreamSocket = {
  on(event: "open" | "message" | "close" | "error", handler: (...args: unknown[]) => void): unknown;
  send(data: string): void;
  close(): void;
};

export type DingtalkStreamSocketOptions = {
  url: string;
  headers?: Record<string, string>;
};

export type DingtalkStreamSocketFactory = (options: DingtalkStreamSocketOptions) => DingtalkStreamSocket;

const openSockets = new Set<DingtalkStreamSocket>();

function createWebSocketStream(options: DingtalkStreamSocketOptions): DingtalkStreamSocket {
  // Node 全局 WebSocket 不允许设置握手头；钉钉需要自定义握手头，因此必须用 ws。
  const socket = new WebSocket(options.url, {
    handshakeTimeout: 15_000,
    headers: { "User-Agent": DINGTALK_USER_AGENT, ...options.headers }
  });
  return socket as unknown as DingtalkStreamSocket;
}

function trackSocket(socket: DingtalkStreamSocket): DingtalkStreamSocket {
  openSockets.add(socket);
  const forget = () => { openSockets.delete(socket); };
  socket.on("close", forget);
  socket.on("error", forget);
  return socket;
}

let socketFactory: DingtalkStreamSocketFactory = createWebSocketStream;

export function setDingtalkStreamSocketFactory(factory: DingtalkStreamSocketFactory): void {
  socketFactory = factory;
}

export function resetDingtalkStreamSocketFactory(): void {
  socketFactory = createWebSocketStream;
}

export function createDingtalkStreamSocket(options: DingtalkStreamSocketOptions): DingtalkStreamSocket {
  return trackSocket(socketFactory(options));
}

// ---- 外发 ----------------------------------------------------------------

export function buildDingtalkTextPayload(content: string): { msgtype: "text"; text: { content: string } } {
  return { msgtype: "text", text: { content } };
}

export type DingtalkBatchSendBody = {
  robotCode: string;
  userIds: string[];
  msgKey: "sampleText";
  msgParam: string;
};

/** msgParam 是 JSON 字符串而不是对象，钉钉按字符串二次解析。 */
export function buildDingtalkBatchSendBody(input: { robotCode: string; userId: string; content: string }): DingtalkBatchSendBody {
  return {
    robotCode: input.robotCode,
    userIds: [input.userId],
    msgKey: "sampleText",
    msgParam: JSON.stringify({ content: input.content })
  };
}

type CachedAccessToken = { token: string; expiresAt: number };

const accessTokens = new Map<string, CachedAccessToken>();

export function resetDingtalkAccessTokens(): void {
  accessTokens.clear();
}

async function accessTokenFor(
  endpoint: DingtalkEndpoint,
  dependencies: DingtalkRequestDependencies
): Promise<string> {
  const base = apiBaseUrl(endpoint);
  const key = `${base}\n${endpoint.clientId}`;
  const now = (dependencies.now ?? Date.now)();
  const cached = accessTokens.get(key);
  if (cached && cached.expiresAt > now) return cached.token;
  const fetchImpl = dependencies.fetch ?? defaultFetch;
  const response = await fetchImpl(`${base}/v1.0/oauth2/accessToken`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ appKey: endpoint.clientId, appSecret: endpoint.clientSecret })
  });
  const body = await readJsonBody(response);
  if (!response.ok) throw httpFailure("获取钉钉 accessToken 失败。", response, body);
  const record = toRecord(body) ?? {};
  const token = readText(record.accessToken);
  if (!token) throw new Error("获取钉钉 accessToken 失败：响应缺少 accessToken。");
  const expireIn = Number(record.expireIn);
  const ttl = Number.isFinite(expireIn) && expireIn > 0 ? expireIn : ACCESS_TOKEN_DEFAULT_TTL_SECONDS;
  const lifetime = Math.max(0, ttl - ACCESS_TOKEN_TTL_MARGIN_SECONDS);
  accessTokens.set(key, { token, expiresAt: now + lifetime * 1000 });
  return token;
}

/** 群 Webhook 与部分机器人响应不带消息 ID，用本地 ID 兜底，前缀标明来源便于排障。 */
export function localDingtalkMessageId(method: "webhook" | "robot"): string {
  return `dingtalk-${method}-${randomUUID()}`;
}

async function sendViaWebhook(
  endpoint: DingtalkEndpoint,
  content: string,
  dependencies: DingtalkRequestDependencies
): Promise<DingtalkSendResult> {
  const fetchImpl = dependencies.fetch ?? defaultFetch;
  const response = await fetchImpl(endpoint.webhookUrl!.trim(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildDingtalkTextPayload(content))
  });
  const body = await readJsonBody(response);
  if (!response.ok) throw httpFailure("钉钉 Webhook 发送失败。", response, body);
  const record = toRecord(body) ?? {};
  const errcode = Number(record.errcode);
  if (Number.isFinite(errcode) && errcode !== 0) {
    throw new Error(`钉钉 Webhook 返回错误 ${errcode}：${readText(record.errmsg) || "未知原因"}`);
  }
  // 群自定义机器人只回 {"errcode":0,"errmsg":"ok"}，没有平台消息 ID。
  return { method: "webhook", messageId: localDingtalkMessageId("webhook"), raw: body };
}

async function sendViaRobot(
  endpoint: DingtalkEndpoint,
  params: DingtalkSendParams,
  content: string,
  dependencies: DingtalkRequestDependencies
): Promise<DingtalkSendResult> {
  assertDingtalkEndpoint(endpoint);
  const robotCode = (endpoint.robotCode || "").trim();
  if (!robotCode) {
    throw new Error("缺少钉钉机器人 Code（dingtalkRobotCode），无法通过机器人接口外发。");
  }
  const userId = (params.userId || "").trim();
  if (!userId) {
    throw new Error("钉钉机器人接口需要接收人 userId（钉钉单聊对象），当前请求缺少 userId。");
  }
  const token = await accessTokenFor(endpoint, dependencies);
  const fetchImpl = dependencies.fetch ?? defaultFetch;
  const response = await fetchImpl(`${apiBaseUrl(endpoint)}/v1.0/robot/oToMessages/batchSend`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-acs-dingtalk-access-token": token },
    body: JSON.stringify(buildDingtalkBatchSendBody({ robotCode, userId, content }))
  });
  const body = await readJsonBody(response);
  if (!response.ok) throw httpFailure("钉钉机器人消息发送失败。", response, body);
  const record = toRecord(body) ?? {};
  const invalid = Array.isArray(record.invalidStaffIdList) ? record.invalidStaffIdList : [];
  if (invalid.length) {
    throw new Error(`钉钉机器人消息发送失败：无效接收人 ${invalid.map(item => String(item)).join("、")}`);
  }
  const messageId = readText(record.processQueryKey) || localDingtalkMessageId("robot");
  return { method: "robot", messageId, raw: body };
}

/**
 * 外发入口。
 *
 * 配置了会话 Webhook 时优先走 Webhook（群自定义机器人，不消耗 accessToken）；
 * 否则用机器人单聊批量发送，按 appKey/appSecret 换 token 并缓存到过期前 5 分钟。
 */
export async function sendDingtalkMessage(
  endpoint: DingtalkEndpoint,
  params: DingtalkSendParams,
  dependencies: DingtalkRequestDependencies = {}
): Promise<DingtalkSendResult> {
  const content = (params.text || "").trim();
  if (!content) throw new Error("缺少钉钉消息正文。");
  if (!endpoint.clientId?.trim() || !endpoint.clientSecret?.trim()) {
    // Webhook 外发本身不需要凭据，但端点整体未配置时必须明确失败而不是静默降级。
    if (!endpoint.webhookUrl?.trim()) assertDingtalkEndpoint(endpoint);
  }
  if (endpoint.webhookUrl?.trim()) return sendViaWebhook(endpoint, content, dependencies);
  return sendViaRobot(endpoint, params, content, dependencies);
}

/** 释放本实现缓存的连接与 token；只影响钉钉自己的资源。 */
export function disposeDingtalkClients(): void {
  for (const socket of [...openSockets]) {
    openSockets.delete(socket);
    try {
      socket.close();
    } catch {
      // 关闭失败说明连接已经不可用，缓存已清理即可。
    }
  }
  accessTokens.clear();
}

// ---- Agent 主动发送形态 --------------------------------------------------

/**
 * Agent 主动发送的最小文本形态。
 *
 * 宿主 `listAgentSendVariants` 只扫描 egress 服务的 `sendVariants`；没有这份声明，
 * Agent 既不能主动发消息，也不能回复钉钉。定义放在本模块是为了让单测能在不导入
 * 宿主配置的前提下核对 type / operation / readText；`dingtalkVariant.ts` 负责把它
 * 与端点配置装配成 egress 服务上的可调用操作。
 */
export const dingtalkTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "dingtalk.text",
  contractVersion: 1,
  description: "向指定钉钉会话发送纯文本。群聊用群会话 ID（走群 Webhook）；单聊需要 userId（走机器人接口）。",
  operation: "sendDingtalkTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" },
      userId: { type: "string", pattern: "\\S" }
    }
  },
  dataSchema: {
    type: "object",
    additionalProperties: false,
    required: ["text"],
    properties: { text: { type: "string", pattern: "\\S" } }
  },
  readText: data => String(data.text ?? "")
});

/** 宿主把 params（target / conversationId / userId）整体作为 input.target 传入。 */
export type DingtalkTextVariantInput = {
  target: Readonly<Record<string, unknown>>;
  data: Readonly<Record<string, unknown>>;
};

export type DingtalkTextVariantResult = {
  messageId: string;
  conversationKey: string;
  target: { targetType: "group" | "private"; groupId?: string; userId?: string };
};

export type DingtalkTextVariantSend = (
  endpoint: DingtalkEndpoint,
  params: DingtalkSendParams
) => Promise<DingtalkSendResult>;

export type DingtalkTextVariantDependencies = {
  endpoint: () => DingtalkEndpoint;
  /** 注入假发送函数用于单测；生产路径用 sendDingtalkMessage。 */
  send?: DingtalkTextVariantSend;
};

export function createDingtalkTextVariantSender(
  dependencies: DingtalkTextVariantDependencies
): (input: DingtalkTextVariantInput) => Promise<DingtalkTextVariantResult> {
  const send = dependencies.send ?? sendDingtalkMessage;
  return async function sendDingtalkTextVariant(input) {
    const conversationId = String(input.target?.conversationId ?? "").trim();
    if (!conversationId) throw new Error("缺少钉钉目标会话 ID（conversationId）。");
    const text = String(input.data?.text ?? "");
    if (!text.trim()) throw new Error("缺少钉钉消息正文（text）。");
    const userId = String(input.target?.userId ?? "").trim();
    const result = await send(dependencies.endpoint(), {
      conversationId,
      chatId: conversationId,
      userId: userId || undefined,
      text
    });
    const messageId = String(result.messageId ?? "").trim();
    if (!messageId) throw new Error("钉钉消息已发送但未返回 messageId。");
    // 回执目标按实际发送通道标注：Webhook 只能发群，机器人接口是单聊投递。
    return {
      messageId,
      conversationKey: conversationId,
      target: result.method === "webhook"
        ? { targetType: "group", groupId: conversationId }
        : { targetType: "private", ...(userId ? { userId } : {}) }
    };
  };
}
