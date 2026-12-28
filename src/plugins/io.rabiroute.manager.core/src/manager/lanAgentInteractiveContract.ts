import { ApiContractError, type ApiOperationContract, type ApiOperationDefinition, type ApiOperationInput, type ApiOperationResult, type ApiSchema } from "@rabiroute/host-api/manager/apiOperationContract";
import type { LanAgentRoutesContext } from "./lanAgentRoutes.js";
import { assertTrustedLanAgentPrincipal } from "@rabiroute/host-api/manager/lanAgentRequestAccess";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import { lanAgentManagementTransportFailure } from "@rabiroute/host-api/manager/lanAgentManagementContract";
import { TERMINAL_LIMITS, terminalIdSchema, terminalRequestSchema, terminalSnapshotSchema, terminalListSchema,
  terminalEventSchema, terminalReadSchema, computerRequestSchema, computerResponseSchema, isComputerReadOnlyAction, COMPUTER_ACTIONS, TERMINAL_ACTIONS, terminalActionDefinition } from "@rabiroute/host-api/shared/agentInteractiveProtocol";

export const LAN_AGENT_INTERACTIVE_ROUTES = Object.freeze([
  { key: "terminals.list", method: "GET", pathTemplate: "/api/lan-agent/instances/:instanceId/terminals" },
  { key: "terminals.execute", method: "POST", pathTemplate: "/api/lan-agent/instances/:instanceId/terminals" },
  { key: "terminals.read", method: "GET", pathTemplate: "/api/lan-agent/instances/:instanceId/terminals/:terminalId" },
  { key: "terminals.events", method: "GET", pathTemplate: "/api/lan-agent/instances/:instanceId/terminals/:terminalId/events" },
  { key: "computer.execute", method: "POST", pathTemplate: "/api/lan-agent/instances/:instanceId/computer" }
] as const);
for (const route of LAN_AGENT_INTERACTIVE_ROUTES) Object.freeze(route);
export type InteractiveRoute = typeof LAN_AGENT_INTERACTIVE_ROUTES[number];
export type InteractiveContext = Pick<LanAgentRoutesContext, "registry" | "isManagementRequestAuthorized" | "work">;
const text = { type: "string" };
const failure = { mediaType: "application/json", schema: { type: "object", required: ["code", "message"], properties: {
  code: { const: -1 }, message: text, uncertain: { type: "boolean" }, mutationOutcome: {enum:["not_started","unknown"]}, errorCode: text, field: text, reason: text, repair: text, retryable: { const: false },
  help: { type: 'object', required: ['method', 'path'], properties: { method: { const: 'GET' }, path: text }, additionalProperties: false }
}, additionalProperties: false } };
const json = (data: ApiSchema) => ({ mediaType: "application/json", schema: { type: "object", required: ["code", "data"],
  properties: { code: { const: 0 }, data }, additionalProperties: false } });
// Core can be installed on a Host whose screenshot contract only describes PNG.
const desktopResponseSchema = {
  ...computerResponseSchema,
  anyOf: (computerResponseSchema.anyOf as readonly { properties?: Record<string, { const?: unknown }> }[]).map(branch =>
    branch.properties?.mimeType?.const === "image/png"
      ? { ...branch, properties: { ...branch.properties, mimeType: { enum: ["image/png", "image/jpeg"] } } }
      : branch),
};
const terminalHelp = {
  "terminals.list": {
    title: "查看终端与可用 Shell",
    summary: "按电脑实例查询可用 Shell（shells）和已有终端（sessions）。完整远端主机保留 ownerDeviceId，经原 Peer 转接。打开新终端用 terminals.execute，读取原会话用 terminals.read。",
    keywords: ["可用终端", "终端列表", "查询终端", "可用 Shell", "shells"]
  },
  "terminals.execute": {
    title: "终端命令与会话管理",
    summary: "执行命令用 open，提供新 terminalId、可用 shell 和 command。省略命令和模式可打开交互终端。支持命令模式的节点可选 background（执行后结束）、resident（受管常驻）、detached（仅确认启动 PID）。input 按 sequence 输入，get 查状态，close 结束受管会话。",
    keywords: ["执行命令", "运行命令", "终端执行", "打开终端", "命令行", "远程终端", "后台命令", "查进程", "PowerShell", "cmd", "bash", "shell", "run command"]
  },
  "terminals.read": {
    title: "读取终端输出与退出结果",
    summary: "用原 terminalId 读取状态和输出，用 nextOutputSequence 续读 after。可用 waitMs 等待新输出，遇到 truncated 或 gap 需核对缺口。",
    keywords: ["查看终端输出", "读取日志", "退出码", "命令结果", "terminal output"]
  },
  "terminals.events": {
    title: "订阅终端实时输出",
    summary: "通过 SSE 订阅原 terminalId 的输出、退出与断连事件。用 after 从已读序号续接，关闭订阅不会停止命令。",
    keywords: ["终端订阅", "追踪日志", "实时日志", "实时输出", "terminal events", "SSE"]
  },
};

function terminalDiscovery(key: keyof typeof terminalHelp) {
  const help = terminalHelp[key];
  return {
    ...help,
    category: { id: "devices.terminal", parentId: "devices", title: "终端命令", description: "运行命令、管理 Shell 会话与读取输出" },
    keywords: ["终端", "terminal", "终端会话", ...help.keywords],
    inputSources: [
      { field: "path.instanceId", operationId: "manager.lan-agent.instances.list", resultPath: "/instances", valuePath: "/instanceId" },
      ...(key === "terminals.events" || key === "terminals.read"
        ? [{ field: "path.terminalId", operationId: "manager.lan-agent.terminals.list", resultPath: "/data/sessions", valuePath: "/terminalId" }]
        : [])
    ],
    relatedOperations: ["manager.lan-agent.computers.list", ...Object.keys(terminalHelp).filter(other => other !== key).map(other => "manager.lan-agent." + other)]
  };
}

export function interactiveApiContract(route: InteractiveRoute): ApiOperationContract {
  const names = [...route.pathTemplate.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)].map(match => match[1]!);
  const stream = route.key === "terminals.events";
  const computer = route.key === "computer.execute";
  return { operationId: `manager.lan-agent.${route.key}`, contractVersion: "1.0.0", method: route.method, pathTemplate: route.pathTemplate,
    exposure: "public", transport: stream ? "sse" : "http", description: route.key === "computer.execute" ? "Observe or operate a desktop, or transfer files on an identified computer instance." : terminalHelp[route.key].summary,
    request: { path: { type: "object", required: names, properties: Object.fromEntries(names.map(name => [name, name === "terminalId" ? terminalIdSchema : text])), additionalProperties: false },
      query: { type: "object", additionalProperties: true }, headers: { type: "object", additionalProperties: true },
      body: route.method === "GET" ? { kind: "none" } : { kind: "json", allowAnyContentType: true, maxBytes: Number.MAX_SAFE_INTEGER,
        schema: route.key === "computer.execute" ? computerRequestSchema : terminalRequestSchema } },
    responses: { "200": stream ? { mediaType: "text/event-stream; charset=utf-8", stream: { framing: "sse-json", maxFrameBytes: TERMINAL_LIMITS.streamQueueBytes,
      frameSchema: { anyOf: [
        { type: "object", required: ["id", "data"], properties: { id: text, data: terminalEventSchema }, additionalProperties: false },
        { type: "object", required: ["comment"], properties: { comment: text }, additionalProperties: false }
      ] }, completion: "EOF after exit/disconnected and all accepted queued output; bounded replay emits gap before retained events.",
      cancellation: "Disconnect, revocation or registration retirement removes the viewer, stops keepalive, discards its queue and drains the iterator before releasing the lease. It never closes or re-executes the remote terminal." } }
      : json(route.key === "terminals.list" ? terminalListSchema : route.key === "terminals.read" ? terminalReadSchema
        : computer ? desktopResponseSchema : { anyOf: [terminalSnapshotSchema, terminalListSchema] }),
      "400": failure, "401": failure, "403": failure, "409": failure, "503": failure },
    effects: { mode: stream ? "bounded-subscription" : route.method === "POST" ? "remote-interactive-action" : "remote-read",
      ...(route.key === "computer.execute" || route.key === "terminals.execute" ? { request: { bodyPath: ["action"], modes: Object.fromEntries(Object.entries(route.key === "computer.execute" ? COMPUTER_ACTIONS : TERMINAL_ACTIONS).map(([action, value]) => [action, value.readOnly ? "read" as const : "write" as const])) } } : {}),
      description: computer ? "Observation uses read-only actions. Agent input.perform joins shared control automatically and returns a frame after the batch. control.begin enters manually with a first frame. control.end leaves it. User exit blocks auto-entry for 30 seconds. input.background addresses one window, windows.activate explicitly requests focus, and input.gamepad uses a separate controller. The target owns arbitration and cleanup."
        : "The selected host or connector owns terminal sessions and ordered input. Output replay is bounded. Check the original session for acceptance and exit." },
    recovery: { strategy: "query-original-session-and-sequence", description: computer
      ? "Use recording.status with the original recordingId on the same instance before retrying an uncertain recording command. Use input.status with the original requestId on the same instance after an uncertain batch. Read control.status and end the original controlSessionId if it remains active. A conflicting gesture can interrupt a batch without ending control. Check completedActions before continuing. For an uncertain upload, query upload.status with the original uploadId."
      : "Retain ownerDeviceId, instanceId and terminalId. Check the original session and nextInputSequence before further input. Resume output with after=nextOutputSequence. Handle gap/disconnected without replaying commands or reopening a terminal." },
    validators: [{ id: "lan-agent.interactive.original-admission", description: "Use the authenticated public connection or existing local management identity. Revalidate that original admission before remote dispatch and after awaited completion; revocation never falls back to local identity." },
      { id: "lan-agent.interactive.native-protocol", description: computer
        ? "The original executor validates desktop actions, absolute file paths, versions, chunk offsets and digests."
        : "The original executor validates advertised shells, terminal identity, working directory, UTF-8 input and sequence receipts." },
      { id: "lan-agent.interactive.replay-and-capacity", description: "Read after/waitMs use Number(first query value or zero); the replay owner validates safe ordered cursors, bounded waits, viewer counts and connection identity. All admitted callers share the same capacities. Only protocol keepalive uses a timer." }]
  };
}
export function interactiveOperation(route: InteractiveRoute, context: InteractiveContext,
  owner: (input: ApiOperationInput, assertAuthorized: () => void) => ApiOperationResult | Promise<ApiOperationResult>): ApiOperationDefinition {
  return { contract: interactiveApiContract(route),
    ...(route.key !== "computer.execute" ? { discovery: terminalDiscovery(route.key) } : {}),
    ...(route.key === "computer.execute" ? { discovery: {
      title: "电脑控制",
      summary: "按实例调用。已有 instanceId 时使用。只看屏幕用 screen.capture 或 windows.inspect。键鼠 input.perform 自动进入共享操控并返回 capture，手动进入用 control.begin，等待画面用 screen.wait。用 input.status 查原请求，control.end 退出本次控制。文件读取用 file.stat、file.read，传输用 upload.*。完整主机保留 ownerDeviceId 和 x-rabiroute-proxy-contract。",
      relatedOperations: ["manager.lan-agent.computers.list", "manager.device-control.execute", "manager.rabilink.peer.http.get", "manager.rabilink.peer.http.post", "manager.rabilink.peer.http.patch"],
      category: { id: "devices.computer", parentId: "devices", title: "电脑实例", description: "已取得实例标识时使用的桌面与文件操作" },
      keywords: ["电脑控制", "操作电脑", "控制电脑", "桌面操作", "远程控制", "远程桌面", "看屏幕", "截图", "等待画面变化", "批量输入", "录屏", "文件读取", "file.read", "upload.status", "屏幕标注", "动态跟踪", "桌面画布", "说明卡", "描边动效", "annotation.show", "annotation.track.start", "desktop canvas", "callout", "鼠标", "键盘", "拖拽", "后台输入", "后台截图", "最小化", "切换前台", "手柄", "screen.capture", "screen.wait", "input.perform", "input.background", "input.gamepad", "computer control", "remote desktop", "annotation", "tracking", "shared input"],
      inputSources: [{ field: "path.instanceId", operationId: "manager.lan-agent.instances.list", resultPath: "/instances", valuePath: "/instanceId" }]
    } } : {}),
    handler: async input => {
    const headers = { "cache-control": "no-store" };
    const action = (input.body as Record<string, unknown> | undefined)?.action;
    const readOnly = route.method === "GET" || route.key === "terminals.execute" && terminalActionDefinition(String(action))?.readOnly === true || route.key === "computer.execute" && isComputerReadOnlyAction(String(action));
    const result = (status: number, message: string): ApiOperationResult => ({ status, headers, body: { code: -1, message, ...(!readOnly ? { uncertain: true } : {}) } });
    const principal = assertTrustedLanAgentPrincipal(input.request);
    const allowed = () => hasAuthenticatedConnectionRequest(input.request) || context.isManagementRequestAuthorized(input.request, input.url);
    if (!allowed()) return result(401, "A verified connection identity is required.");
    const guard = () => { if (assertTrustedLanAgentPrincipal(input.request) !== principal || !allowed()) throw new Error("Connection identity changed; interactive request stopped."); };
    const featureGuard = () => { guard(); if (route.key.startsWith("terminals.") && route.key !== "terminals.list" && !(route.key === "terminals.execute" && terminalActionDefinition(String(action))?.recovery)) context.registry.assertComputerFeature(input.path.instanceId!, "terminal"); };
    let output: ApiOperationResult | undefined;
    try { featureGuard(); output = await owner(input, featureGuard); guard(); return output; }
    catch (error) { if (output?.stream) await output.stream.cancel(error);
      try { guard(); } catch { return result(403, "Connection identity changed; interactive request stopped."); }
      if ((error as { code?: unknown })?.code === 'TERMINAL_STREAM_NOT_FOUND' && route.key.startsWith('terminals.')) {
        const path = `/api/lan-agent/instances/${encodeURIComponent(input.path.instanceId!)}/terminals`;
        const example = JSON.stringify({ action: 'open', terminalId: input.path.terminalId, shell: '<selected data.shells value>' });
        return { status: 400, headers, body: { code: -1, errorCode: 'TERMINAL_STREAM_NOT_FOUND', field: 'path.terminalId', reason: 'terminal_stream_not_open',
          message: error instanceof Error ? error.message : 'Terminal stream is not open on this connection.', retryable: false,
          help: { method: 'GET', path },
          repair: `Read GET ${path} for data.shells and data.sessions; GET /api/lan-agent/instances identifies the same instance and its terminalShells. `
            + `Read GET /api/agent/help?operationId=manager.lan-agent.terminals.execute for the open contract. If opening this session is authorized, POST ${path} ${example}; keep the same terminalId and choose shell from data.shells. `
            + 'This error means the output stream is absent on this Manager connection, not that the remote process or file is missing. Discovery does not open a terminal, execute commands or replay prior input. Lookup failures and 401/403 must be resolved as connection/access failures.' } };
      }
      if ((error as { code?: string })?.code?.startsWith("COMPUTER_")) {
        const value = error as Error & { code: string; feature?: string; field?:string; uncertain?:boolean; deliveryFrameSent?:boolean; mutationOutcome?:string; nextAction?:string };
        const settingsDisabled = value.code === "COMPUTER_FEATURE_DISABLED" || value.code === "COMPUTER_DYNAMIC_DISABLED";
        const resultUnknown = value.uncertain === true || value.code === "COMPUTER_RESULT_UNCERTAIN";
        const uncertain = !readOnly && resultUnknown;
        const conflict = ["COMPUTER_REQUEST_CONFLICT","COMPUTER_LAYER_CHANGED","COMPUTER_CONTROL_BUSY","COMPUTER_USER_EXITED","COMPUTER_CONTROL_NOT_ACTIVE","COMPUTER_SOURCE_MISMATCH","COMPUTER_LAYER_SOURCE_MISMATCH","COMPUTER_FRAME_EXPIRED"].includes(value.code);
        const unavailable = value.code.includes("UNAVAILABLE") || value.code.startsWith("COMPUTER_NATIVE_");
        // A format check describes this dispatch. The original ID may already have a remote receipt.
        const notStarted = value.code !== "COMPUTER_IMAGE_VIEW_UNSUPPORTED"
          && (value.deliveryFrameSent === false || value.mutationOutcome === "not_started");
        const status = settingsDisabled ? 403 : resultUnknown ? 503 : conflict ? 409 : unavailable ? 503 : 400;
        const repair = settingsDisabled ? "Open RabiLink → 电脑控制 and update this target's visible settings."
          : resultUnknown ? readOnly ? "The original status lookup is unavailable. Read the same original resource status; this failed lookup is not evidence of a write or an absent resource." : "Query the original input.status, control.status or annotation status with its original request/resource ID. Do not repeat the input or change its ID."
          : value.nextAction ?? `Read GET /api/agent/help?operationId=${encodeURIComponent(interactiveApiContract(route).operationId)} and the original resource status. Correct the reported field or target availability without replaying an accepted action.`;
        return {status,headers,body:{code:-1,errorCode:value.code,field:value.field ?? (settingsDisabled ? value.feature ? `features.${value.feature}` : "computerSettings" : value.code === "COMPUTER_REQUEST_CONFLICT" ? "requestId" : "operation"),message:value.message,repair,retryable:false,
          ...(!readOnly && notStarted ? {mutationOutcome:"not_started",uncertain:false} : uncertain ? {mutationOutcome:"unknown",uncertain:true} : !readOnly && Object.hasOwn(value,"uncertain") ? {uncertain:value.uncertain} : {})}};
      }
      if (error instanceof ApiContractError) throw error;
      const transport = lanAgentManagementTransportFailure(error, interactiveApiContract(route).operationId, readOnly);
      if (transport) return transport;
      return result(400, error instanceof Error ? error.message : String(error)); }
  } };
}
