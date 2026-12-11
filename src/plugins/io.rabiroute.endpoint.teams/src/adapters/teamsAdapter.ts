import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type AdapterLogInput } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import type {
  ApiExternalListenerDefinition,
  ApiExternalListenerRegistration
} from "@rabiroute/host-api/manager/apiExternalListenerBinding";
import { getGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  assertTeamsEndpoint,
  createTeamsActivityDeduplicator,
  isAllowedTeamsServiceUrl,
  mergeTeamsConversationServiceUrls,
  normalizeTeamsError,
  parseTeamsActivityBody,
  readTeamsBearerToken,
  readTeamsSettings,
  recordFromTeamsActivity,
  rememberTeamsServiceUrl,
  type TeamsActivity,
  type TeamsMessageRecord,
  type TeamsSettings
} from "../teams.js";

const TEAMS_ORIGIN = "http://127.0.0.1";
const TEAMS_BIND_HOST = "127.0.0.1";
const MAX_CALLBACK_BYTES = 1024 * 1024;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
/** The host routes every endpoint package through one generic kind. */
const TEAMS_ROUTE_KIND = "endpoint_message" as unknown as Parameters<typeof forwardMessageWithCompletion>[0];

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  httpCallbacks?: Record<string, Record<string, unknown>>;
  teams?: Record<string, unknown>;
  [key: string]: unknown;
};

function gatewayStatusPath(dataDir: string): string {
  return path.join(dataDir, "gateway-status.json");
}

function readGatewayStatus(dataDir: string): GatewayStatus {
  const statusPath = gatewayStatusPath(dataDir);
  if (!fs.existsSync(statusPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statusPath, "utf8")) as GatewayStatus;
  } catch {
    // A malformed status must not stop the adapter; the next patch rewrites it.
    return {};
  }
}

function writeGatewayStatus(nextStatus: GatewayStatus, dataDir: string): void {
  const statusPath = gatewayStatusPath(dataDir);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(statusPath, JSON.stringify(nextStatus, null, 2), "utf8");
    recordDataMutationAudit({ group: "gateway", event: "teams_adapter_status_committed", owner: "teams-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "teams" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "teams_adapter_status_write_failed", owner: "teams-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "teams" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

/** Keeps the top-level `teams` mirror and the published callback address that the Route card reads. */
function patchTeamsStatus(patch: Record<string, unknown>, dataDir: string, now = new Date()): void {
  const status = readGatewayStatus(dataDir);
  const next: Record<string, unknown> = {
    ...(status.messageAdapters?.teams ?? {}),
    ...patch,
    type: "teams",
    updatedAt: now.toISOString()
  };
  const callbackPort = Number(next.callbackPort);
  const callbackPath = typeof next.callbackPath === "string" ? next.callbackPath : "";
  writeGatewayStatus({
    ...status,
    pid: process.pid,
    updatedAt: now.toISOString(),
    gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
    teams: { ...status.teams, ...next },
    httpCallbacks: {
      ...status.httpCallbacks,
      teams: {
        ...status.httpCallbacks?.teams,
        ...(Number.isSafeInteger(callbackPort) && callbackPort > 0 && callbackPath
          ? { port: callbackPort, path: callbackPath, url: `http://127.0.0.1:${callbackPort}${callbackPath}` }
          : {})
      }
    },
    messageAdapters: { ...status.messageAdapters, teams: next }
  }, dataDir);
}

export type TeamsAdapterSettings = TeamsSettings;

/** Route transport values arrive through the host config proxy; nothing is read from the environment here. */
export function readTeamsAdapterSettings(source: Record<string, unknown> = config as unknown as Record<string, unknown>): TeamsAdapterSettings {
  return readTeamsSettings(source);
}

export type TeamsRecordDisposition = "forwarded" | "record_only";

export type TeamsDispatchHandlers = {
  forward?: (record: TeamsMessageRecord, values: ForwardTemplateValues) => unknown | Promise<unknown>;
  recordOnly?: (record: TeamsMessageRecord) => unknown | Promise<unknown>;
};

export function createTeamsDispatcher(handlers: TeamsDispatchHandlers = {}) {
  const forward = handlers.forward ?? ((record: TeamsMessageRecord, values: ForwardTemplateValues) =>
    forwardMessageWithCompletion(TEAMS_ROUTE_KIND, record as unknown as Parameters<typeof forwardMessageWithCompletion>[1], values));
  const recordOnly = handlers.recordOnly ?? ((record: TeamsMessageRecord) =>
    recordMessageContextOnly(TEAMS_ROUTE_KIND, record as unknown as Parameters<typeof recordMessageContextOnly>[1]));
  /**
   * Bot echoes stay conversation evidence so an Agent is never woken by its own
   * reply; every other accepted activity goes through the ordinary routing path.
   */
  return async function dispatch(record: TeamsMessageRecord, values: ForwardTemplateValues): Promise<TeamsRecordDisposition> {
    if (record.isSelf) {
      await recordOnly(record);
      return "record_only";
    }
    await forward(record, values);
    return "forwarded";
  };
}

function teamsListenerBinding(port: number, hostname = TEAMS_BIND_HOST): ApiExternalListenerDefinition {
  const addressHost = ["0.0.0.0", "::", "[::]"].includes(hostname) ? undefined
    : new URL(`http://${hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname}`).hostname;
  return {
    listenerId: `gateway.teams.${port}.callback`,
    address: { protocol: "http", port, ...(addressHost ? { hostname: addressHost } : {}) },
    protocol: "teams-bot-framework-v3",
    invocation: "discovery-only",
    authentication: {
      kind: "native",
      description: "Bot Framework bearer header presence and Bot Framework serviceUrl allowlist; the bot password never authenticates this callback and full JWT signature verification is not implemented."
    }
  };
}

function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  if (!server.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export type TeamsAdapterDependencies = {
  settings?: () => TeamsAdapterSettings;
  dataDir?: () => string;
  memoryDataDir?: () => string;
  now?: () => Date;
  createServer?: (requestListener: http.RequestListener) => http.Server;
  dispatchHandlers?: TeamsDispatchHandlers;
  listeners?: () => {
    registerExternalListener(instanceId: string, definition: ApiExternalListenerDefinition): ApiExternalListenerRegistration;
    operationId?(localName: string): string;
  } | undefined;
  appendLog?: (record: AdapterLogInput, dataDir: string) => void;
};

type TeamsLifecycle = {
  active: boolean;
  dataDir(): string;
  memoryDataDir(): string;
  now(): Date;
};

export function createTeamsAdapter(dependencies: TeamsAdapterDependencies = {}): MessageAdapter {
  return {
    type: "teams",
    start(startup) {
      let settings: TeamsAdapterSettings;
      try {
        settings = dependencies.settings?.() ?? readTeamsAdapterSettings();
      } catch (error) {
        // A missing route projection must still produce a visible failure, never a throw.
        settings = { appId: "", appPassword: "", tenantId: "", webhookPort: 0, webhookPath: "/teams", allowedServiceUrlPrefixes: [] };
      }
      const lifecycle: TeamsLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        memoryDataDir: dependencies.memoryDataDir ?? (() => config.memoryDataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const appendLog = (record: AdapterLogInput) => {
        (dependencies.appendLog ?? ((entry, dataDir) => appendAdapterLogToDir("teams", entry, dataDir)))(record, lifecycle.dataDir());
      };
      const patchRuntimeStatus = (patch: Record<string, unknown>, now = lifecycle.now()) => {
        try {
          patchTeamsStatus(patch, lifecycle.dataDir(), now);
        } catch (error) {
          console.error("Failed to update Teams runtime status", error);
        }
      };
      const appendRuntimeLog = (record: AdapterLogInput) => {
        try {
          appendLog(record);
        } catch (error) {
          console.error("Failed to append Teams runtime log", error);
        }
      };

      patchRuntimeStatus({ listenerReady: false, listenerLeaseId: "", callbackPath: settings.webhookPath });

      let missing: string[];
      try {
        assertTeamsEndpoint({ appId: settings.appId, appPassword: settings.appPassword });
        missing = [];
      } catch {
        missing = [!settings.appId ? "teamsAppId" : "", !settings.appPassword ? "teamsAppPassword" : ""].filter(Boolean);
      }
      if (missing.length > 0) {
        lifecycle.active = false;
        const message = "Teams 消息端缺少机器人凭据：需要 App ID（teamsAppId）和 App Password（teamsAppPassword）。";
        patchRuntimeStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, message, lastError: message, missing }, lifecycle.now());
        appendRuntimeLog({ level: "error", event: "missing_config", message, data: { missing } });
        console.error(message);
        return () => {};
      }

      const dispatch = createTeamsDispatcher(dependencies.dispatchHandlers);
      const dedupe = createTeamsActivityDeduplicator();
      const pending = new Set<Promise<TeamsRecordDisposition>>();

      const track = (task: Promise<TeamsRecordDisposition>) => {
        pending.add(task);
        void task.then(
          () => { pending.delete(task); },
          error => {
            pending.delete(task);
            try {
              appendRuntimeLog({ level: "error", event: "record_context_failed", message: normalizeTeamsError(error) });
            } catch (logError) {
              console.error("Failed to record the Teams routing error", logError);
            }
          }
        );
      };

      const owner = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
        const respond = (statusCode: number, headers: Record<string, string> = JSON_HEADERS) => response.writeHead(statusCode, headers);
        if (!lifecycle.active) {
          respond(503).end(JSON.stringify({ error: "Teams endpoint is stopping." }));
          return;
        }
        const requestPath = new URL(request.url ?? "/", TEAMS_ORIGIN).pathname;
        if (request.method !== "POST" || requestPath !== settings.webhookPath) {
          request.resume();
          respond(404).end(JSON.stringify({ error: "Unknown Teams callback path." }));
          return;
        }

        // Only the presence of the Bot Framework bearer header is enforced (see README
        // risk note). Reject before buffering a body from an unauthenticated caller.
        if (!readTeamsBearerToken(headerValue(request.headers.authorization))) {
          request.resume();
          appendRuntimeLog({ level: "warning", event: "callback_rejected", message: "Teams callback without a Bot Framework bearer header." });
          respond(401).end(JSON.stringify({ error: "Missing Bot Framework bearer token." }));
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        try {
          for await (const chunk of request) {
            if (!lifecycle.active) return;
            const bytes = Buffer.from(chunk as Buffer);
            size += bytes.length;
            if (size > MAX_CALLBACK_BYTES) {
              request.resume();
              respond(413).end(JSON.stringify({ error: "Teams callback body is too large." }));
              return;
            }
            chunks.push(bytes);
          }
        } catch (error) {
          appendRuntimeLog({ level: "warning", event: "request_aborted", message: normalizeTeamsError(error) });
          if (!response.headersSent) respond(400).end(JSON.stringify({ error: "Teams callback body was not received." }));
          return;
        }
        if (!lifecycle.active) return;

        let activity: TeamsActivity;
        try {
          activity = parseTeamsActivityBody(Buffer.concat(chunks));
        } catch (error) {
          appendRuntimeLog({ level: "warning", event: "callback_rejected", message: normalizeTeamsError(error) });
          respond(400).end(JSON.stringify({ error: "Teams callback body is not a valid activity." }));
          return;
        }

        const serviceUrl = typeof activity.serviceUrl === "string" ? activity.serviceUrl.trim() : "";
        if (!isAllowedTeamsServiceUrl(serviceUrl, settings.allowedServiceUrlPrefixes)) {
          appendRuntimeLog({
            level: "warning",
            event: "service_url_rejected",
            message: `Rejected Teams activity with a serviceUrl outside the allowlist: ${serviceUrl.slice(0, 200)}`
          });
          respond(403).end(JSON.stringify({ error: "Teams serviceUrl is not allowlisted." }));
          return;
        }

        const record = recordFromTeamsActivity(activity, {
          identityNamespace: `bot:${settings.appId}`,
          ...(typeof activity.recipient?.id === "string" ? { botUserId: activity.recipient.id } : {}),
          now: lifecycle.now
        });
        if (!record) {
          // Non-message activities (conversation updates, typing) are acknowledged but never routed.
          respond(200).end("{}");
          return;
        }
        if (!dedupe.accept(record.messageId)) {
          appendRuntimeLog({ event: "duplicate_activity_ignored", message: `Ignored a repeated Teams activity ${record.messageId}.` });
          respond(200).end("{}");
          return;
        }

        const rawConversationId = typeof activity.conversation?.id === "string" ? activity.conversation.id.trim() : "";
        rememberTeamsServiceUrl(rawConversationId, serviceUrl);
        rememberTeamsServiceUrl(record.conversationId, serviceUrl);

        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.teams;
        patchRuntimeStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          listenerReady: true,
          egressReady: true,
          lastError: "",
          lastMessageAt: lifecycle.now().toISOString(),
          lastEventId: record.messageId,
          messageCount: Number(current?.messageCount ?? 0) + 1,
          // Out-of-process senders (Agent-initiated sends) read this map instead of the in-process cache.
          conversationServiceUrls: mergeTeamsConversationServiceUrls(current?.conversationServiceUrls, rawConversationId, serviceUrl),
          message: "Teams 回调入口已就绪，最近一条活动已被接受。"
        }, lifecycle.now());
        appendRuntimeLog({
          event: "inbound_message",
          message: record.rawMessage.slice(0, 500),
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            conversationType: activity.conversation?.conversationType,
            senderId: record.senderId,
            isSelf: record.isSelf
          }
        });

        const values: ForwardTemplateValues = {
          teamsConversationId: rawConversationId,
          teamsSessionKey: record.conversationId,
          teamsConversationType: activity.conversation?.conversationType,
          teamsMessageId: record.messageId,
          teamsSenderId: record.senderId,
          teamsSenderName: record.senderName,
          repliedMessageId: record.repliedMessageId
        };
        // Answer within the Bot Framework deadline; the accepted delivery stays tracked by `pending`.
        respond(200).end("{}");
        track(dispatch(record, values));
      };

      const server = (dependencies.createServer ?? http.createServer)((request, response) => {
        void owner(request, response).catch(error => {
          appendRuntimeLog({ level: "error", event: "request_failed", message: normalizeTeamsError(error) });
          if (!response.headersSent) response.writeHead(500, JSON_HEADERS).end(JSON.stringify({ error: "Teams callback handling failed." }));
        });
      });

      let listener: ApiExternalListenerRegistration | undefined;
      let closing: Promise<void> | undefined;
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        try {
          listener?.stopAccepting();
        } catch (error) {
          appendRuntimeLog({ level: "warning", event: "listener_stop_failed", message: normalizeTeamsError(error) });
        }
        const closed = await Promise.allSettled([closeServer(server), Promise.resolve().then(() => listener?.dispose())]);
        const failures = closed.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        // Accepted deliveries must finish before the endpoint releases its state.
        while (pending.size > 0) {
          const drained = await Promise.allSettled([...pending]);
          failures.push(...drained.flatMap(result => result.status === "rejected" ? [result.reason] : []));
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "Teams listener cleanup failed.");
      })();
      startup?.onFailure(closeTransport);

      /** Publication is informational; a missing lease must not stop the callback listener. */
      const registerHttpListener = (port: number): ApiExternalListenerRegistration | undefined => {
        try {
          const runtime = dependencies.listeners ? dependencies.listeners() : getGatewayListenerRuntime();
          if (!runtime) return undefined;
          return runtime.registerExternalListener("endpoint.teams", {
            ...teamsListenerBinding(port, TEAMS_BIND_HOST),
            listenerId: runtime.operationId?.("teams.callback") ?? `gateway.teams.${port}.callback`
          });
        } catch (error) {
          appendRuntimeLog({ level: "warning", event: "listener_publication_skipped", message: normalizeTeamsError(error) });
          return undefined;
        }
      };

      return new Promise<MessageAdapterDispose>((resolve, reject) => {
        let startupSettled = false;
        const reportServerError = (error: Error, event: "listen_error" | "server_error") => {
          if (!lifecycle.active && event === "server_error") return;
          const message = event === "listen_error"
            ? `Teams 回调入口未启动：${error.message}`
            : `Teams 回调入口错误：${error.message}`;
          patchRuntimeStatus({ status: "error", connected: false, listenerReady: false, lastError: error.message, message });
          appendRuntimeLog({ level: "error", event, message });
        };
        const onStartupError = (error: Error) => {
          if (startupSettled) return;
          startupSettled = true;
          lifecycle.active = false;
          reportServerError(error, "listen_error");
          void closeTransport().then(() => reject(error), cleanupError =>
            reject(new AggregateError([error, cleanupError], "Teams startup and listener cleanup failed.")));
        };
        server.once("error", onStartupError);
        server.listen(settings.webhookPort, TEAMS_BIND_HOST, async () => {
          if (startupSettled) return;
          server.off("error", onStartupError);
          const onServerError = (error: Error) => reportServerError(error, "server_error");
          server.on("error", onServerError);
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Teams listener has no TCP address.");
            listener = registerHttpListener(address.port);
            patchRuntimeStatus({
              status: "running",
              connected: true,
              authenticated: false,
              listenerReady: true,
              listenerLeaseId: listener?.binding.leaseId ?? "",
              gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
              egressReady: false,
              callbackPath: settings.webhookPath,
              callbackPort: address.port,
              message: "Teams 回调入口已监听，等待 Bot Framework 投递活动。"
            }, lifecycle.now());
            appendRuntimeLog({ event: "listening", message: `Teams callback listener on ${TEAMS_BIND_HOST}:${address.port}${settings.webhookPath}` });
            startupSettled = true;
            let disposalPromise: Promise<void> | undefined;
            resolve(() => disposalPromise ??= (async () => {
              server.off("error", onServerError);
              await closeTransport();
              appendRuntimeLog({ event: "disabled", message: "Teams adapter disabled" });
              patchRuntimeStatus({
                status: "disabled",
                connected: false,
                authenticated: false,
                listenerReady: false,
                egressReady: false,
                message: "Teams 消息端已停止。",
                callbackPath: settings.webhookPath
              }, lifecycle.now());
            })());
          } catch (error) {
            startupSettled = true;
            server.off("error", onServerError);
            let startupError = error instanceof Error ? error : new Error(String(error));
            try {
              await closeTransport();
            } catch (cleanupError) {
              startupError = new AggregateError([error, cleanupError], "Teams startup and listener cleanup failed.");
            }
            reportServerError(startupError, "listen_error");
            reject(startupError);
          }
        });
      });
    }
  };
}
