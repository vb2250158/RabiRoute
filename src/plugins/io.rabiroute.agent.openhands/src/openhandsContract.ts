import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

/**
 * Pure contract layer for the OpenHands adapter.
 *
 * Everything here reads only the documented Agent Server HTTP contract, or the
 * on-disk/PATH facts a scan may show, and stays free of host-api imports so it can
 * be exercised by `node --test` without a Manager.
 *
 * Ownership: the OpenHands Agent Server (started by Agent Canvas or by
 * `python -m openhands.agent_server`) owns conversations, agents, tools and their
 * lifecycle. RabiRoute only reads that server's REST contract and posts messages
 * to it. Nothing here installs OpenHands, starts its server, writes user-level
 * configuration or bypasses its session API key.
 */

/** Verified default bind used by the Agent Server CLI (`--port 8000`, `--host 127.0.0.1`). */
export const OPENHANDS_DEFAULT_BASE_URL = "http://127.0.0.1:8000";

/** Verified credential header name from `agent_server/dependencies.py`. */
export const OPENHANDS_SESSION_KEY_HEADER = "X-Session-API-Key";

/** Verified credential environment variables read by the server's config. */
export const OPENHANDS_SESSION_KEY_ENV = ["SESSION_API_KEY", "OH_SESSION_API_KEYS_0"] as const;

export const OPENHANDS_CANVAS_PACKAGE = "@openhands/agent-canvas";
export const OPENHANDS_CANVAS_INSTALL_COMMAND = `npm install -g ${OPENHANDS_CANVAS_PACKAGE}`;
export const OPENHANDS_CANVAS_START_COMMAND = "agent-canvas";
export const OPENHANDS_AGENT_SERVER_COMMAND = "python -m openhands.agent_server --port 8000";
export const OPENHANDS_DOCKER_COMMAND =
  "docker run -it --rm -p 127.0.0.1:8000:8000 -e AGENT_CANVAS_ALLOW_LAN_SESSION_KEY=true -v openhands-state:/home/openhands/.openhands -v <PROJECTS_PATH>:/projects ghcr.io/openhands/agent-canvas:1.51.0";
export const OPENHANDS_DOC_URL = "https://docs.openhands.dev/openhands/usage/agent-canvas/backends";
export const OPENHANDS_SERVER_DOC_URL = "https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-agent-server";
export const OPENHANDS_REPO_URL = "https://github.com/OpenHands/OpenHands";

/** Agent Canvas requires Node 24 or later (npm `engines`). */
export const OPENHANDS_MIN_NODE_MAJOR = 24;

/** Verified routes; every conversation route is mounted under the `/api` prefix. */
export const OPENHANDS_ROUTES = {
  alive: "/alive",
  health: "/health",
  conversations: "/api/conversations",
  conversationSearch: "/api/conversations/search",
  conversationCount: "/api/conversations/count"
} as const;

/** Server page size allows 1..100 items (`limit` query, `le=100`). */
export const OPENHANDS_MAX_PAGE_SIZE = 100;

export type OpenHandsFailureClass =
  | "not-installed"
  | "service"
  | "auth"
  | "session"
  | "protocol"
  | "timeout"
  | "turn";

export type OpenHandsFailure = { class: OpenHandsFailureClass; message: string; repair: string };

export type OpenHandsConversation = {
  /** Full opaque conversation UUID; the only value the event route accepts as identity. */
  id: string;
  name: string;
  /** `workspace.working_dir` reported by the server, when present. */
  workspacePath?: string;
  updatedAt?: string;
  createdAt?: string;
  executionStatus?: string;
  live: boolean;
};

export type OpenHandsConversationPage = {
  conversations: OpenHandsConversation[];
  nextPageId?: string;
  brokenIds: string[];
};

type Environment = Record<string, string | undefined>;

/**
 * Normalizes a configured service address.
 *
 * A bare `host:port` value is accepted because users copy it from the canvas
 * startup summary, but only `http`/`https` survive validation.
 */
export function normalizeBaseUrl(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return OPENHANDS_DEFAULT_BASE_URL;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`OpenHands 服务地址无法解析：${trimmed}。填写形如 ${OPENHANDS_DEFAULT_BASE_URL} 的 http(s) 地址。`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`OpenHands 服务地址必须是 http 或 https：${trimmed}。`);
  }
  parsed.hash = "";
  parsed.search = "";
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

/** Joins a route onto the normalized base URL without doubling separators. */
export function openhandsUrl(baseUrl: string | undefined, pathname: string, query?: Record<string, string | number | undefined>): string {
  const base = normalizeBaseUrl(baseUrl);
  const route = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const url = new URL(`${base}${route}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/** OpenHands normalizes Windows paths before comparing them; mirrors that rule. */
export function normalizeWorkspacePath(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** The state directory both the Docker volume and the local install use. */
export function resolveOpenHandsStateDir(home: string = os.homedir()): string {
  return path.join(home, ".openhands");
}

export type OpenHandsLaunch = { kind: "cli"; command: string } | { kind: "none" };

type LaunchProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  isFile?: (filePath: string) => boolean;
}>;

function defaultIsFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function executableNames(platform: NodeJS.Platform): string[] {
  return platform === "win32"
    ? ["agent-canvas.cmd", "agent-canvas.exe", "agent-canvas", "openhands.cmd", "openhands.exe", "openhands"]
    : ["agent-canvas", "openhands"];
}

/** Finds any of `names` on the configured PATH without spawning it. */
export function findExecutableOnPath(names: readonly string[], options: LaunchProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const paths = platform === "win32" ? path.win32 : path.posix;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
    const trimmed = directory.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed) continue;
    for (const name of names) {
      const candidate = paths.join(trimmed, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Finds the Agent Canvas / OpenHands launcher without spawning it. */
export function findOpenHandsOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const platform = options.platform ?? process.platform;
  return findExecutableOnPath(executableNames(platform), options);
}

/**
 * Resolves how a user would start OpenHands, and whether an entry point exists.
 *
 * Preference order: explicit `OPENHANDS_CLI_BIN`, the npm global layout, then the
 * configured PATH. A `.cmd` shim is reported as-is; this adapter never runs it.
 */
export function detectOpenHandsLaunch(options: LaunchProbeOptions = {}): OpenHandsLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const paths = platform === "win32" ? path.win32 : path.posix;

  const configured = env.OPENHANDS_CLI_BIN?.trim();
  if (configured) return { kind: "cli", command: configured };

  const candidates: string[] = [];
  const appData = env.APPDATA?.trim();
  if (platform === "win32" && appData) {
    candidates.push(paths.join(appData, "npm", "agent-canvas.cmd"));
    candidates.push(paths.join(appData, "npm", "agent-canvas.ps1"));
    candidates.push(paths.join(appData, "npm", "openhands.cmd"));
  }
  const localAppData = env.LOCALAPPDATA?.trim();
  if (platform === "win32" && localAppData) candidates.push(paths.join(localAppData, "npm", "agent-canvas.cmd"));
  if (platform !== "win32") {
    const prefix = env.npm_config_prefix?.trim();
    if (prefix) candidates.push(paths.join(prefix, "bin", "agent-canvas"));
    candidates.push("/usr/local/bin/agent-canvas", "/opt/homebrew/bin/agent-canvas");
  }
  for (const candidate of candidates) if (isFile(candidate)) return { kind: "cli", command: candidate };

  const onPath = findOpenHandsOnPath(options);
  return onPath ? { kind: "cli", command: onPath } : { kind: "none" };
}

export type OpenHandsFormFacts = {
  /** An `agent-canvas` / `openhands` launcher exists on this machine. */
  cli: boolean;
  cliPath?: string;
  /** The Agent Server answered `GET /alive`. */
  service: boolean;
  /** A `docker` launcher exists; container presence is NOT proven by this. */
  dockerCli: boolean;
  /** `~/.openhands` exists (local install or a container state volume bind). */
  stateDir: boolean;
  stateDirPath: string;
};

export type OpenHandsTriState = "not-installed" | "service-stopped" | "online";

/**
 * The three actionable states the card must show, derived only from proven facts.
 *
 * "A port answers" is deliberately not part of `installed`: an unrelated process
 * answering `/alive` cannot make this Agent look installed.
 */
export function describeOpenHandsTriState(facts: Pick<OpenHandsFormFacts, "cli" | "service" | "stateDir">): OpenHandsTriState {
  if (facts.service) return "online";
  if (facts.cli || facts.stateDir) return "service-stopped";
  return "not-installed";
}

export type OpenHandsNextStep = { state: OpenHandsTriState; title: string; detail: string; commands: string[] };

/** Actionable next step for each tri-state, with the exact command to run. */
export function openHandsNextStep(facts: Pick<OpenHandsFormFacts, "cli" | "service" | "stateDir" | "dockerCli" | "stateDirPath">): OpenHandsNextStep {
  const state = describeOpenHandsTriState(facts);
  if (state === "not-installed") {
    return {
      state,
      title: "未安装 OpenHands",
      detail:
        `本机没有 agent-canvas / openhands 启动入口，也没有 ${facts.stateDirPath}。安装 Agent Canvas（Node ${OPENHANDS_MIN_NODE_MAJOR} 或更高，另需 uv），或直接运行官方 Docker 镜像。`,
      commands: [OPENHANDS_CANVAS_INSTALL_COMMAND, OPENHANDS_CANVAS_START_COMMAND, OPENHANDS_DOCKER_COMMAND]
    };
  }
  if (state === "service-stopped") {
    return {
      state,
      title: "已安装，服务未启动",
      detail: `本机有 OpenHands 入口或状态目录，但 ${OPENHANDS_DEFAULT_BASE_URL}/alive 没有响应。启动 Agent Canvas 或单独的 Agent Server 后重新扫描。`,
      commands: [OPENHANDS_CANVAS_START_COMMAND, OPENHANDS_AGENT_SERVER_COMMAND]
    };
  }
  return {
    state,
    title: "服务在线，可投递",
    detail: "Agent Server 已响应健康检查。选择一个会话绑定，或让 Rabi 用新会话 ID 首次投递并回填。",
    commands: []
  };
}

/** Node version check used by the card; the canvas package refuses older runtimes. */
export function nodeSatisfiesOpenHands(version: string | undefined): boolean {
  const major = Number((version ?? "").trim().replace(/^v/i, "").split(".")[0]);
  return Number.isFinite(major) && major >= OPENHANDS_MIN_NODE_MAJOR;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function workspacePathOf(value: unknown): string | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return asString(record.working_dir) ?? asString(record.workingDir);
}

/** Conversation `title` is user-visible; the id is the identity. */
function conversationName(record: Record<string, unknown>, id: string): string {
  return asString(record.title) ?? `OpenHands ${id.slice(0, 8)}`;
}

export function parseOpenHandsConversation(value: unknown): OpenHandsConversation | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const id = asString(record.id);
  if (!id) return undefined;
  const runtime = asRecord(record.runtime_info);
  return {
    id,
    name: conversationName(record, id),
    ...(workspacePathOf(record.workspace) ? { workspacePath: workspacePathOf(record.workspace)! } : {}),
    ...(asString(record.updated_at) ? { updatedAt: asString(record.updated_at)! } : {}),
    ...(asString(record.created_at) ? { createdAt: asString(record.created_at)! } : {}),
    ...(asString(record.execution_status) ? { executionStatus: asString(record.execution_status)! } : {}),
    // Only a runtime the server itself reports as available counts as deliverable.
    live: runtime?.available === true
  };
}

/**
 * Reads `GET /api/conversations/search`.
 *
 * `broken_items` are conversations the server itself could not read; they are
 * reported separately instead of being presented as usable sessions.
 */
export function parseOpenHandsConversationPage(value: unknown): OpenHandsConversationPage {
  const record = asRecord(value);
  const rawItems = Array.isArray(record?.items) ? record!.items as unknown[] : [];
  const conversations: OpenHandsConversation[] = [];
  for (const item of rawItems) {
    const parsed = parseOpenHandsConversation(item);
    if (parsed) conversations.push(parsed);
  }
  const brokenIds = (Array.isArray(record?.broken_items) ? record!.broken_items as unknown[] : [])
    .map(item => asString(asRecord(item)?.id))
    .filter((id): id is string => Boolean(id));
  const nextPageId = asString(record?.next_page_id);
  return { conversations, ...(nextPageId ? { nextPageId } : {}), brokenIds };
}

export type OpenHandsMessageBody = {
  role: "user";
  content: Array<{ type: "text"; text: string }>;
  run: boolean;
};

/** `SendMessageRequest` for `POST /api/conversations/{id}/events`. */
export function buildOpenHandsMessageBody(message: string, options: { run?: boolean } = {}): OpenHandsMessageBody {
  return { role: "user", content: [{ type: "text", text: message }], run: options.run !== false };
}

export type OpenHandsStartBody = {
  conversation_id: string;
  workspace: { working_dir: string };
  title?: string;
  initial_message: OpenHandsMessageBody;
};

/**
 * `StartConversationRequest` for `POST /api/conversations`.
 *
 * `conversation_id` is client-supplied on purpose: the server reuses an existing
 * conversation with that id and returns it with `200` without re-sending the first
 * message, so a retried create cannot open a second conversation.
 */
export function buildOpenHandsStartBody(input: Readonly<{
  conversationId: string;
  workspace: string;
  message: string;
  title?: string;
}>): OpenHandsStartBody {
  const workspace = input.workspace.trim();
  if (!workspace) throw new Error("未设置 OpenHands 工作目录：新会话必须指定 workspace（对应请求里的 workspace.working_dir）。");
  const conversationId = input.conversationId.trim();
  if (!conversationId) throw new Error("缺少会话 ID：首投必须传入 Rabi 生成的 UUID 作为 conversation_id。");
  const title = input.title?.trim();
  return {
    conversation_id: conversationId,
    workspace: { working_dir: workspace },
    ...(title ? { title } : {}),
    initial_message: buildOpenHandsMessageBody(input.message)
  };
}

/** `{status:"ok"}` from `/alive` or `/health`. */
export function parseOpenHandsAlive(status: number, payload: unknown): { healthy: boolean; detail: string } {
  if (status === 401 || status === 403) return { healthy: false, detail: "Agent Server 在线，但请求未通过鉴权（需要会话 API Key）。" };
  if (status < 200 || status >= 300) return { healthy: false, detail: `健康检查返回 HTTP ${status}。` };
  const record = asRecord(payload);
  const reported = asString(record?.status);
  if (reported && reported.toLowerCase() !== "ok") return { healthy: false, detail: `健康检查报告状态 ${reported}。` };
  return { healthy: true, detail: "Agent Server 已响应健康检查。" };
}

/** Parses the JSON body of a failed response without inventing a message. */
export function describeOpenHandsErrorBody(payload: unknown): string {
  const record = asRecord(payload);
  if (!record) return "";
  return asString(record.detail) ?? asString(record.message) ?? asString(record.error) ?? "";
}

/**
 * Turns a native result into an actionable classification.
 *
 * `uncertain` means the request may have been received: the caller must not
 * blindly resend. `409` on the events route is a live gateway run, not a lost
 * message; `429` there means the message was SAVED and only the run was refused.
 */
export function classifyOpenHandsFailure(input: Readonly<{
  status?: number;
  detail?: string;
  timedOut?: boolean;
  unreachable?: boolean;
  unauthorized?: boolean;
}> | undefined): OpenHandsFailure | undefined {
  if (!input) return undefined;
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "OpenHands Agent Server 在超时时间内没有返回结果。",
      repair: "结果未知：先在 OpenHands 界面确认该会话是否收到消息，再决定是否重投；本包不会自动重发。"
    };
  }
  if (input.unreachable) {
    return {
      class: "service",
      message: "无法连接 OpenHands Agent Server。",
      repair: `确认服务已启动并且地址正确（默认 ${OPENHANDS_DEFAULT_BASE_URL}），可运行 ${OPENHANDS_CANVAS_START_COMMAND} 或 ${OPENHANDS_AGENT_SERVER_COMMAND}。`
    };
  }
  if (input.unauthorized || input.status === 401 || input.status === 403) {
    return {
      class: "auth",
      message: "OpenHands Agent Server 拒绝了本次请求的凭据。",
      repair: `填写正确的会话 API Key（请求头 ${OPENHANDS_SESSION_KEY_HEADER}，服务端读取 ${OPENHANDS_SESSION_KEY_ENV.join(" 或 ")}），或在本机 Agent Canvas 里重新取一次。`
    };
  }
  const status = input.status ?? 0;
  const detail = (input.detail ?? "").trim();
  if (status === 404) {
    return {
      class: "session",
      message: "OpenHands 上找不到该会话 ID。",
      repair: "重新扫描会话并重新选择；若该会话已被删除，改用一个存在的会话或让 Rabi 新建。"
    };
  }
  if (status === 409) {
    return {
      class: "turn",
      message: "该 OpenHands 会话正在执行一轮任务（gateway run 进行中），消息未被保存。",
      repair: "等这一轮结束后重投；或先在该会话上 interrupt/pause，再重新投递。"
    };
  }
  if (status === 429) {
    return {
      class: "turn",
      message: "服务的并发运行额度已满：消息已保存，但本次没有自动开始执行。",
      repair: "不要重发消息；等额度释放后对该会话调用 POST /api/conversations/{id}/run，或稍后重试。"
    };
  }
  if (status === 412 || status === 422) {
    return {
      class: "protocol",
      message: `OpenHands 认为本次请求不合法（HTTP ${status}）。${detail}`,
      repair: "核对工作目录、会话 ID 与请求体字段；本条属于参数或协议问题，不需要重试同一请求。"
    };
  }
  if (status >= 500) {
    return {
      class: "service",
      message: `OpenHands Agent Server 返回 HTTP ${status}。${detail}`,
      repair: "查看该服务日志；结果可能未知，先确认会话状态再重投。"
    };
  }
  return undefined;
}

/** Heuristic used while classifying an unreachable socket. */
export function looksLikeConnectionRefused(error: unknown): boolean {
  const text = `${(error as { code?: unknown })?.code ?? ""} ${(error as Error)?.message ?? ""}`.toLowerCase();
  return text.includes("econnrefused") || text.includes("fetch failed") || text.includes("connection refused") || text.includes("econnreset") || text.includes("enotfound");
}

export type OpenHandsDeliveryPlan = {
  mode: "resume" | "create";
  conversationId: string;
  workspace?: string;
  baseUrl: string;
};

/**
 * Decides which single native call a delivery makes.
 *
 * An unbound request derives its UUID from its delivery ID. A replay can
 * recover the same conversation after a restart, independent of other requests.
 */
export function planOpenHandsDelivery(input: Readonly<{
  boundConversationId?: string;
  deliveryId?: string;
  workspace?: string;
  baseUrl: string;
  generateId?: () => string;
}>): OpenHandsDeliveryPlan {
  const bound = input.boundConversationId?.trim();
  if (bound) return { mode: "resume", conversationId: bound, baseUrl: input.baseUrl };
  const deliveryId = input.deliveryId?.trim();
  let created: string;
  if (deliveryId) {
    const namespace = Buffer.from("22e482bae21b4921b59ddd33ff787652", "hex");
    const digest = createHash("sha1").update(namespace).update(deliveryId).digest().subarray(0, 16);
    digest[6] = (digest[6]! & 0x0f) | 0x50;
    digest[8] = (digest[8]! & 0x3f) | 0x80;
    const hex = digest.toString("hex");
    created = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  } else {
    created = (input.generateId ?? randomUUID)();
  }
  return {
    mode: "create",
    conversationId: created,
    ...(input.workspace?.trim() ? { workspace: input.workspace.trim() } : {}),
    baseUrl: input.baseUrl
  };
}
