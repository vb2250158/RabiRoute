import type { CodexHookContextRequest, CodexHookContextResult } from "@rabiroute/host-api/manager/codexHookContext";
import { normalizePathForComparison } from "@rabiroute/host-api/shared/pathPolicy";
import { desktopPetWorkKey, desktopPetWorkSessionKey } from "@rabiroute/host-api/shared/desktopPetWorkIdentity";

type HookResult = Pick<CodexHookContextResult, "action" | "binding" | "followup" | "completionDeferred" | "toolDecision" | "additionalContext">;
type HookSource = Pick<CodexHookContextRequest, "agentType" | "sessionId" | "sourceInstance">;

export function desktopPetWorkDetached(request: HookSource, roleId: string) {
  return { roleId, sessionKey: desktopPetWorkSessionKey(request), phase: "detached" };
}

function toolActivity(name: string): string {
  const shortName = name.toLowerCase().split("__").at(-1) ?? "";
  if (/^(ask_user_question|request_user_input|request_human_input)$/.test(shortName)) return "waiting";
  if (/^(exec_command|write_stdin|bash|powershell|shell|terminal)$/.test(shortName)) return "command";
  if (/^(apply_patch|edit|write|write_file|replace)$/.test(shortName)) return "editing";
  if (/^(read|read_file|search|grep|glob|search_query|web_search)$/.test(shortName)) return "reading";
  return "tool";
}

/** Only the current checklist label is intended for display. Commands, replies and tool output stay private. */
function checklistStep(name: string, input: unknown): string | undefined {
  const tool = name.toLowerCase().split(/__|\./).at(-1);
  if (!input || typeof input !== "object") return;
  const args = input as Record<string, unknown>;
  if (name.endsWith("codex_app__update_running_summary") && Array.isArray(args.labels)) {
    const [active, , subject] = args.labels;
    if (typeof active !== "string") return;
    return shortLabel(typeof subject === "string" ? active + " " + subject : active);
  }
  const rows = tool === "update_plan" ? args.plan : ["todo_write", "todowrite", "todo/write"].includes(tool ?? "") ? args.todos : undefined;
  if (!Array.isArray(rows)) return;
  const labelKey = tool === "update_plan" ? "step" : "content";
  let current = "";
  let pending = "";
  for (const row of rows) {
    if (typeof row?.[labelKey] !== "string") continue;
    const text = row[labelKey].replace(/\s+/gu, " ").trim();
    if (row.status === "in_progress" && text) current = text;
    if (row.status === "pending" && !pending) pending = text;
  }
  const label = shortLabel(current || pending);
  return label && !current ? "接下来 · " + label : label;
}

function shortLabel(value: string): string {
  const points = Array.from(value.replace(/\s+/gu, " ").trim());
  return points.length > 40 ? points.slice(0, 40).join("") + "…" : points.join("");
}

export function desktopPetWorkEvent(request: CodexHookContextRequest, result: HookResult, includeUnbound = false) {
  const { binding } = result;
  const bound = binding && (!binding.cwd || !request.cwd
    || normalizePathForComparison(binding.cwd) === normalizePathForComparison(request.cwd));
  if (!bound && !includeUnbound) return;
  if (!request.sessionId.trim() || !request.turnId?.trim() || result.action !== "none") return;
  const sessionKey = desktopPetWorkSessionKey(request);
  const provider = request.agentType || "codex";
  const canOpen = !request.sourceInstance && (provider === "codex" || provider === "dsh");
  const cue = { roleId: bound ? binding.roleId : undefined, sessionKey, turnKey: desktopPetWorkKey(sessionKey, request.turnId),
    ...(canOpen ? { openKey: desktopPetWorkKey(provider, request.sessionId) } : {}) };
  switch (request.eventName) {
    case "UserPromptSubmit":
      return { ...cue, phase: "thinking" };
    case "PreToolUse": {
      if (result.toolDecision?.permissionDecision === "deny") return;
      const activity = toolActivity(request.toolName ?? "");
      return { ...cue, phase: activity === "waiting" ? "waiting" : "working", activity,
        toolKey: request.toolUseId ? desktopPetWorkKey(sessionKey, request.toolUseId) : "" };
    }
    case "PostToolUse": {
      const step = checklistStep(request.toolName ?? "", request.toolInput);
      return { ...cue, phase: "reviewing",
        ...(step !== undefined ? { taskStep: step } : {}),
        toolKey: request.toolUseId ? desktopPetWorkKey(sessionKey, request.toolUseId) : "" };
    }
    case "Stop":
      if (result.followup || result.completionDeferred || result.additionalContext?.trim()) {
        return { ...cue, phase: "thinking", clearTools: true };
      }
      return { ...cue, phase: request.lastAssistantMessage?.trim() ? "completed" : "cleared" };
  }
}
