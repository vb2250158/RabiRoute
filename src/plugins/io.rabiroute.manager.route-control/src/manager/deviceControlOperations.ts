import { remoteControlSearch, remoteControlSource } from "./remoteControlSearch.js";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import type { ApiOperationDefinition, ApiOperationInput, ApiOperationResult, ApiSchema } from "@rabiroute/host-api/manager/apiOperationContract";
import type { createRabiApiOwner } from "./rabiApi.js";
import { screenWaitCondition } from "@rabiroute/host-api/shared/agentInteractiveProtocol";
import { DEVICE_DESKTOP_VIDEO_OPERATION } from "@rabiroute/host-api/shared/peerTunnelContract";
import { adbChunkMaxBytes } from "./androidAdbControl.js";
import { androidSessionWrites } from "./androidControlSessions.js";

const targetDirectoryId = "manager.device-control.targets.list";
const executeId = "manager.device-control.execute";
const category = { id: "devices", title: "电脑与设备" };
const identity = { type: "string", minLength: 1, maxLength: 256 };
const computerTarget = {
  type: "object", additionalProperties: false, required: ["kind", "instanceId"],
  properties: { kind: { const: "computer" }, instanceId: identity, ownerDeviceId: identity }
};
const phoneTarget = {
  type: "object", additionalProperties: false, required: ["kind", "deviceId", "guid"],
  properties: { kind: { const: "phone" }, deviceId: identity, guid: { type: "string", maxLength: 256 } }
};
const displayTarget = (active: boolean): ApiSchema => ({
  type: "object", additionalProperties: false, required: active ? ["kind", "bridgeId", "surfaceId"] : ["kind", "bridgeId"],
  properties: { kind: { const: "android-display" }, bridgeId: identity, ownerDeviceId: identity, ...(active ? { surfaceId: identity } : {}) }
});
const phoneFrameSource = { type: "object", required: ["instanceId", "frameId", "layoutRevision"],
  properties: { instanceId: identity, frameId: identity, layoutRevision: identity }, additionalProperties: true };
const phoneRequestId = { type: "string", minLength: 1, maxLength: 160, pattern: "^[A-Za-z0-9_.:-]+$" };
const webSessionToken = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" };
const point = { type: "number", minimum: 0, maximum: 7680 };
const touchAction = (name: string, properties: Record<string, ApiSchema>): ApiSchema => ({
  type: "object", additionalProperties: false, required: ["type", ...Object.keys(properties)],
  properties: { type: { const: name }, ...properties }
});
const phoneTouchActions = [
  touchAction("click", { x: point, y: point }),
  touchAction("longPress", { x: point, y: point, durationMs: { type: "integer", minimum: 500, maximum: 1200 } }),
  touchAction("swipe", { x: point, y: point, endX: point, endY: point, durationMs: { type: "integer", minimum: 100, maximum: 1200 } }),
  touchAction("back", {})
];
const phoneChangeWait = { type: "object", additionalProperties: false, required: ["waitMs"],
  properties: { waitMs: { type: "integer", minimum: 100, maximum: 5000 }, condition: screenWaitCondition, source: phoneFrameSource } };
const phoneAppProperties = { target: phoneTarget, action: { const: "apps.open" },
  requestId: phoneRequestId, appId: { type: "string", minLength: 3, maxLength: 350 }, source: phoneFrameSource };
const phoneScreenBranches: (Readonly<Record<string, unknown>> & { properties: Record<string, ApiSchema> })[] = [
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: phoneTarget, action: { const: "screen.status" } } },
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: phoneTarget, action: { const: "screen.consent.request" } } },
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: phoneTarget, action: { const: "screen.capture" }, maxWidth: { type: "integer", minimum: 16, maximum: 1920 } } },
  { type: "object", additionalProperties: false, required: ["target", "action", "source"], properties: {
    target: phoneTarget, action: { const: "screen.wait" }, waitMs: { type: "integer", minimum: 100, maximum: 5000 },
    source: phoneFrameSource, condition: screenWaitCondition
  } },
  { type: "object", additionalProperties: false, required: ["target", "action", "requestId", "source", "actions"], properties: {
    target: phoneTarget, action: { const: "input.perform" }, requestId: phoneRequestId, source: phoneFrameSource,
    actions: { type: "array", minItems: 1, maxItems: 32, items: { anyOf: phoneTouchActions } },
    captureAfter: { description: "After completed input, return the current image, or wait for change from the supplied source. Original receipts retain the capture outcome without image bytes.", anyOf: [
      { type: "boolean" }, phoneChangeWait
    ] }
  } },
  { type: "object", additionalProperties: false, required: ["target", "action", "requestId"],
    properties: { target: phoneTarget, action: { enum: ["input.status", "input.cancel"] }, requestId: phoneRequestId } },
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: phoneTarget, action: { const: "apps.list" } } },
  { type: "object", additionalProperties: false, required: ["target", "action", "requestId", "appId"],
    properties: { ...phoneAppProperties, captureAfter: { type: "boolean" } } },
  { type: "object", additionalProperties: false, required: ["target", "action", "requestId", "appId", "source", "captureAfter"],
    properties: { ...phoneAppProperties, captureAfter: phoneChangeWait } }
];
const empty = { type: "object", additionalProperties: false };
const adbPackage = { type: "string", maxLength: 255, pattern: "^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+$" };
const adbSize = { type: "integer", minimum: 1, maximum: 512 * 1024 * 1024 };
const adbActions = {
  "adb.status": { mode: "read", fields: {} },
  "adb.apps.list": { mode: "read", fields: {} },
  "adb.apps.open": { mode: "write", fields: { requestId: phoneRequestId, packageId: adbPackage } },
  "adb.logs.read": { mode: "read", fields: { packageId: adbPackage } },
  "adb.install.begin": { mode: "write", fields: { requestId: phoneRequestId, size: adbSize,
    fileName: { type: "string", maxLength: 255, pattern: "\\.[aA][pP][kK]$" } } },
  "adb.install.chunk": { mode: "write", fields: { requestId: phoneRequestId, offset: { ...adbSize, minimum: 0 },
    data: { type: "string", minLength: 4, maxLength: Math.ceil(adbChunkMaxBytes / 3) * 4 } } },
  "adb.install.commit": { mode: "write", fields: { requestId: phoneRequestId } },
  "adb.install.status": { mode: "read", fields: { requestId: phoneRequestId } },
  "adb.install.cancel": { mode: "write", fields: { requestId: phoneRequestId } }
} as const;
const adbBranches: ApiSchema[] = Object.entries(adbActions).map(([action, { fields }]) => ({
  type: "object", additionalProperties: false, required: ["target", "action", ...Object.keys(fields)],
  properties: { target: displayTarget(false), action: { const: action }, ...fields, agentType: identity, id: identity,
    ...(androidSessionWrites.has(action) || action === "adb.install.cancel" ? { controlSessionId: identity, webSessionToken } : {}) }
}));
const androidSessionBranches = [false, true].flatMap(active => [
  { action: "control.begin", required: ["requestId"] },
  { action: "control.status", required: [] },
  { action: "control.end", required: ["controlSessionId"] }
].map(({ action, required }) => ({ type: "object", additionalProperties: false, required: ["target", "action", ...required],
  properties: { target: displayTarget(active), action: { const: action },
    ...(action === "control.begin" ? { requestId: phoneRequestId } : { controlSessionId: identity }), agentType: identity, id: identity, webSessionToken }
})));
const androidDisplayBranches: ApiSchema[] = [
  ...androidSessionBranches,
  ...adbBranches,
  { type: "object", additionalProperties: false, required: ["target", "action", "requestId"],
    properties: { target: displayTarget(false), action: { const: "display.open" }, requestId: phoneRequestId } },
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: displayTarget(true), action: { const: "display.close" }, controlSessionId: identity, agentType: identity, id: identity, webSessionToken } },
  { type: "object", additionalProperties: false, required: ["target", "action"],
    properties: { target: displayTarget(true), action: { enum: ["screen.status", "screen.capture", "apps.list"] } } },
  ...phoneScreenBranches.filter(branch => {
    const values = (branch.properties?.action as { const?: string; enum?: string[] } | undefined);
    return values?.enum?.includes("input.status") || ["screen.wait", "input.perform", "apps.open"].includes(values?.const ?? "");
  }).map(branch => ({
    ...branch,
    properties: { ...branch.properties, target: displayTarget(true),
      ...(branch.properties.actions && typeof branch.properties.actions === "object"
        ? { actions: { ...branch.properties.actions, items: { anyOf: phoneTouchActions.slice(0, 3) } } } : {}),
      ...(androidSessionWrites.has(String((branch.properties.action as { const?: string })?.const))
        ? { controlSessionId: identity, agentType: identity, id: identity, webSessionToken } : {})
    }
  }))
];
const headers = { "cache-control": "no-store" };
const json = { mediaType: "application/json", schema: { type: "object" } };
const directoryResponse = {
  type: "object", required: ["code", "data"], properties: { code: { const: 0 }, data: {
    type: "object", required: ["targets", "sourceErrors"], properties: {
      localComputerId: { anyOf: [identity, { type: "null" }] },
      targets: { type: "array", items: {
        type: "object", required: ["name", "online", "capabilities", "target"], properties: {
          name: { type: "string" }, platform: { type: "string" }, online: { type: "boolean" }, capabilities: { type: "array", items: { type: "string" } },
          phoneDeviceId: identity,
          enabled: { type: "boolean" }, terminalShells: { type: "array", items: { type: "string" } },
          disabledFeatures: { type: "array", items: { type: "string" } },
          target: { anyOf: [computerTarget, phoneTarget, displayTarget(false), displayTarget(true)] }
        }
      } },
      sourceErrors: { type: "array", items: { type: "object" } }
    }
  } }
};
const success = (data: unknown): ApiOperationResult => ({ status: 200, headers, body: { code: 0, data } });
const unavailable = (status: number, errorCode: string, message: string): ApiOperationResult => ({
  status, headers, body: { code: -1, errorCode, message }
});

type ComputerTarget = { kind: "computer"; instanceId: string; ownerDeviceId?: string };
type PhoneTarget = { kind: "phone"; deviceId: string; guid: string };
export type AndroidDisplayTarget = { kind: "android-display"; bridgeId: string; surfaceId?: string; ownerDeviceId?: string };
type DeviceTarget = ComputerTarget | PhoneTarget | AndroidDisplayTarget;
type ActionBranch = { required: string[]; properties: Record<string, ApiSchema>; [key: string]: unknown };

export type DeviceComputerPort = Readonly<{
  operation: Pick<ApiOperationDefinition, "contract">;
  list(): Promise<{ computers: Record<string, unknown>[]; sourceErrors: readonly unknown[] }>;
  phoneModel?(deviceId: string): string | undefined;
  invoke(input: ApiOperationInput, target: ComputerTarget): Promise<ApiOperationResult>;
  desktopVideo?: {
    operation: Pick<ApiOperationDefinition, "contract">;
    invoke(input: ApiOperationInput, target: ComputerTarget): Promise<ApiOperationResult>;
  };
  observationLabel?(request: ApiOperationInput["request"]): Promise<string | undefined>;
  controlSource?(request: ApiOperationInput["request"], body: Record<string, unknown>): string | undefined;
  androidDisplays?: {
    list(signal?: AbortSignal, ownedOnly?: boolean): Promise<{ targets: Record<string, unknown>[]; sourceErrors: readonly unknown[] }>;
    execute(target: AndroidDisplayTarget, body: Record<string, unknown>, label: string | undefined, signal?: AbortSignal,
      request?: ApiOperationInput["request"]): Promise<ApiOperationResult>;
  };
}>;

function targetBranches(operation: Pick<ApiOperationDefinition, "contract">, target: ApiSchema, omittedField?: string): ActionBranch[] {
  const body = operation.contract.request.body;
  if (body.kind !== "json") throw new TypeError("Device control requires a JSON action contract.");
  const schema = body.schema as { anyOf: ActionBranch[] };
  return schema.anyOf.map(branch => {
    const properties = { ...branch.properties };
    if (omittedField) delete properties[omittedField];
    return { ...branch, required: [...branch.required.filter(field => field !== omittedField), "target"],
      properties: { ...properties, target } };
  });
}

export function createDeviceControlOperations(computer: DeviceComputerPort, owner: ReturnType<typeof createRabiApiOwner>,
  phoneLocation: ApiOperationDefinition): readonly ApiOperationDefinition[] {
  const desktop = computer.operation.contract;
  const displayGamepadBranches = computer.androidDisplays ? targetBranches(computer.operation, displayTarget(true))
    .filter(branch => {
      const action = branch.properties.action as { const?: string } | undefined;
      return ["input.gamepad", "input.gamepad.status", "input.gamepad.close"].includes(action?.const ?? "");
    }).map(branch => (branch.properties.action as { const?: string }).const === "input.gamepad"
      ? { ...branch, properties: { ...branch.properties, controlSessionId: identity } } : branch) : [];
  const requests = {
    description: "Select a target from manager.device-control.targets.list. Agent computer calls require body.intent. Observe with screen.capture without entering control. Use input.perform for keyboard or pointer input, or control.begin to enter manually with a first frame. Transfer computer files with file.stat/file.read or upload.*. Each computer batch returns capture by default. Reuse its source. User exit blocks auto-entry for 30 seconds, not manual control.begin. Retain the original request ID for input status.",
    anyOf: [...targetBranches(computer.operation, computerTarget), ...targetBranches(phoneLocation, phoneTarget, "targetGuid"), ...phoneScreenBranches,
      ...(computer.androidDisplays ? [...androidDisplayBranches, ...displayGamepadBranches] : [])]
  };
  const response = desktop.responses["200"]!;
  const desktopResult = response.schema as { properties: Record<string, ApiSchema> };
  const locationSettingsResult = { type: "object", required: ["enabled", "permission"],
    properties: { enabled: { type: "boolean" }, permission: { enum: ["none", "approximate", "precise"] } } };
  const screenStatusResult = { type: "object", required: ["state"], properties: {
    state: { enum: ["sharing", "consent-required"] },
    layoutRevision: identity,
    windowRevision: { type: "integer", minimum: 0 },
    inputReady: { type: "boolean" },
    activity: { type: "object", required: ["observations"], properties: {
      observations: { type: "array", items: { type: "object", required: ["id", "label"],
        properties: { id: identity, label: identity } } },
      operation: { type: "object", required: ["requestId", "label"], properties: { requestId: phoneRequestId, label: identity } },
      pointer: { type: "object", description: "A current touch or swipe on this layout. Coordinates are fractions of the native phone screen.",
        required: ["requestId", "label", "kind", "x", "y", "startX", "startY", "remainingMs"],
        properties: {
          requestId: phoneRequestId, label: identity, kind: { enum: ["click", "longPress", "swipe"] },
          remainingMs: { type: "integer", minimum: 1, maximum: 1650 },
          ...Object.fromEntries(["x", "y", "startX", "startY"].map(key => [key, { type: "number", minimum: 0, maximum: 1 }]))
        } }
    } }
  } };
  const adbResult = { type: "object", required: ["operation", "state"],
    properties: { operation: { const: "adb" }, state: { type: "string" } } };
  const androidSessionResult = { type: "object", required: ["state"], properties: {
    state: { enum: ["active", "ended", "busy", "absent"] }, controlSessionId: identity, requestId: phoneRequestId,
    expiresAt: { type: "string" }
  } };
  const consentGuideResult = { type: "object", required: ["state"], properties: {
    state: { enum: ["guide-opened", "notification-posted", "notifications-disabled", "guide-unconfirmed"] }
  } };
  const result = { ...desktopResult, properties: { ...desktopResult.properties,
    data: { anyOf: [desktopResult.properties.data!, locationSettingsResult, screenStatusResult, consentGuideResult, adbResult, androidSessionResult] } } };
  const selected = "/api/device-control/targets";
  const video = computer.desktopVideo;
  const videoBody = video?.operation.contract.request.body;
  return [{
    contract: {
      searchable: remoteControlSource, operationId: targetDirectoryId, contractVersion: "1.0.0", exposure: "public", transport: "http",
      method: "GET", pathTemplate: selected, description: "List control targets from the existing computer and RabiLink phone owners.",
      request: { path: empty, query: { type: "object", additionalProperties: false,
        properties: { kind: { enum: ["android-display"] }, location: { enum: ["local"] } } }, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": { ...json, schema: directoryResponse }, default: json },
      effects: { mode: "read", description: "Read current device identities, capabilities, and connection state." },
      recovery: { strategy: "repeatable-read", description: "Refresh the directory when a target changes or a source becomes unavailable." },
      validators: []
    },
    searchLanes: ({ request }) => [remoteControlSearch(computer, request)],
    discovery: { title: "列出设备控制目标", summary: "返回本机电脑、远端电脑、手机和 Android 独立屏的原始 target 及能力。远端目标保留 ownerDeviceId，供统一设备控制直接使用。",
      category, keywords: ["设备控制", "控制设备", "手机控制", "远端节点", "device control"], relatedOperations: [executeId] },
    async handler(input) {
      if (!hasAuthenticatedConnectionRequest(input.request)) return unavailable(401, "DEVICE_CONTROL_AUTH_REQUIRED", "Use an authenticated Rabi connection.");
      const ownedOnly = input.query.location === "local";
      if (ownedOnly && input.query.kind !== "android-display") return unavailable(400, "DEVICE_CONTROL_TARGET_FILTER_INVALID", "Use location=local with kind=android-display.");
      if (input.query.kind === "android-display") {
        const displays = await computer.androidDisplays?.list(input.signal, ownedOnly);
        input.signal?.throwIfAborted();
        hasAuthenticatedConnectionRequest(input.request);
        return success(displays ?? { targets: [], sourceErrors: [] });
      }
      const [computers, phones, displays] = await Promise.allSettled([
        computer.list(), owner.homeDevices(input.signal, true), computer.androidDisplays?.list(input.signal)
      ]);
      input.signal?.throwIfAborted();
      hasAuthenticatedConnectionRequest(input.request);
      const targets: Record<string, unknown>[] = [];
      const sourceErrors: unknown[] = [];
      let localComputerId: string | null = null;
      if (computers.status === "fulfilled") {
        sourceErrors.push(...computers.value.sourceErrors);
        for (const row of computers.value.computers) {
          if (typeof row.instanceId !== "string" || !row.instanceId) continue;
          if (row.local === true) localComputerId ??= row.instanceId;
          // Publish availability only. Private settings and machine paths stay with the original owner.
          const settings = row.computerSettings as { enabled?: boolean; features?: Record<string, unknown> } | undefined;
          const enabled = settings?.enabled ?? row.enabled;
          const disabledFeatures = Object.entries(settings?.features ?? {}).filter(([, value]) => value === false).map(([key]) => key);
          targets.push({ name: row.name || row.hostname || row.instanceId,
            ...(typeof enabled === "boolean" ? { enabled } : {}),
            ...(disabledFeatures.length ? { disabledFeatures } : {}),
            ...(Array.isArray(row.terminalShells) ? { terminalShells: row.terminalShells.filter(shell => typeof shell === "string") } : {}), ...(typeof row.platform === "string" ? { platform: row.platform } : {}),
            online: row.status === "online", capabilities: row.capabilities ?? [],
            target: { kind: "computer", instanceId: row.instanceId, ...(row.ownerDeviceId ? { ownerDeviceId: row.ownerDeviceId } : {}) } });
        }
      } else sourceErrors.push({ source: "computers", message: "Unable to read the computer directory." });
      if (phones.status === "fulfilled") {
        for (const row of phones.value.devices) if (row.deviceKind === "phone") {
          targets.push({ name: row.labels?.alias || row.name, online: row.online, capabilities: row.capabilities,
            target: { kind: "phone", deviceId: row.id, guid: row.guid } });
        }
      } else sourceErrors.push({ source: "phones", message: "Unable to read the phone directory." });
      if (displays.status === "fulfilled" && displays.value) {
        targets.push(...displays.value.targets);
        sourceErrors.push(...displays.value.sourceErrors);
      } else if (displays.status === "rejected") sourceErrors.push({ source: "android-display", message: "Unable to read Android display bridges." });
      return success({ targets, sourceErrors, localComputerId });
    }
  }, {
    contract: {
      operationId: "manager.device-control.phone-screen.events", contractVersion: "1.0.0", exposure: "public", transport: "sse",
      method: "GET", pathTemplate: "/api/device-control/phone-screen/events",
      description: "Observe screen status invalidations for one authorized RabiLink phone.",
      request: { path: empty, query: { type: "object", additionalProperties: false, required: ["deviceId", "guid"],
        properties: { deviceId: identity, guid: { type: "string", maxLength: 256 } } },
        headers: { type: "object", properties: { "last-event-id": { type: "string", pattern: "^[A-Za-z0-9_-]{1,80}$" } } },
        body: { kind: "none" } },
      responses: { "200": { mediaType: "text/event-stream; charset=utf-8", stream: { framing: "sse-json", maxFrameBytes: 512,
        frameSchema: { type: "object", additionalProperties: false, properties: {
          event: { enum: ["ready", "phone_screen_changed"] }, id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,80}$" },
          data: empty, comment: { const: "keepalive" }
        } }, completion: "Disconnect or credential change ends this stream.",
        cancellation: "Close the authorized Relay connection." } }, default: json },
      effects: { mode: "read", description: "Listen for phone screen invalidations without reading screenshot content." },
      recovery: { strategy: "reconnect-and-read", description: "Reconnect with the last event ID and read the current screen status." },
      validators: []
    },
    async handler(input) {
      if (!hasAuthenticatedConnectionRequest(input.request)) return unavailable(401, "DEVICE_CONTROL_AUTH_REQUIRED", "Use an authenticated Rabi connection.");
      const lifecycle = owner.assertLifecycle(input.request);
      if (lifecycle) return lifecycle;
      const lastEventId = input.request.headers["last-event-id"];
      return owner.phoneScreenEvents(String(input.query.deviceId), String(input.query.guid), input.signal,
        typeof lastEventId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(lastEventId) ? lastEventId : undefined);
    }
  }, {
    contract: {
      ...desktop, operationId: executeId, pathTemplate: "/api/device-control/execute",
      description: "Use the selected device for desktop observation, input, file transfer, recording, annotations or mobile actions.",
      request: { ...desktop.request, path: empty, body: { ...desktop.request.body as Extract<typeof desktop.request.body, { kind: "json" }>, schema: requests } },
      responses: { "200": { ...response, schema: result }, default: json },
      effects: { ...desktop.effects, request: { bodyPath: ["action"], modes: {
        ...desktop.effects.request?.modes, "screen.status": "read", "screen.consent.request": "write", "apps.list": "read", "apps.open": "write",
        "location.read": "read", "location.settings.read": "read", "location.settings.update": "write",
        ...(computer.androidDisplays ? { "display.open": "write", "display.close": "write",
          ...Object.fromEntries(Object.entries(adbActions).map(([name, value]) => [name, value.mode])) } : {})
      } } },
    },
    discovery: { title: "设备控制", summary: "从设备目录选 target。电脑只看屏幕用 screen.capture，等待变化用 screen.wait。操作键鼠用 input.perform 自动进入共享操控并返回 capture，手动进入用 control.begin，退出用 control.end。传文件用 file.stat、file.read 或 upload.begin/write/commit，结果不明查 upload.status。手机与 Android 独立屏按目标能力使用触屏、应用、定位、手柄与 ADB。可用 view=input 配合 targetKind 和 action 只查对应参数。",
      category, tags: ["桌面控制", "文件传输", "移动设备"], keywords: ["桌面控制", "电脑桌面", "查看屏幕", "截图", "移动鼠标", "文件传输", "上传文件", "下载文件", "读取文件", "文件管理", "file.stat", "file.read", "upload.begin", "upload.write", "upload.commit", "upload.status", "upload.abort", "设备控制", "操作设备", "手机控制", "电脑控制", "触屏", "点按", "滑动", "应用目录", "打开手机应用", "跨机", "手柄", "虚拟屏", "gamepad", "phone location", "device control", "ADB", "APK", "安装应用", "调试日志"],
      inputSources: [{ field: "body.target", operationId: targetDirectoryId, resultPath: "/data/targets", valuePath: "/target" }],
      relatedOperations: [targetDirectoryId, desktop.operationId, phoneLocation.contract.operationId] },
    async handler(input) {
      if (!hasAuthenticatedConnectionRequest(input.request)) return unavailable(401, "DEVICE_CONTROL_AUTH_REQUIRED", "Use an authenticated Rabi connection.");
      const { target, ...body } = input.body as Record<string, unknown> & { target: DeviceTarget };
      if (target.kind === "computer") return computer.invoke({ ...input, body }, target);
      const lifecycle = owner.assertLifecycle(input.request);
      if (lifecycle) return lifecycle;
      if (target.kind === "android-display") {
        if (!computer.androidDisplays) return unavailable(503, "ANDROID_DISPLAY_UNAVAILABLE", "The Android display owner is unavailable.");
        const label = ["input.perform", "input.gamepad", "apps.open", "screen.capture", "screen.wait"].includes(String(body.action))
          ? await computer.observationLabel?.(input.request) : undefined;
        input.signal?.throwIfAborted();
        hasAuthenticatedConnectionRequest(input.request);
        const result = await computer.androidDisplays.execute(target, body, label, input.signal, input.request);
        hasAuthenticatedConnectionRequest(input.request);
        return result;
      }
      const forwarded = { ...body, targetGuid: target.guid };
      let result: ApiOperationResult;
      if (["screen.", "input.", "apps."].some(prefix => String(body.action).startsWith(prefix))) {
        const showsNotice = ["screen.capture", "screen.wait", "input.perform", "apps.open"].includes(String(body.action));
        const observerLabel = showsNotice ? await computer.observationLabel?.(input.request) : undefined;
        input.signal?.throwIfAborted();
        hasAuthenticatedConnectionRequest(input.request);
        result = await owner.phoneScreen(target.deviceId, { ...forwarded, ...(observerLabel ? { observerLabel } : {}) }, input.signal);
      } else {
        result = await owner.phoneLocation(target.deviceId, forwarded, input.signal);
      }
      input.signal?.throwIfAborted();
      hasAuthenticatedConnectionRequest(input.request);
      return result;
    }
  }, ...(video && videoBody?.kind === "json" ? [{
    contract: {
      ...video.operation.contract, operationId: DEVICE_DESKTOP_VIDEO_OPERATION, pathTemplate: "/api/device-control/desktop-video",
      request: { ...video.operation.contract.request, path: empty, body: { ...videoBody, schema: {
        ...(videoBody.schema as { type: string }),
        required: [...(videoBody.schema as { required: string[] }).required, "target"],
        properties: { ...(videoBody.schema as { properties: Record<string, ApiSchema> }).properties, target: computerTarget }
      } } }
    },
    async handler(input: ApiOperationInput) {
      if (!hasAuthenticatedConnectionRequest(input.request)) return unavailable(401, "DEVICE_CONTROL_AUTH_REQUIRED", "Use an authenticated Rabi connection.");
      const { target, ...body } = input.body as Record<string, unknown> & { target: ComputerTarget };
      return video.invoke({ ...input, body }, target);
    }
  }] : [])];
}
