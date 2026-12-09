/**
 * OpenClaw failures are classified by the original runtime text. A class never
 * claims delivery succeeded: `delivered` is always false here, and the caller
 * must keep the distinction between "nothing was accepted" and "the CLI may have
 * already executed a local turn".
 */
export type OpenClawFailureCode =
  | "OPENCLAW_NOT_INSTALLED"
  | "OPENCLAW_RUNTIME_NOT_UNPACKED"
  | "OPENCLAW_GATEWAY_UNREACHABLE"
  | "OPENCLAW_GATEWAY_UNCONFIGURED"
  | "OPENCLAW_PAIRING_REQUIRED"
  | "OPENCLAW_AUTH_REJECTED"
  | "OPENCLAW_MODEL_AUTH_MISSING"
  | "OPENCLAW_EMBEDDED_FALLBACK_REFUSED"
  | "OPENCLAW_SESSION_REQUIRED"
  | "OPENCLAW_PROTOCOL_ERROR"
  | "OPENCLAW_DELIVERY_TIMEOUT"
  | "OPENCLAW_CLI_FAILED";

export type OpenClawFailureStage = "discovery" | "transport" | "auth" | "session" | "turn";

export type OpenClawFailure = Readonly<{
  code: OpenClawFailureCode;
  stage: OpenClawFailureStage;
  message: string;
  hint: string;
  raw: string;
  delivered: false;
  mayHaveCreatedSession: boolean;
}>;

const MAX_RAW = 1200;

/** Keep the diagnostic useful in state files without copying whole transcripts. */
export function summarizeRaw(value: string | undefined | null, maxLength = MAX_RAW): string {
  const text = (value ?? "").replace(/\r\n/g, "\n").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}…`;
}

type Pattern = Readonly<{ code: OpenClawFailureCode; test: RegExp; mayHaveCreatedSession?: boolean }>;

// Order matters: pairing and embedded-fallback evidence outranks the generic
// transport pattern, because both also print a "gateway closed" line.
const PATTERNS: readonly Pattern[] = [
  { code: "OPENCLAW_PAIRING_REQUIRED", test: /pairing required|device is asking for more scopes|scope upgrade pending approval/i },
  { code: "OPENCLAW_EMBEDDED_FALLBACK_REFUSED", test: /falling back to embedded|Gateway agent failed; falling back/i, mayHaveCreatedSession: true },
  { code: "OPENCLAW_MODEL_AUTH_MISSING", test: /No API key found for provider|auth-profiles\.json|Configure auth for this agent/i, mayHaveCreatedSession: true },
  { code: "OPENCLAW_AUTH_REJECTED", test: /invalid token|unauthorized|\b401\b|\b403\b|password required|auth mode=/i },
  { code: "OPENCLAW_GATEWAY_UNREACHABLE", test: /gateway closed \(1006|no close reason|ECONNREFUSED|ECONNRESET|socket hang up|WebSocket connection.*failed/i, mayHaveCreatedSession: true },
  { code: "OPENCLAW_GATEWAY_UNCONFIGURED", test: /gateway\.mode|not configured|allow-unconfigured|Config path not found/i },
  { code: "OPENCLAW_SESSION_REQUIRED", test: /Pass --to <E\.164>, --session-id, or --agent/i },
  { code: "OPENCLAW_DELIVERY_TIMEOUT", test: /timed out after \d+ms|ETIMEDOUT/i, mayHaveCreatedSession: true },
  { code: "OPENCLAW_RUNTIME_NOT_UNPACKED", test: /missing dist\/entry|openclaw\.mjs not found|openclaw_0\.tar/i },
  { code: "OPENCLAW_NOT_INSTALLED", test: /ENOENT|not found|no such file/i }
];

const MESSAGES: Readonly<Record<OpenClawFailureCode, { stage: OpenClawFailureStage; message: string; hint: string }>> = {
  OPENCLAW_NOT_INSTALLED: {
    stage: "discovery",
    message: "未找到 QClaw / OpenClaw 运行时。",
    hint: "先在 Windows 上安装 QClaw 桌面版；安装后回到本卡片点「刷新 OpenClaw」。"
  },
  OPENCLAW_RUNTIME_NOT_UNPACKED: {
    stage: "discovery",
    message: "已找到 QClaw，但内置 OpenClaw 运行时尚未解包。",
    hint: "启动一次 QClaw 桌面版让它完成解包，或用 QClaw 自带的解包脚本处理后刷新。"
  },
  OPENCLAW_GATEWAY_UNREACHABLE: {
    stage: "transport",
    message: "OpenClaw 网关没有在监听。",
    hint: "在 QClaw 中启动 OpenClaw 网关，或运行 `openclaw gateway`；确认地址与端口后点「刷新 OpenClaw」。"
  },
  OPENCLAW_GATEWAY_UNCONFIGURED: {
    stage: "transport",
    message: "OpenClaw 还没有完成网关配置。",
    hint: "先运行 `openclaw setup` 或 QClaw 的首次配置，让 `~/.openclaw/openclaw.json` 出现 gateway 段。"
  },
  OPENCLAW_PAIRING_REQUIRED: {
    stage: "auth",
    message: "OpenClaw 网关要求设备配对，当前设备只拿到只读权限。",
    hint: "在 QClaw 的配对提示中批准该设备，或运行 `openclaw devices approve <requestId>`；随后刷新。"
  },
  OPENCLAW_AUTH_REJECTED: {
    stage: "auth",
    message: "OpenClaw 网关拒绝了这次鉴权。",
    hint: "检查网关的 auth 模式与 token/password，更新后重新投递。"
  },
  OPENCLAW_MODEL_AUTH_MISSING: {
    stage: "turn",
    message: "OpenClaw 收到了消息，但没有可用的模型凭据。",
    hint: "在 QClaw 或 `openclaw agents add <id>` 中为该 agent 配置模型凭据。"
  },
  OPENCLAW_EMBEDDED_FALLBACK_REFUSED: {
    stage: "transport",
    message: "OpenClaw CLI 回退到本地内嵌运行时，本次投递没有进入网关里的会话。",
    hint: "先让网关可用并通过配对；本适配器不会把本地内嵌执行当成网关投递成功。"
  },
  OPENCLAW_SESSION_REQUIRED: {
    stage: "session",
    message: "没有指定 OpenClaw 会话或 agent。",
    hint: "在本卡片选择会话，或填写 agent id（默认 main）。"
  },
  OPENCLAW_PROTOCOL_ERROR: {
    stage: "turn",
    message: "OpenClaw 返回了无法识别的结果。",
    hint: "打开诊断中的原文摘要，确认 OpenClaw 版本与协议是否匹配。"
  },
  OPENCLAW_DELIVERY_TIMEOUT: {
    stage: "turn",
    message: "OpenClaw 投递超时。",
    hint: "网关可能仍在执行；先查看该会话的最新消息，再决定是否重投，避免重复 turn。"
  },
  OPENCLAW_CLI_FAILED: {
    stage: "turn",
    message: "OpenClaw CLI 执行失败。",
    hint: "查看诊断里的 stderr 摘要；确认网关可用后再重试。"
  }
};

export function openClawFailure(
  code: OpenClawFailureCode,
  raw?: string,
  overrides: Partial<Pick<OpenClawFailure, "mayHaveCreatedSession" | "message" | "hint">> = {}
): OpenClawFailure {
  const template = MESSAGES[code];
  return {
    code,
    stage: template.stage,
    message: overrides.message ?? template.message,
    hint: overrides.hint ?? template.hint,
    raw: summarizeRaw(raw),
    delivered: false,
    mayHaveCreatedSession: overrides.mayHaveCreatedSession ?? false
  };
}

/** Classify a combined stdout/stderr excerpt into one actionable failure. */
export function classifyOpenClawFailure(text: string | undefined | null): OpenClawFailure {
  const raw = text ?? "";
  for (const pattern of PATTERNS) {
    if (!pattern.test.test(raw)) continue;
    return openClawFailure(pattern.code, raw, pattern.mayHaveCreatedSession ? { mayHaveCreatedSession: true } : {});
  }
  return openClawFailure("OPENCLAW_CLI_FAILED", raw);
}

/** Thrown form of a classified failure, so callers can still read every field. */
export class OpenClawFailureError extends Error {
  readonly code: OpenClawFailureCode;
  readonly stage: OpenClawFailureStage;
  readonly hint: string;
  readonly raw: string;
  readonly delivered = false as const;
  readonly mayHaveCreatedSession: boolean;

  constructor(failure: OpenClawFailure) {
    super(`${failure.code}: ${failure.message}`);
    this.name = "OpenClawFailureError";
    this.code = failure.code;
    this.stage = failure.stage;
    this.hint = failure.hint;
    this.raw = failure.raw;
    this.mayHaveCreatedSession = failure.mayHaveCreatedSession;
  }
}

export function openClawFailureError(
  code: OpenClawFailureCode,
  raw?: string,
  overrides: Partial<Pick<OpenClawFailure, "mayHaveCreatedSession" | "message" | "hint">> = {}
): OpenClawFailureError {
  return new OpenClawFailureError(openClawFailure(code, raw, overrides));
}

export function openClawFailureMessage(error: unknown): string {
  if (isOpenClawFailure(error)) {
    return `${error.code}: ${error.message}${error.hint ? ` ${error.hint}` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function isOpenClawFailure(error: unknown): error is OpenClawFailure {
  return Boolean(error && typeof error === "object" && "code" in error && "stage" in error && "delivered" in error
    && (error as { delivered?: unknown }).delivered === false);
}
