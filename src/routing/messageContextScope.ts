import type { ForwardRecord, ForwardRouteKind } from "./types.js";
import {
  messageContextFromHistoryRecord,
  type MessageContextHistoryKind,
  type MessageContextRecord
} from "../messageContextStore.js";
import {
  RECENT_MESSAGE_ENDPOINTS,
  type RecentMessageEndpoint
} from "../shared/gatewayConfigModel.js";

export type ForwardMessageContextScope = {
  record: MessageContextRecord;
  endpoint?: RecentMessageEndpoint;
};

export function messageContextHistoryKindForRouteKind(routeKind: ForwardRouteKind): MessageContextHistoryKind {
  if (routeKind === "private" || routeKind === "qqbot_private" || routeKind === "qqbot_dm") return "private";
  if (["group_message", "direct_at", "direct_reply", "indirect_reply", "qqbot_group", "qqbot_channel", "qqbot_event"].includes(routeKind)) return "group";
  if (routeKind === "wecom_message") return "wecom";
  if (routeKind === "weixin_message") return "private";
  if (routeKind === "feishu_message") return "feishu";
  if (routeKind === "endpoint_message") return "endpoint";
  if (routeKind === "heartbeat") return "heartbeat";
  if (routeKind === "manual_trigger") return "manual_trigger";
  if (routeKind === "role_panel_message") return "role_panel";
  return "voice";
}

export function logicalMessageAdapterForRecord(routeKind: ForwardRouteKind, record: ForwardRecord): string | undefined {
  if ("adapterType" in record && typeof record.adapterType === "string" && record.adapterType.trim()) return record.adapterType.trim();
  if (routeKind === "heartbeat") return "heartbeat";
  if (routeKind === "role_panel_message") return "rolePanel";
  if (routeKind === "wecom_message") return "wecom";
  if (routeKind === "weixin_message") return "weixin";
  if (routeKind === "feishu_message") return "feishu";
  if (routeKind === "endpoint_message") return "endpoint_message";
  if (["group_message", "direct_at", "direct_reply", "indirect_reply", "private"].includes(routeKind)) return "napcat";
  return undefined;
}

export function messageContextScopeForForward(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  values: { gatewayId?: string; routeProfileId?: string } = {}
): ForwardMessageContextScope | undefined {
  if (routeKind === "plan_feedback") return undefined;
  const rawRecord = {
    ...record,
    ...(routeKind === "qqbot_channel" && "channelId" in record ? { groupId: record.channelId } : {}),
    ...(routeKind === "qqbot_dm" && "dmGuildId" in record ? { userId: record.dmGuildId } : {}),
    gatewayId: values.gatewayId,
    routeProfileId: "routeProfileId" in record && record.routeProfileId ? record.routeProfileId : values.routeProfileId
  };
  const contextRecord = messageContextFromHistoryRecord(
    messageContextHistoryKindForRouteKind(routeKind),
    rawRecord,
    logicalMessageAdapterForRecord(routeKind, record)
  );
  if (!contextRecord) return undefined;
  const endpoint = RECENT_MESSAGE_ENDPOINTS.includes(contextRecord.adapter as RecentMessageEndpoint)
    ? contextRecord.adapter as RecentMessageEndpoint
    // Endpoint packages declare their own adapter type at activation time, so a
    // generic endpoint message legitimately carries an adapter the host constant
    // list predates. Whitelisting it here would silently drop its grouping scope.
    : routeKind === "endpoint_message" && contextRecord.adapter
      ? contextRecord.adapter as RecentMessageEndpoint
      : undefined;
  return { record: contextRecord, endpoint };
}
