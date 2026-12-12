import { resolvePluginPackageRoots } from "./shared/pluginPackageRoots.js";
import { resolvePrimaryAgentTarget } from "./shared/routeAgentTargets.js";
import { mountGatewayAgentCommandRuntime } from "./runtime/gatewayAgentCommandRuntime.js";
import { config, runtimeLayout } from "./config.js";
import path from "node:path";
import { messageEndpointCommandEnabled } from "./plugin-runtime-host/messageEndpointCommandSettings.js";
import { createAgentAdapter } from "./agentAdapters/agentAdapter.js";
import { parseAgentAdapterType } from "./agentAdapters/types.js";
import { triggerManualRule } from "./manualTrigger.js";
import { deliverPacketToPrimaryDsBot, forwardMessageAndWait, recordMessageContextOnly, type ForwardDeliveryResult, type ForwardRouteKind } from "./forwarding.js";
import { routePrimaryDsBot } from "./shared/gatewayConfigModel.js";
import {
  appendVoiceTranscriptEventForAdapter,
  type PlanFeedbackMessageRecord,
  type RolePanelMessageRecord
} from "./history.js";
import { SpeechIngressStore } from "./speechIngressStore.js";
import { createSpeechIngressForwarding } from "./routing/speechIngressForwarding.js";
import { decideSpeechHotDeliveryQuality } from "./routing/speechHotDeliveryQuality.js";
import { decideSpeechPush } from "./routing/speechPushPolicy.js";
import {
  speechForwardProcessOutcome,
  speechQuarantinedProcessOutcome,
  speechRecordedProcessOutcome,
  writeSpeechProcessResult,
  SPEECH_EXIT_RECORDED
} from "./speechMessageDelivery.js";
import { replayDeliveryAttempts } from "./deliveryReplay.js";
import { DELIVERY_REPLAY_ATTEMPTS_FLAG, parseDeliveryReplayAttemptArgument } from "./gatewayCommandInvocation.js";
import { rolePanelDeliveryExitCode } from "./rolePanelDelivery.js";
import { personaMessageSenderName } from "./shared/rolePanelMessage.js";
import { readLocalMessageText } from "./localMessageInput.js";
import {
  buildWearableHealthAlertRecord,
  wearableHealthAlertTemplateValues,
  type WearableHealthAlertDeliveryContext
} from "./wearableHealthAlertDelivery.js";
import type { WearableHealthAlert } from "./wearableHealth.js";
import type { RabiDeliveryEnvelope } from "./shared/rabiMessage.js";
import { serializeAgentDeliveryTestResult } from "./agentDeliveryTest.js";
import { SYSTEM_EVENT_STDIN_FLAG, SYSTEM_EVENT_RESULT_PREFIX, type SystemEventIngress } from "./shared/systemEventIngress.js";
import { requiresExplicitEventRule } from "./shared/personaEventTypes.js";
import {
  planStorageGenerationLeaseFromEnvironment,
  verifyPlanStorageGenerationLease
} from "./runtime/planStorageGenerationFence.js";

function deliverySummary(result: ForwardDeliveryResult): string {
  const failedAdapters = result.adapterOutcomes.filter((outcome) => outcome.status === "failed").length;
  const deliveredAdapters = result.adapterOutcomes.filter((outcome) => outcome.status === "delivered").length;
  const reason = result.reason ? ` reason=${result.reason}` : "";
  return `status=${result.status} matched=${result.matchedRuleCount} packets=${result.sentPacketCount} adapters=${deliveredAdapters}/${result.adapterOutcomes.length} failed=${failedAdapters}${reason}`;
}

function parseReplayRouteKind(value: string | undefined): ForwardRouteKind | undefined {
  return value === "private"
    || value === "group_message"
    || value === "direct_at"
    || value === "direct_reply"
    || value === "indirect_reply"
    || value === "heartbeat"
    || value === "manual_trigger"
    || value === "role_panel_message"
    || value === "plan_feedback"
    || value === "voice_transcript"
    || value === "rabilink"
    || value === "wearable_health_alert"
    || value === "weixin_message"
    || value === "xiaomi_home_event"
    ? value
    : undefined;
}

async function readStandardInputJson<T>(): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

type WearableHealthAlertCliPayload = {
  alert: WearableHealthAlert;
  context: WearableHealthAlertDeliveryContext;
};

export async function runGatewayCommand(argv: readonly string[] = process.argv): Promise<void> {
  const native = await mountGatewayAgentCommandRuntime();
  try { await executeGatewayCommand(argv); } finally { await native.dispose(); }
}

async function executeGatewayCommand(argv: readonly string[]): Promise<void> {
  if (argv.includes(SYSTEM_EVENT_STDIN_FLAG)) {
    try {
      const storageGenerationLease = planStorageGenerationLeaseFromEnvironment();
      await verifyPlanStorageGenerationLease(storageGenerationLease);
      const payload = await readStandardInputJson<SystemEventIngress>();
      if (!payload?.routeKind || !payload.record?.messageId || !Number.isFinite(payload.record.time)
        || typeof payload.record.rawMessage !== "string" || !payload.record.rawMessage.trim()
        || !payload.templateValues || typeof payload.templateValues !== "object" || Array.isArray(payload.templateValues)) {
        throw new Error("System event ingress payload is incomplete.");
      }
      const result = await forwardMessageAndWait(
        payload.routeKind,
        payload.record,
        payload.templateValues,
        requiresExplicitEventRule(payload.routeKind) ? { recordInbound: false, logReplayAttempt: false } : undefined
      );
      console.log(`${SYSTEM_EVENT_RESULT_PREFIX}${JSON.stringify({
        status: result.status,
        matchedRuleCount: result.matchedRuleCount,
        sentPacketCount: result.sentPacketCount,
        reason: result.reason,
        adapterOutcomes: result.adapterOutcomes.map(outcome => ({ adapter: outcome.adapter, status: outcome.status }))
      })}`);
      { process.exitCode = result.status === "failed" ? 1 : 0; return; }
    } catch (error) {
      console.error(`RabiRoute system event delivery failed: ${error instanceof Error ? error.message : String(error)}`);
      { process.exitCode = 1; return; }
    }
  }

  if (argv.includes("--wearable-health-alert-stdin")) {
    try {
      const payload = await readStandardInputJson<WearableHealthAlertCliPayload>();
      if (!payload?.alert?.id || !payload?.context?.agentRoleId) {
        throw new Error("Wearable health alert payload is incomplete.");
      }
      const result = await forwardMessageAndWait(
        "wearable_health_alert",
        buildWearableHealthAlertRecord(payload.alert, payload.context),
        wearableHealthAlertTemplateValues(payload.alert)
      );
      console.log(`RABIROUTE_WEARABLE_DELIVERY_RESULT:${JSON.stringify({
        status: result.status,
        matchedRuleCount: result.matchedRuleCount,
        sentPacketCount: result.sentPacketCount,
        reason: result.reason,
        adapterOutcomes: result.adapterOutcomes.map((outcome) => ({
          adapter: outcome.adapter,
          status: outcome.status
        }))
      })}`);
      { process.exitCode = result.status === "failed" ? 1 : 0; return; }
    } catch (error) {
      console.error(`RabiRoute wearable alert delivery failed: ${error instanceof Error ? error.message : String(error)}`);
      { process.exitCode = 1; return; }
    }
  }

  const deliveryReplayArg = argv.find((arg) => arg.startsWith(DELIVERY_REPLAY_ATTEMPTS_FLAG));
  const deliveryReplayMessageArg = argv.find((arg) => arg.startsWith("--delivery-replay-message="));
  if (deliveryReplayArg || deliveryReplayMessageArg) {
    try {
      const attemptIds = deliveryReplayArg ? parseDeliveryReplayAttemptArgument(deliveryReplayArg) : [];
      const modeArg = argv.find((arg) => arg.startsWith("--delivery-replay-mode="));
      const routeKindArg = argv.find((arg) => arg.startsWith("--delivery-replay-route-kind="));
      const routeKind = parseReplayRouteKind(routeKindArg?.slice("--delivery-replay-route-kind=".length));
      const messageId = deliveryReplayMessageArg ? decodeURIComponent(deliveryReplayMessageArg.slice("--delivery-replay-message=".length)).trim() : undefined;
      const requestedMode = modeArg?.slice("--delivery-replay-mode=".length);
      if (requestedMode !== undefined && requestedMode !== "single" && requestedMode !== "merge") {
        throw new Error("Delivery replay mode must be single or merge.");
      }
      const result = await replayDeliveryAttempts(config.dataDir, {
        attemptIds,
        mode: requestedMode,
        routeKind,
        messageId
      });
      for (const item of result.items ?? []) {
        console.log(`RABI_DELIVERY_REPLAY_ITEM ${JSON.stringify({
          attemptId: item.attemptId,
          status: item.status,
          deliveryStatus: item.deliveryStatus
        })}`);
      }
      if (!result.ok) {
        console.error(`RabiRoute delivery replay failed: ${result.error ?? result.result?.status ?? "unknown"}`);
        { process.exitCode = 1; return; }
      }
      console.log(`RabiRoute delivery replay completed: mode=${result.mode} attempts=${result.replayedAttemptIds.length} status=${result.result?.status ?? "unknown"}`);
      { process.exitCode = 0; return; }
    } catch (error) {
      console.error(`RabiRoute delivery replay failed: ${error instanceof Error ? error.message : String(error)}`);
      { process.exitCode = 1; return; }
    }
  }

  const manualTriggerArg = argv.find((arg) => arg.startsWith("--manual-trigger="));
  if (manualTriggerArg) {
    const triggerId = manualTriggerArg.slice("--manual-trigger=".length).trim() || "manual";
    const messageArg = argv.find((arg) => arg.startsWith("--manual-message="));
    const nameArg = argv.find((arg) => arg.startsWith("--manual-name="));
    const routeKindArg = argv.find((arg) => arg.startsWith("--manual-route-kind="));
    const ruleArg = argv.find((arg) => arg.startsWith("--manual-rule="));
    const sourceArg = argv.find((arg) => arg.startsWith("--manual-source="));
    const message = messageArg ? decodeURIComponent(messageArg.slice("--manual-message=".length)) : triggerId;
    const triggerName = nameArg ? decodeURIComponent(nameArg.slice("--manual-name=".length)) : triggerId;
    const routeKind = routeKindArg?.slice("--manual-route-kind=".length) === "heartbeat" ? "heartbeat" : "manual_trigger";
    const triggerRuleId = ruleArg ? ruleArg.slice("--manual-rule=".length).trim() || undefined : routeKind === "heartbeat" ? undefined : triggerId;
    const triggerSource = sourceArg?.slice("--manual-source=".length) === "auto" ? "auto" : "manual";
    try {
      const storageGenerationLease = planStorageGenerationLeaseFromEnvironment();
      await verifyPlanStorageGenerationLease(storageGenerationLease);
      const result = await triggerManualRule(triggerId, message, triggerName, routeKind, triggerRuleId, triggerSource);
      const summary = deliverySummary(result);
      if (result.status === "failed") {
        console.error(`RabiRoute manual trigger failed: ${triggerId} ${summary}`);
        { process.exitCode = 1; return; }
      }
      console.log(`RabiRoute manual trigger completed: ${triggerId} ${summary}`);
      { process.exitCode = 0; return; }
    } catch (error) {
      console.error(`RabiRoute manual trigger failed: ${error instanceof Error ? error.message : String(error)}`);
      { process.exitCode = 1; return; }
    }
  }

  const planFeedbackMessageArg = argv.find((arg) => arg.startsWith("--plan-feedback-message="));
  const rolePanelMessageArg = argv.find((arg) => arg.startsWith("--role-panel-message="));
  const localMessageSpec = planFeedbackMessageArg
    ? {
        argument: planFeedbackMessageArg,
        prefix: "plan-feedback",
        routeKind: "plan_feedback" as const,
        adapterType: "planFeedback" as const,
        label: "plan feedback"
      }
    : rolePanelMessageArg
      ? {
          argument: rolePanelMessageArg,
          prefix: "role-panel",
          routeKind: "role_panel_message" as const,
          adapterType: "rolePanel" as const,
          label: "role panel message"
        }
      : undefined;
  if (localMessageSpec) {
    const argumentPrefix = `--${localMessageSpec.prefix}-`;
    const messageId = localMessageSpec.argument.slice(`${argumentPrefix}message=`.length).trim() || `${localMessageSpec.prefix}-${Date.now()}`;
    const messageArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}text=`));
    const roleArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}role=`));
    const gatewayArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}gateway=`));
    const profileArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}route-profile=`));
    const attachmentArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}attachments=`));
    const replyContextArg = argv.find((arg) => arg.startsWith(`${argumentPrefix}reply-context=`));
    const text = argv.includes(`${argumentPrefix}text-stdin`)
      ? await readLocalMessageText(process.stdin)
      : messageArg ? decodeURIComponent(messageArg.slice(`${argumentPrefix}text=`.length)) : "";
    const roleId = roleArg ? decodeURIComponent(roleArg.slice(`${argumentPrefix}role=`.length)) : config.agentRoleId;
    const gatewayId = gatewayArg ? decodeURIComponent(gatewayArg.slice(`${argumentPrefix}gateway=`.length)) : process.env.GATEWAY_ID;
    const routeProfileId = profileArg ? decodeURIComponent(profileArg.slice(`${argumentPrefix}route-profile=`.length)) : undefined;
    let attachments: unknown[] = [];
    let replyContext: Record<string, unknown> | undefined;
    if (attachmentArg) {
      try {
        const parsed = JSON.parse(decodeURIComponent(attachmentArg.slice(`${argumentPrefix}attachments=`.length))) as unknown;
        attachments = Array.isArray(parsed) ? parsed : [];
      } catch {
        attachments = [];
      }
    }
    if (replyContextArg) {
      try {
        const parsed = JSON.parse(decodeURIComponent(replyContextArg.slice(`${argumentPrefix}reply-context=`.length))) as unknown;
        replyContext = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : undefined;
      } catch {
        replyContext = undefined;
      }
    }
    const senderName = personaMessageSenderName(replyContext);
    const localRecord = {
      time: Math.floor(Date.now() / 1000),
      rawMessage: text,
      messageId,
      senderName,
      roleId,
      gatewayId,
      routeProfileId,
      attachments,
      replyContext
    };
    const record: RolePanelMessageRecord | PlanFeedbackMessageRecord = localMessageSpec.adapterType === "planFeedback"
      ? { ...localRecord, adapterType: "planFeedback" }
      : { ...localRecord, adapterType: "rolePanel" };
    try {
      const builtinRoleChat = localMessageSpec.routeKind === "role_panel_message"
        && messageId.startsWith("web-") && replyContext?.roleChat === true;
      const result = await forwardMessageAndWait(localMessageSpec.routeKind, record, {}, { builtinRoleChat });
      const summary = deliverySummary(result);
      const exitCode = rolePanelDeliveryExitCode(result.status);
      if (exitCode === 1) {
        console.error(`RabiRoute ${localMessageSpec.label} failed: ${messageId} ${summary}`);
        { process.exitCode = 1; return; }
      }
      if (exitCode === 2) {
        console.error(`RabiRoute ${localMessageSpec.label} not delivered: ${messageId} ${summary}`);
        { process.exitCode = 2; return; }
      }
      console.log(`RabiRoute ${localMessageSpec.label} delivered: ${messageId} ${summary}`);
      { process.exitCode = 0; return; }
    } catch (error) {
      console.error(`RabiRoute ${localMessageSpec.label} failed: ${error instanceof Error ? error.message : String(error)}`);
      { process.exitCode = 1; return; }
    }
  }

  const speechMessageArg = argv.find((arg) => arg.startsWith("--speech-message="));
  if (speechMessageArg) {
    const messageId = decodeURIComponent(speechMessageArg.slice("--speech-message=".length)).trim() || `speech-${Date.now()}`;
    const gatewayArg = argv.find((arg) => arg.startsWith("--speech-gateway="));
    const routeProfileArg = argv.find((arg) => arg.startsWith("--speech-route-profile="));
    const gatewayId = gatewayArg ? decodeURIComponent(gatewayArg.slice("--speech-gateway=".length)).trim() : process.env.GATEWAY_ID?.trim() || "";
    const requestedRouteProfileId = routeProfileArg ? decodeURIComponent(routeProfileArg.slice("--speech-route-profile=".length)).trim() : "";
    const speechMessagesDir = process.env.RABIROUTE_SPEECH_MESSAGES_DIR?.trim();
    const ingress = speechMessagesDir ? new SpeechIngressStore(speechMessagesDir).read(messageId) : undefined;
    if (!ingress) {
      console.error(`RabiRoute speech message failed: host speech ingress record not found (${messageId})`);
      { process.exitCode = 1; return; }
    }
    const { routeKind, record } = createSpeechIngressForwarding(ingress, {
      gatewayId,
      routeProfileId: requestedRouteProfileId
    });
    const text = record.rawMessage;
    const adapterType = record.adapterType || ingress.messageAdapterType;
    try {
      const enabled = await messageEndpointCommandEnabled(adapterType, {
        profilePath: process.env.RABIROUTE_PLUGIN_PROFILE?.trim() || path.join(runtimeLayout.packageRoot, "dist/plugins/profiles/desktop.json"),
        settingsRoot: path.join(runtimeLayout.stateRoot, "data/plugins/settings"),
        packageRoots: resolvePluginPackageRoots(runtimeLayout),
        instanceId: process.env.RABIROUTE_MESSAGE_ENDPOINT_INSTANCE_ID?.trim() || undefined,
        manager: process.env.GATEWAY_MANAGER_URL?.trim() ? {
          baseUrl: process.env.GATEWAY_MANAGER_URL.trim(),
          applicationGenerationId: process.env.RABIROUTE_APPLICATION_GENERATION_ID?.trim() || undefined,
          managerInstanceId: process.env.RABIROUTE_MANAGER_INSTANCE_ID?.trim() || undefined,
          accessToken: process.env.LAN_AGENT_ACCESS_TOKEN?.trim() || undefined
        } : undefined
      });
      if (!enabled) {
        writeSpeechProcessResult({ status: "recorded", reason: "endpoint_plugin_disabled", detail: `Transcript remains in its original ingress store; endpoint ${adapterType} is disabled or unavailable.` });
        { process.exitCode = SPEECH_EXIT_RECORDED; return; }
      }
      appendVoiceTranscriptEventForAdapter(adapterType, record);
      const route = requestedRouteProfileId
        ? config.routeProfiles.find((item) => item.id === requestedRouteProfileId)
        : config.routeProfiles[0];
      const quality = decideSpeechHotDeliveryQuality(ingress, route?.speechTriggerKeywords);
      if (!quality.shouldNotifyAgent) {
        const audit = JSON.stringify({
          averageWordConfidence: quality.averageWordConfidence,
          matchedWakeWord: quality.matchedWakeWord,
          explicitInstruction: quality.explicitInstruction,
          speakerDecisions: quality.speakerDecisions
        });
        const outcome = speechQuarantinedProcessOutcome(quality.reason, `Quality gate: ${audit}`);
        console.log(`RabiRoute speech message quarantined: ${messageId} reason=${quality.reason}`);
        writeSpeechProcessResult(outcome.result);
        { process.exitCode = outcome.exitCode; return; }
      }
      if (routeKind === "rabilink") {
        const result = await forwardMessageAndWait(routeKind, record);
        const summary = deliverySummary(result);
        const outcome = speechForwardProcessOutcome(result);
        if (outcome.result.status === "delivered") {
          console.log(`RabiRoute mobile audio message delivered: ${messageId} ${summary}`);
        } else if (outcome.exitCode === 1) {
          console.error(`RabiRoute mobile audio message failed: ${messageId} ${summary}`);
        } else {
          console.warn(`RabiRoute mobile audio message not delivered: ${messageId} ${summary}`);
        }
        writeSpeechProcessResult(outcome.result);
        { process.exitCode = outcome.exitCode; return; }
      }
      const push = decideSpeechPush(text, route?.speechPushMode, route?.speechTriggerKeywords);
      if (!push.shouldNotifyAgent) {
        const recordedRoutes = await recordMessageContextOnly(routeKind, record);
        const outcome = speechRecordedProcessOutcome(recordedRoutes, push.reason);
        console.log(`RabiRoute speech message ${outcome.result.status}: ${messageId} mode=${push.mode} reason=${outcome.result.reason} routes=${recordedRoutes}`);
        writeSpeechProcessResult(outcome.result);
        { process.exitCode = outcome.exitCode; return; }
      }
      const result = await forwardMessageAndWait(routeKind, record, {
        speechPushMode: push.mode,
        speechTriggerKeyword: push.matchedKeyword
      });
      const summary = deliverySummary(result);
      const outcome = speechForwardProcessOutcome(result);
      if (outcome.result.status === "delivered") {
        console.log(`RabiRoute speech message delivered: ${messageId} ${summary}`);
      } else if (outcome.exitCode === 1) {
        console.error(`RabiRoute speech message failed: ${messageId} ${summary}`);
      } else {
        console.warn(`RabiRoute speech message not delivered: ${messageId} ${summary}`);
      }
      writeSpeechProcessResult(outcome.result);
      { process.exitCode = outcome.exitCode; return; }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`RabiRoute speech message failed: ${detail}`);
      writeSpeechProcessResult({ status: "failed", reason: "exception", detail });
      { process.exitCode = 1; return; }
    }
  }

  const directAgentEnvelopeArg = argv.find((arg) => arg.startsWith("--direct-agent-envelope="));
  if (directAgentEnvelopeArg) {
    const envelope = JSON.parse(decodeURIComponent(
      directAgentEnvelopeArg.slice("--direct-agent-envelope=".length)
    )) as RabiDeliveryEnvelope;
    const adapterArg = argv.find((arg) => arg.startsWith("--direct-agent-adapter="));
    const requestedAdapter = parseAgentAdapterType(adapterArg?.slice("--direct-agent-adapter=".length));
    if (adapterArg && !requestedAdapter) {
      console.error("RabiRoute direct agent message failed: invalid agent adapter");
      { process.exitCode = 1; return; }
    }
    const targetArg = argv.find(arg => arg.startsWith("--direct-agent-target="));
    const requestedTargetId = targetArg ? decodeURIComponent(targetArg.slice("--direct-agent-target=".length)) : requestedAdapter ? `local:${requestedAdapter}` : config.primaryAgentTarget;
    const target = resolvePrimaryAgentTarget({ ...config, primaryAgentTarget: requestedTargetId ?? "" });
    const adapter = target?.provider;
    const testDeliveryArg = argv.find((arg) => arg.startsWith("--agent-delivery-test="));
    const deliveryId = testDeliveryArg?.slice("--agent-delivery-test=".length).trim();
    const gatewayArg = argv.find((arg) => arg.startsWith("--direct-agent-gateway="));
    const gatewayId = gatewayArg
      ? decodeURIComponent(gatewayArg.slice("--direct-agent-gateway=".length)).trim()
      : process.env.GATEWAY_ID?.trim() || "";
    if (!adapter) {
      console.error("RabiRoute direct agent message failed: no agent adapters configured");
      { process.exitCode = 1; return; }
    }
    try {
      const bot = requestedTargetId === config.primaryAgentTarget ? routePrimaryDsBot(config) : undefined;
      if (bot) {
        await deliverPacketToPrimaryDsBot(bot, gatewayId, "direct", envelope);
      } else {
        await (await createAgentAdapter(adapter, target?.binding ? { binding: target.binding } : "local")).deliver(envelope);
      }
      if (deliveryId) {
        console.log(serializeAgentDeliveryTestResult({
          deliveryId,
          gatewayId,
          agentAdapterType: adapter,
          agentTargetId: target?.id,
          status: "delivered",
          completedAt: new Date().toISOString()
        }));
      }
      console.log("RabiRoute direct agent message completed");
      { process.exitCode = 0; return; }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (deliveryId) {
        console.log(serializeAgentDeliveryTestResult({
          deliveryId,
          gatewayId,
          agentAdapterType: adapter,
          agentTargetId: target?.id,
          status: "failed",
          completedAt: new Date().toISOString(),
          error: detail
        }));
      }
      console.error(`RabiRoute direct agent message failed: ${detail}`);
      { process.exitCode = 1; return; }
    }
  }
  throw new Error("No one-shot Gateway command was selected.");
}
