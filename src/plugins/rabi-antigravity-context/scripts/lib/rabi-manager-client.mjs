import { discoverWindowsHostIdentity } from "./windows-host-discovery.mjs";
import { createHookClient, completionDeliveryMessages } from "./agent-hook-runtime.mjs";
import fs from "node:fs";
export const AGENT_TYPE = String(process.env.RABI_AGENT_TYPE || "antigravity").trim() || "antigravity";

/**
 * Antigravity event names mapped onto the Manager's hook vocabulary. The
 * Manager speaks Codex's five events; Antigravity has no `SessionStart` and no
 * `UserPromptSubmit`, so `PreInvocation` carries the per-turn prompt and
 * `PostToolUse` carries the tool-loop observation.
 */
const EVENT_MAP = {
  PreInvocation: "UserPromptSubmit",
  PostInvocation: "Stop",
  PreToolUse: "PreToolUse",
  PostToolUse: "PostToolUse",
  Stop: "Stop"
};

const { resolveManagerUrl, requestManager, submitHook } = createHookClient(AGENT_TYPE, discoverWindowsHostIdentity);
export { resolveManagerUrl, requestManager };

/** Read the newest user turn from the transcript the payload already points at. */
export function readPromptFromTranscript(transcriptPath) {
  const file = String(transcriptPath || "").trim();
  if (!file) return "";
  let raw;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return "";
      const size = stat.size;
      // One byte of look-behind keeps a complete first record at the boundary.
      const bytes = Buffer.allocUnsafe(Math.min(size, 256 * 1024 + 1));
      const count = fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length);
      raw = bytes.toString("utf8", 0, count);
      if (size > 256 * 1024) {
        const newline = raw.indexOf("\n");
        if (newline === -1) return "";
        raw = raw.slice(newline + 1);
      }
    } finally { fs.closeSync(fd); }
  } catch {
    return "";
  }
  const lines = raw.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    // Our own injectSteps are recorded as USER_INPUT with source SYSTEM_SDK.
    // They are context, never a new user request or a binding instruction.
    if (record?.source === "SYSTEM_SDK") continue;
    const type = String(record?.type || "");
    if (type !== "USER_INPUT" && type !== "SYSTEM_MESSAGE") continue;
    const content = String(record?.content || "").trim();
    if (content) return content;
  }
  return "";
}

/**
 * Translate an Antigravity hook payload into the Manager's request shape.
 *
 * Antigravity identifies a conversation by `conversationId` and supplies the
 * transcript path directly, so the Manager can bind and recover receipts
 * without any extra discovery.
 */
export function toManagerRequest(input) {
  const eventName = String(input?.hook_event_name || input?.eventName || "").trim();
  const managerEvent = EVENT_MAP[eventName] || eventName;
  const conversationId = String(input?.conversationId || input?.conversation_id || "").trim();
  const transcriptPath = String(input?.transcriptPath || input?.transcript_path || "").trim();
  const prompt = String(input?.prompt || "").trim() || (managerEvent === "UserPromptSubmit" ? readPromptFromTranscript(transcriptPath) : "");
  const workspaces = input?.workspacePaths ?? input?.workspace_paths;
  const workspacePaths = Array.isArray(workspaces) ? workspaces.filter(Boolean) : [];
  return {
    agentType: AGENT_TYPE,
    sessionId: conversationId,
    eventName: managerEvent,
    hook_event_name: managerEvent,
    turnId: input?.turnId || input?.turn_id,
    prompt,
    cwd: workspacePaths[0] ? String(workspacePaths[0]) : undefined,
    toolName: input?.toolName || input?.tool_name,
    toolInput: input?.toolInput ?? input?.tool_input,
    toolResponse: input?.toolResponse ?? input?.tool_response,
    toolUseId: input?.toolUseId || input?.tool_use_id,
    stopHookActive: input?.stopHookActive === true || input?.stop_hook_active === true,
    lastAssistantMessage: input?.lastAssistantMessage || input?.last_assistant_message,
    // Carried through for receipts and diagnostics; the Manager ignores extras.
    transcriptPath,
    artifactDirectoryPath: input?.artifactDirectoryPath,
    initialNumSteps: input?.initialNumSteps,
    modelName: input?.modelName
  };
}

/**
 * Render Manager context as Antigravity's injection shape.
 *
 * Antigravity has no `additionalContext` field: context is injected as an extra
 * step with `injectSteps[].userMessage`, which the transcript records with
 * `source: SYSTEM_SDK` — distinct from `USER_EXPLICIT`, so an injected turn is
 * always identifiable after the fact.
 */
function injectStepOutput(step) {
  const userMessage = String(step || "");
  return userMessage ? { injectSteps: [{ userMessage }] } : null;
}

function allowOutput() {
  // PreToolUse needs a JSON object on stdout even when there is no decision.
  return {};
}

function shouldExposeManagerFailure(input) {
  const eventName = String(input?.hook_event_name || input?.eventName || "");
  if (eventName === "PreInvocation") return true;
  return String(input?.prompt || "").toLowerCase().includes("[rabi:");
}

export async function handleAntigravityHookInput(input, options = {}) {
  const eventName = String(input?.hook_event_name || input?.eventName || "").trim();
  if (!Object.hasOwn(EVENT_MAP, eventName)) return null;

  const conversationId = String(input?.conversationId || input?.conversation_id || "").trim();
  if (!conversationId) {
    // Without a conversation id the Manager cannot bind a session, and guessing
    // one risks writing into somebody else's conversation. Fail closed.
    process.stderr.write("[rabi-antigravity-context] hook payload carried no conversationId; skipping.\n");
    return eventName === "PreToolUse" ? allowOutput() : null;
  }

  try {
    const request = toManagerRequest(input);
    const data = await submitHook(request, options);

    if (eventName === "PreToolUse") {
      if (data?.toolDecision?.permissionDecision === "deny") {
        const reason = String(data.toolDecision.reason || "RabiRoute blocked this direct Agent task delivery.");
        return { permissionDecision: "deny", permissionDecisionReason: reason };
      }
      return allowOutput();
    }

    if (EVENT_MAP[eventName] === "Stop") {
      const messages = completionDeliveryMessages(data?.completionDeliveries);
      if (!request.stopHookActive && data?.followup?.decision === "block" && data.followup.reason) {
        messages.push(String(data.followup.reason));
      }
      const completion = data?.planTaskCompletion;
      if (completion?.status === "failed") {
        // Preserve Manager reason codes without injecting raw transport errors.
        const code = [completion.error, completion.reason].find(value =>
          typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/i.test(value));
        messages.push(`Rabi 计划完成提醒未送达${code ? `（${code}）` : ""}，请核对原轮次回执。`);
      }
      if (data?.projectFileChangeReminder?.status === "delivered") {
        messages.push("本轮已修改项目文件。请检查绑定计划的 status、currentStep、steps、证据和附件是否需要按实际进展更新；RabiRoute 没有自动修改计划。");
      }
      const context = String(data?.additionalContext || "").trim();
      const combined = [...messages, context].filter(Boolean).join("\n\n");
      return combined ? injectStepOutput(combined) : null;
    }

    return injectStepOutput(data?.additionalContext);
  } catch (error) {
    if (eventName === "PreToolUse") {
      // Never fail closed on a Manager outage for tool calls: that would block
      // every tool in the conversation because RabiRoute was briefly down.
      process.stderr.write("[rabi-antigravity-context] Manager unavailable during PreToolUse.\n");
      return allowOutput();
    }
    if (EVENT_MAP[eventName] === "Stop" && (error?.uncertain || options.signal?.aborted || error?.name === "TimeoutError")) {
      return injectStepOutput("Rabi 本轮检查结果待确认，请按原轮次核对记录，勿重复发送。");
    }
    if (!shouldExposeManagerFailure(input)) return null;
    return injectStepOutput(
      "[Rabi Antigravity]\nRabi PC Manager 当前不可用。\n本轮没有注入角色、计划、记忆或角色技能；不得使用插件本地缓存补造上下文。"
    );
  }
}
