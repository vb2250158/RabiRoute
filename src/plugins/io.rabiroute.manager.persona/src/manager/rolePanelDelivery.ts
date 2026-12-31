import { isDeepStrictEqual } from "node:util";
import {
  createRolePanelMessageId,
  type RolePanelAttachment,
  type RolePanelTimelineAppendResult,
  type RolePanelTimelineMessage
} from "@rabiroute/host-api/rolePanelTimeline";
import {
  ROLE_PANEL_ADAPTER_TYPE,
  ROLE_PANEL_ROUTE_KIND,
  ROLE_PANEL_TARGET_TYPE
} from "@rabiroute/host-api/shared/rolePanelMessage";
import type { GatewayRuntime } from "@rabiroute/host-api/manager/runtimeRegistry";

/** A pending handoff retains its original recipients. Presentation and unrelated schedules do not grant delivery. */
function roleDispatchInputs(definition: GatewayRuntime["definition"], chat: boolean) {
  const {
    name, routeName, roleRouteNames, roleNotificationRules, heartbeatIntervalSeconds, heartbeatMessage,
    heartbeatSkipWhenAgentBusy, routeProfiles, automationRules, notificationRules, ...settings
  } = definition;
  const panel = (kinds?: readonly string[]) => !kinds?.length || kinds.includes(ROLE_PANEL_ROUTE_KIND);
  function rules(route: Pick<GatewayRuntime["definition"], "automationRules" | "notificationRules">) {
    if (chat) return;
    return {
      automation: (route.automationRules ?? []).filter(rule => rule.enabled !== false
        && rule.trigger.type === "message" && panel(rule.trigger.routeKinds)),
      notifications: (route.notificationRules ?? []).filter(rule => rule.enabled !== false && panel(rule.routeKinds))
    };
  }
  return {
    settings,
    rules: rules({ automationRules, notificationRules }),
    profiles: routeProfiles?.map(({ name: _name, automationRules, notificationRules, ...profile }) =>
      ({ ...profile, rules: rules({ automationRules, notificationRules }) }))
  };
}

export function roleMessageTargetCurrent(captured: GatewayRuntime, current: GatewayRuntime, chat = false): boolean {
  if (current.readiness === "stopping" || captured.agentStateGeneration !== current.agentStateGeneration) return false;
  const before = roleDispatchInputs(captured.definition, chat);
  const after = roleDispatchInputs(current.definition, chat);
  // The Manager and plugin can supply equivalent plain data from different JavaScript realms.
  return isDeepStrictEqual(before, after) || isDeepStrictEqual(structuredClone(before), structuredClone(after));
}

export type RolePanelDelivery = (
  runtime: GatewayRuntime,
  messageId: string,
  text: string,
  attachments: RolePanelAttachment[],
  replyContext: Record<string, unknown>
) => Promise<void>;

export type RolePanelDeliveryOptions = {
  runtime: GatewayRuntime;
  roleId: string;
  sender: string;
  text: string;
  attachments: RolePanelAttachment[];
  messageIdPrefix: string;
  replyContext?: Record<string, unknown>;
  deliver: RolePanelDelivery;
  appendTimeline: (
    roleId: string,
    message: RolePanelTimelineMessage
  ) => Promise<RolePanelTimelineAppendResult>;
};

export type RolePanelDeliveryResult = {
  status: "delivered";
  roleId: string;
  messageId: string;
  timelineRecorded: boolean;
  message?: RolePanelTimelineMessage;
  replyContext: Record<string, unknown>;
};

export class RolePanelDeliveryError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly messageId: string,
    readonly replyContext: Record<string, unknown>
  ) {
    super(message);
  }
}

function timelineMessage(
  options: RolePanelDeliveryOptions,
  messageId: string,
  replyContext: Record<string, unknown>,
  status: "sent" | "failed",
  route: Readonly<{ gatewayId: string; routeProfileId: string }>
): RolePanelTimelineMessage {
  return {
    id: messageId,
    time: Math.floor(Date.now() / 1000),
    roleId: options.roleId,
    gatewayId: route.gatewayId,
    routeProfileId: route.routeProfileId,
    direction: "user",
    sender: options.sender,
    text: options.text,
    attachments: options.attachments,
    status,
    replyContext
  };
}

export async function deliverRolePanelMessage(options: RolePanelDeliveryOptions): Promise<RolePanelDeliveryResult> {
  const messageId = createRolePanelMessageId(options.messageIdPrefix);
  const routeProfileId = options.runtime.definition.routeProfiles?.[0]?.id ?? options.runtime.definition.id;
  const route = Object.freeze({ gatewayId: options.runtime.definition.id, routeProfileId });
  const replyContext: Record<string, unknown> = {
    ...options.replyContext,
    runtimeRouteId: route.gatewayId,
    gatewayId: route.gatewayId,
    routeProfileId,
    routeKind: ROLE_PANEL_ROUTE_KIND,
    targetType: ROLE_PANEL_TARGET_TYPE,
    adapterType: ROLE_PANEL_ADAPTER_TYPE,
    messageId,
    roleId: options.roleId
  };

  try {
    await options.deliver(options.runtime, messageId, options.text, options.attachments, replyContext);
  } catch (error) {
    try {
      await options.appendTimeline(options.roleId, timelineMessage(options, messageId, replyContext, "failed", route));
    } catch {
      // The handler failure remains authoritative when the audit timeline is unavailable.
    }
    throw new RolePanelDeliveryError(
      502,
      error instanceof Error ? error.message : String(error),
      messageId,
      replyContext
    );
  }

  let message: RolePanelTimelineMessage | undefined;
  try {
    message = (await options.appendTimeline(
      options.roleId,
      timelineMessage(options, messageId, replyContext, "sent", route)
    )).message;
  } catch {
    // The handler already accepted the turn. A timeline failure must not invite a duplicate retry.
  }
  return {
    status: "delivered",
    roleId: options.roleId,
    messageId,
    timelineRecorded: Boolean(message),
    message,
    replyContext
  };
}
