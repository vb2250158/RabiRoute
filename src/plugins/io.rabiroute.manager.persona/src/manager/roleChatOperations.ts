import fs from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { appendRoleChat, findRoleChatMessage, roleChatAttachmentPath, storeRoleChatAttachment, ROLE_CHAT_ATTACHMENT_LIMIT,
  type RoleChatMessage, type RoleChatPage, type RoleChatPageOptions } from "@rabiroute/host-api/roleChatLedger";
import { ROLE_PANEL_ADAPTER_TYPE, ROLE_PANEL_ROUTE_KIND, ROLE_PANEL_TARGET_TYPE } from "@rabiroute/host-api/shared/rolePanelMessage";
import { sanitizeRoleId } from "@rabiroute/host-api/shared/routeIdentity";
import { resolvePrimaryAgentTarget } from "@rabiroute/host-api/shared/routeAgentTargets";
import { isCodexTaskId } from "@rabiroute/host-api/codexTaskIdentity";
import { isDshSessionId } from "@rabiroute/host-api/shared/dshSessionIdentity";
import { beginRoleWork } from "@rabiroute/host-api/roleLifecycle";
import type { ApiOperationContract, ApiOperationDefinition, ApiOperationInput, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import type { GatewayRuntime } from "@rabiroute/host-api/manager/runtimeRegistry";
import { roleMessageTargetCurrent, type RolePanelDelivery } from "./rolePanelDelivery.js";
import { preparePersonaResourceAdmission, type PersonaResourceIdentity } from "./personaResourceAdmission.js";

type Owner = {
  roleDirectory(roleId: string): string;
  read(directory: string, query: RoleChatPageOptions, signal?: AbortSignal): Promise<RoleChatPage>;
  route(roleId: string): GatewayRuntime | undefined;
  deliver: RolePanelDelivery;
  broadcastPhone(runtime: GatewayRuntime, messageId: string): Promise<void>;
  identity(): PersonaResourceIdentity;
  publish(event: string, data: unknown): void;
  isReadOnly(): boolean;
};

const maxFile = ROLE_CHAT_ATTACHMENT_LIMIT;
const token = /^[A-Za-z0-9._:-]{1,160}$/;
const mediaId = /^[a-f0-9]{64}$/;
const object = { type: "object" } as const;
const json = { mediaType: "application/json", schema: object };
const listResponse = { mediaType: "application/json", schema: { ...object, properties: {
  data: { ...object, properties: {
    progressSource: { type: ["object", "null"], additionalProperties: false, required: ["provider", "sessionId", "routeId"],
      properties: { provider: { type: "string", enum: ["codex", "dsh"] }, sessionId: { type: "string" }, routeId: { type: "string" } } }
  } }
} } };
const binary = { mediaType: "application/octet-stream", binary: { maxBytes: maxFile } };
const none = { kind: "none" } as const;

// Only the primary local conversation can be addressed by the native history readers.
// Never fall back to another configured adapter, a bot name or an instance's local namesake.
function progressSource(runtime: GatewayRuntime | undefined) {
  const definition = runtime?.definition;
  if (!definition || definition.enabled === false || definition.agentRoleDeviceId) return null;
  const target = resolvePrimaryAgentTarget(definition);
  if (!target || target.binding) return null;
  const routeId = definition.routeProfiles?.[0]?.id ?? definition.id;
  if (!routeId) return null;
  if (target.provider === "codex") {
    const sessionId = definition.codexThreadId?.trim();
    return isCodexTaskId(sessionId) ? { provider: target.provider, sessionId, routeId } : null;
  }
  const sessionId = definition.dshSessionId?.trim();
  if (target.provider !== "dsh" || definition.dshPrimaryBot || !sessionId || !isDshSessionId(sessionId)) return null;
  if (definition.dshBaseUrl) {
    const url = URL.parse(definition.dshBaseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
  }
  return { provider: target.provider, sessionId, routeId };
}

export function createRoleChatOperations(owner: Owner): ApiOperationDefinition[] {
  const operation = (id: string, method: ApiOperationContract["method"], suffix: string,
    body: ApiOperationContract["request"]["body"], execute: (input: ApiOperationInput, directory: string, roleId: string, assertCurrent: () => void) => Promise<ApiOperationResult> | ApiOperationResult,
    output: ApiOperationContract["responses"]["200"] = json): ApiOperationDefinition => {
    const bind = (input: Omit<ApiOperationInput, "body">) => {
      const assertCurrent = preparePersonaResourceAdmission(input.request, input.signal, owner.identity);
      const roleId = sanitizeRoleId(input.path.roleId);
      if (!roleId || roleId !== input.path.roleId) return { status: 400, body: { code: -1, message: "Invalid role." } };
      if (method !== "GET" && owner.isReadOnly()) return { status: 403, body: { code: -1, message: "The Manager is read-only." } };
      const directory = owner.roleDirectory(roleId);
      return async (parsed: ApiOperationInput) => {
        try {
          if (!(await fs.stat(directory)).isDirectory()) return { status: 404, body: { code: -1, message: "Role not found." } };
          const release = method === "POST" && id !== "changed" ? await beginRoleWork(directory) : undefined;
          try {
            assertCurrent();
            return await execute(parsed, directory, roleId, assertCurrent);
          } finally {
            await release?.();
          }
        } catch (error) {
          parsed.signal?.throwIfAborted();
          const fault = error as Error & { code?: string; statusCode?: number };
          const status = fault.code === "ENOENT" ? 404 : fault.statusCode ?? 503;
          return { status, body: { code: -1, message: fault.code ? "Role chat storage unavailable." : fault.message } };
        }
      };
    };
    return {
      contract: {
        operationId: "manager.role-chat." + id, contractVersion: id === "list" ? "1.1.0" : "1.0.0",
        method, pathTemplate: "/api/roles/:roleId/role-chat" + suffix, exposure: "public", transport: "http",
        description: id === "list" ? "Read role-owned chat pages, use id for one message or progressSource=true alone for the local primary session reference." : "Role-owned chat " + id,
        request: { path: { ...object, required: suffix.endsWith(":attachmentId") ? ["roleId", "attachmentId"] : ["roleId"],
          properties: { roleId: { type: "string" }, ...(suffix.endsWith(":attachmentId") && { attachmentId: { type: "string" } }) } },
          query: id === "list" ? { ...object, properties: { id: { type: "string" },
            progressSource: { type: "string", enum: ["true"], description: "Exclusive lookup, without id, summary, before, after or limit." }
          } } : object, headers: object, body },
        responses: { "200": output, "400": json, "403": json, "404": json, "409": json, "413": json, "503": json },
        effects: { mode: method === "GET" ? "read" : "role-chat", description: "Use the selected role directory and its original authorization." },
        recovery: { strategy: method === "GET" ? "repeatable-read" : "stable-message-id", description: "A repeated message ID returns its committed chat row without redispatching an Agent turn." },
        validators: [{ id: "role-chat-owner", description: "Bind role identity and connection before accessing chat messages or role-owned media. Check the original recipient before recording a new message." }]
      },
      prepare: bind,
      handler: async input => {
        const prepared = bind(input);
        return typeof prepared === "function" ? prepared(input) : prepared;
      }
    };
  };
  return [
    operation("list", "GET", "", none, async ({ url, signal }, directory, roleId, assertCurrent) => {
      if (url.searchParams.has("progressSource")) {
        if (url.searchParams.get("progressSource") !== "true" || url.searchParams.getAll("progressSource").length !== 1
          || [...url.searchParams.keys()].some(key => key !== "progressSource" && key !== "webgui_token")) {
          return { status: 400, body: { code: -1, message: "Invalid role chat progress source lookup." } };
        }
        const source = progressSource(owner.route(roleId));
        assertCurrent();
        return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: { progressSource: source } } };
      }
      const id = url.searchParams.get("id");
      if (id !== null) {
        if (!token.test(id) || url.searchParams.getAll("id").length !== 1 || url.searchParams.has("after")
          || url.searchParams.has("before") || url.searchParams.has("summary")) {
          return { status: 400, body: { code: -1, message: "Invalid exact message lookup." } };
        }
        const row = findRoleChatMessage(directory, id);
        assertCurrent();
        if (!row) return { status: 404, body: { code: -1, message: "Role chat message not found." } };
        return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: { messages: [row], hasMore: false } } };
      }
      const cursor = (key: string) => {
        const raw = url.searchParams.get(key);
        if (raw === null) return undefined;
        const value = Number(raw);
        if (!Number.isSafeInteger(value) || value < 0) throw Object.assign(new Error("Invalid message cursor."), { statusCode: 400 });
        return value;
      };
      const preview = url.searchParams.get("summary") === "true";
      const data = await owner.read(directory,
        { before: cursor("before"), after: cursor("after"), limit: preview ? 1 : Number(url.searchParams.get("limit")) || 40 }, signal);
      assertCurrent();
      if (preview) data.messages = data.messages.map(row => ({ ...row, text: row.text.slice(0, 320) }));
      return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data } };
    }, listResponse),
    operation("send", "POST", "", { kind: "json", maxBytes: 96 * 1024, schema: object }, async ({ body }, directory, roleId, assertCurrent) => {
      const input = body as { id?: unknown; text?: unknown; attachments?: unknown };
      if (typeof input.id !== "string" || !token.test(input.id) || !input.id.startsWith("web-")) {
        return { status: 400, body: { code: -1, message: "Invalid client message ID." } };
      }
      const replay = findRoleChatMessage(directory, input.id);
      if (replay) return { status: 200, body: { code: 0, data: { row: replay, delivery: "recorded" } } };
      const runtime = owner.route(roleId);
      if (!runtime) return { status: 404, body: { code: -1, message: "No enabled Route belongs to this role." } };
      const text = typeof input.text === "string" ? input.text.trim() : "";
      const files = Array.isArray(input.attachments) ? input.attachments : [];
      if ((!text && !files.length) || files.length > 8) return { status: 400, body: { code: -1, message: "Provide text or up to eight attachments." } };
      const captured = { ...runtime, definition: structuredClone(runtime.definition) };
      const attachments = await Promise.all(files.map(async (item: { id?: unknown; name?: unknown; kind?: unknown }) => {
        if (!item || typeof item.id !== "string" || !mediaId.test(item.id) || typeof item.name !== "string" || !item.name.trim() || item.name.length > 255) {
          throw Object.assign(new Error("Invalid attachment."), { statusCode: 400 });
        }
        const file = roleChatAttachmentPath(directory, item.id);
        const info = await fs.lstat(file);
        if (!info.isFile() || info.nlink !== 1) throw Object.assign(new Error("Attachment is unavailable."), { statusCode: 404 });
        const kind = item.kind === "image" || item.kind === "voice" ? item.kind : "file";
        const url = `/api/roles/${encodeURIComponent(roleId)}/role-chat/attachments/${item.id}`;
        return { kind: kind as "image" | "voice" | "file", name: item.name, size: info.size, url, path: file };
      }));
      assertCurrent();
      if (owner.route(roleId) !== runtime || !roleMessageTargetCurrent(captured, runtime, true)) {
        return { status: 409, body: { code: -1, message: "The role's Route or primary Agent changed." } };
      }
      const message: RoleChatMessage = { id: input.id, time: Date.now(), direction: "user", text,
        attachments: attachments.map(({ path: _localPath, ...attachment }) => attachment) };
      const { row, inserted } = appendRoleChat(directory, message);
      if (!inserted) return { status: 200, body: { code: 0, data: { row, delivery: "recorded" } } };
      owner.publish("role_chat_changed", { roleId, cursor: row.cursor });
      void owner.broadcastPhone(runtime, row.id).catch(error => console.warn("[role-chat] Phone broadcast unavailable:", (error as Error).message));
      const gatewayId = runtime.definition.id;
      const routeProfileId = runtime.definition.routeProfiles?.[0]?.id ?? gatewayId;
      try {
        await owner.deliver(runtime, row.id, text, attachments, {
          messageId: row.id, roleId, runtimeRouteId: gatewayId, gatewayId, routeProfileId, routeKind: ROLE_PANEL_ROUTE_KIND,
          adapterType: ROLE_PANEL_ADAPTER_TYPE, targetType: ROLE_PANEL_TARGET_TYPE, roleChat: true
        });
        return { status: 200, body: { code: 0, data: { row, delivery: "delivered" } } };
      } catch {
        return { status: 200, body: { code: 0, data: { row, delivery: "unconfirmed" } } };
      }
    }),
    operation("attachment.upload", "POST", "/attachments", { kind: "binary", maxBytes: maxFile,
      mediaType: "application/octet-stream", rules: ["Role-owned chat attachment, addressed by SHA-256."] }, async ({ body }, directory, _roleId, assertCurrent) => {
      const id = await storeRoleChatAttachment(directory, body as IncomingMessage, assertCurrent);
      return { status: 200, body: { code: 0, data: { id } } };
    }),
    operation("attachment.read", "GET", "/attachments/:attachmentId", none, async ({ path: params }, directory, _roleId, assertCurrent) => {
      if (!mediaId.test(params.attachmentId)) return { status: 400, body: { code: -1, message: "Invalid attachment." } };
      const file = roleChatAttachmentPath(directory, params.attachmentId);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFile) return { status: 404, body: { code: -1, message: "Attachment is unavailable." } };
      const bytes = await fs.readFile(file);
      assertCurrent();
      return { status: 200, body: bytes, headers: { "content-type": "application/octet-stream", "content-disposition": "attachment", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" } };
    }, binary),
    operation("changed", "POST", "/changed", { kind: "json", maxBytes: 1024, schema: object }, ({ body, request }, directory, roleId) => {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress || "")) {
        return { status: 403, body: { code: -1, message: "Role chat notifications originate on the role owner." } };
      }
      const id = (body as { id?: unknown }).id;
      const row = typeof id === "string" && token.test(id) ? findRoleChatMessage(directory, id) : undefined;
      if (!row) return { status: 404, body: { code: -1, message: "Message not found." } };
      owner.publish("role_chat_changed", { roleId, cursor: row.cursor });
      return { status: 200, body: { code: 0 } };
    })
  ];
}
