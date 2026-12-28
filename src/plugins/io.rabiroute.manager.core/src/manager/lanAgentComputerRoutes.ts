import { computerControlRequiresAgent, computerRequestSchemaForDefinition, BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION, COMPUTER_LIMITS, type ComputerSettingsDefinition, type ComputerExecutionContext } from "@rabiroute/host-api/shared/agentInteractiveProtocol";
import { assertTrustedLanAgentPrincipal } from "@rabiroute/host-api/manager/lanAgentRequestAccess";
import type { ApiOperationContract, ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER, type ComputerCaptureTransport } from "@rabiroute/host-api/shared/peerTunnelContract";
import { LAN_AGENT_INTERACTIVE_ROUTES, interactiveApiContract, interactiveOperation, type InteractiveContext } from "./lanAgentInteractiveContract.js";
import { desktopRendererOperation } from "./desktopRenderer.js";
import { createLanAgentDesktopVideoOperation } from "./lanAgentDesktopVideoRoute.js";

export function computerAgentIdentityRequired(): ApiOperationResult {
  return { status: 400, headers: { "cache-control": "no-store" }, body: { code: -1, errorCode: "COMPUTER_AGENT_IDENTITY_REQUIRED",
    field: "agentType,id", message: "Computer control requires an Agent type and session ID.",
    repair: "Provide agentType and id in the JSON body or x-rabiroute-agent-type and x-rabiroute-session-id in the request headers.",
    mutationOutcome: "not_started", uncertain: false, retryable: false } };
}

const computerRoute = LAN_AGENT_INTERACTIVE_ROUTES.find(route => route.key === "computer.execute")!;

export function createLanAgentComputerOperations(context: InteractiveContext & {computerSettingsDefinition?:ComputerSettingsDefinition}): readonly ApiOperationDefinition[] {
  const operation = interactiveOperation(computerRoute, context, async (input, guard) => {
    const body = input.body as Record<string, unknown>, instanceId = input.path.instanceId!;
    const computerDefinition=context.computerSettingsDefinition??context.registry.getComputerSettingsDefinition?.()??BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION;
    const definition = computerDefinition.actionDefinition(String(body.action)), capability = definition?.capability;
    if (!definition?.receipt && !definition?.recovery) computerDefinition.assertAction(context.registry.getComputerSettingsRaw(instanceId), String(body.action), instanceId);
    // The target owner checks actual execution support after original receipt lookup.
    // Cached discovery metadata is not a permission or a substitute for that owner.
    if (!capability) throw new Error("Unknown computer action; read the current computer action contract.");
    assertTrustedLanAgentPrincipal(input.request);
    const { agentType: _agentType, id: _agentId, intent: _intent, webSessionToken, webLiveInput, ...command } = body;
    const execution: ComputerExecutionContext = { ...context.registry.computerExecutionSource(input.request, body), signal: input.signal };
    const webGui = execution.sourceId.startsWith("webgui:");
    if (webSessionToken !== undefined && !webGui) {
      return { status: 403, body: { code: -1, errorCode: "COMPUTER_WEB_SESSION_REQUIRED", message: "Open remote control from the authenticated WebGUI.", mutationOutcome: "not_started" } };
    }
    if (webGui && body.intent === "设备列表预览" && command.action === "screen.capture"
        && command.maxWidth === 320 && Object.keys(command).length === 2) {
      execution.sourceId = "webgui:device-card:" + execution.sourceId.slice("webgui:".length);
    }
    const webGuiInput = webGui && (body.action === "control.begin" || body.action === "input.execute" || body.action === "input.perform");
    if (computerControlRequiresAgent(body.action) && !webGuiInput) {
      const { agentType, taskId } = execution;
      if (!agentType || !taskId) return computerAgentIdentityRequired();
      if (body.action !== "input.execute") {
        Object.assign(execution, context.registry.computerAgentPresentation(input.request, execution.sourceId, { agentType, taskId }));
      }
    } else if (["screen.capture", "screen.capture.background", "screen.wait", "recording.start"].includes(String(body.action))
      && (!command.desktopStream || (command.desktopStream as { action: string }).action === "open")) {
      const label = await context.registry.computerObservationLabel?.(input.request);
      if (label) execution.sourceLabel = label;
    }
    let data: unknown;
    let captureTransport: ComputerCaptureTransport | undefined;
    const streamAction = (command.desktopStream as { action?: string } | undefined)?.action;
    const onCaptureTransport = command.action === "screen.capture"
      ? (transport: ComputerCaptureTransport) => {
        if ((streamAction === "open" || streamAction === "read") && transport !== "local" && transport !== "lan") {
          throw Object.assign(new Error("Continuous desktop video requires a direct connection to the encoder."),
            { code: "COMPUTER_DESKTOP_STREAM_UNAVAILABLE" });
        }
        captureTransport = transport;
      }
      : undefined;
    const label = execution.sourceLabel || execution.agentType || "Rabi";
    const finishObservation = !streamAction && !execution.sourceId.startsWith("webgui:device-card:")
      && ["screen.capture", "screen.capture.background", "screen.wait"].includes(String(command.action))
      ? context.work?.observe(instanceId, label) : undefined;
    try { data = await context.registry.manageAgent(instanceId, "computer",
      webGui && command.action === "input.execute" && webLiveInput === true ? { ...command, webLiveInput: true } : command,
      streamAction === "read" ? 4000 : streamAction === "close" ? 2000 : 45000, guard, execution, onCaptureTransport); }
    catch (error) {
      // Old connectors use an exception for an ordinary missing-upload status read.
      if (body.action !== "upload.status" || !(error instanceof Error)
        || error.message !== "Upload not found; do not create a new ID after an uncertain write.") throw error;
      data = { uploadId: body.uploadId, state: "absent" };
    } finally { finishObservation?.(); }
    if (definition?.feature === "files") context.work?.transfer(instanceId, String(command.action), data, label);
    guard();
    if (definition?.readOnly && !definition.recovery) computerDefinition.assertAction(context.registry.getComputerSettingsRaw(instanceId), String(body.action), instanceId);
    const group = !webGui && execution.taskId && (data as { controlSessionId?: string })?.controlSessionId;
    return { status: 200, headers: { "cache-control": "no-store",
      ...(group && /^[0-9a-f-]{36}$/.test(group) ? { "x-rabiroute-control-session": group } : {}),
      ...(captureTransport ? { [COMPUTER_CAPTURE_TRANSPORT_HEADER]: captureTransport } : {}) }, body: { code: 0, data } };
  });
  const definition = context.computerSettingsDefinition ?? context.registry.getComputerSettingsDefinition?.() ?? BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION;
  const computer = { ...operation, contract: createLanAgentComputerContract(definition) };
  return [computer, createLanAgentDesktopVideoOperation(computer), desktopRendererOperation(context, computer)];
}

/** The aggregate API can compose the stable contract without constructing a second handler. */
export function createLanAgentComputerContract(definition = BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION): ApiOperationContract {
    const contract = interactiveApiContract(computerRoute);
    const successResponse=contract.responses["200"]!;
    if (contract.request.body.kind !== "json") throw new TypeError("Computer execution requires its existing JSON request contract.");
    const schema = computerRequestSchemaForDefinition(definition);
    // Core may be installed independently on a Host with the previous capture contract.
    const capture = (schema.anyOf as { properties: { action: { const: string } } }[])
      .find(branch => branch.properties.action.const === "screen.capture");
    if (capture) Object.assign(capture.properties, {
      desktopPreviousFrameHash: Reflect.get(capture.properties, "desktopPreviousFrameHash") ??
        { type: "string", pattern: COMPUTER_LIMITS.hashPattern },
    });
    return {...contract,
      request:{...contract.request,body:{...contract.request.body,schema}},
      responses:{...contract.responses,"200":{...successResponse,schema:{
        ...(successResponse.schema as Record<string,unknown>),
        "x-rabiroute-media":[
          {path:"/data",type:"image",matchMimeType:"image/*"},
          {path:"/data/capture",type:"image",matchMimeType:"image/*"}
        ]
      }}},
      effects:{...contract.effects,request:{bodyPath:["action"],modes:Object.fromEntries(Object.entries(definition.actions).map(([key,value])=>[key,value.readOnly?"read":"write"])) as Record<string,"read"|"write">}}
    };
}
