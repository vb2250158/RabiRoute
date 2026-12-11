import fs from "node:fs";
import path from "node:path";
import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  readTeamsServiceUrl,
  readTeamsSettings,
  sendTeamsMessage,
  teamsEndpointFromSettings,
  type TeamsEndpoint,
  type TeamsSendParams,
  type TeamsSendResult,
  type TeamsSettings
} from "./teams.js";

/**
 * Route-owned Teams fields are injected into the host config namespace. This is
 * the same reader the inbound adapter uses, so a reply always leaves from the
 * bot that received the conversation.
 */
export function teamsRouteSettings(): TeamsSettings {
  return readTeamsSettings(config as unknown as Record<string, unknown>);
}

export function teamsVariantEndpoint(settings: TeamsSettings = teamsRouteSettings()): TeamsEndpoint {
  return teamsEndpointFromSettings(settings);
}

/** Reads the conversation → serviceUrl map the inbound adapter publishes. */
export function readTeamsConversationServiceUrls(dataDir: string): Record<string, string> {
  const statusPath = path.join(dataDir, "gateway-status.json");
  let status: unknown;
  try {
    status = JSON.parse(fs.readFileSync(statusPath, "utf8"));
  } catch {
    return {};
  }
  if (!status || typeof status !== "object") return {};
  const record = status as Record<string, any>;
  const adapter = record.messageAdapters?.teams ?? record.teams;
  const map = adapter?.conversationServiceUrls;
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const urls: Record<string, string> = {};
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim()) urls[key] = value.trim();
  }
  return urls;
}

export type TeamsVariantTarget = { conversationId: string; serviceUrl: string };

/**
 * Teams addresses replies with the Bot Framework conversation id and requires
 * that conversation's serviceUrl. Session keys (`dm:` / `conv:`) are accepted
 * because that is what routing exposes, and are mapped back to the raw id.
 */
export function resolveTeamsVariantTarget(conversationId: string, dataDir: string): TeamsVariantTarget {
  const id = String(conversationId ?? "").trim();
  if (!id) throw new Error("缺少 Teams 目标会话 conversationId。");
  const urls = readTeamsConversationServiceUrls(dataDir);
  const exact = urls[id] || readTeamsServiceUrl(id);
  if (exact) return { conversationId: id, serviceUrl: exact };
  const raw = id.replace(/^(?:dm|conv):/i, "");
  if (raw !== id) {
    const alias = urls[raw] || readTeamsServiceUrl(raw);
    if (alias) return { conversationId: raw, serviceUrl: alias };
  }
  throw new Error("缺少该会话的 serviceUrl，请先收到一次该会话的消息");
}

/** Declares the one send shape the host needs to let an Agent message Teams. */
export const teamsTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "teams.text",
  contractVersion: 1,
  description: "向指定 Microsoft Teams 会话发送纯文本。需要确切的会话 ID，且该会话此前收到过至少一条消息。",
  operation: "sendTeamsTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" }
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

export type TeamsTextVariantDependencies = {
  endpoint?: () => TeamsEndpoint;
  settings?: () => TeamsSettings;
  dataDir?: () => string;
  send?: (endpoint: TeamsEndpoint, params: TeamsSendParams) => Promise<TeamsSendResult>;
};

export async function sendTeamsTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: TeamsTextVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const requestedConversationId = String(input.target?.conversationId ?? "").trim();
  const text = String(input.data?.text ?? "");
  if (!requestedConversationId) throw new Error("缺少 Teams 目标会话 conversationId。");
  if (!text.trim()) throw new Error("缺少 Teams 消息正文 text。");
  const settings = dependencies.settings?.() ?? teamsRouteSettings();
  const endpoint = dependencies.endpoint?.() ?? teamsEndpointFromSettings(settings);
  const dataDir = dependencies.dataDir?.() ?? config.dataDir;
  const target = resolveTeamsVariantTarget(requestedConversationId, dataDir);
  const result = await (dependencies.send ?? sendTeamsMessage)(endpoint, {
    conversationId: target.conversationId,
    serviceUrl: target.serviceUrl,
    text,
    allowedServiceUrlPrefixes: settings.allowedServiceUrlPrefixes
  });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("Teams 未返回消息 ID。");
  return { messageId, conversationKey: target.conversationId };
}
