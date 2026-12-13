import { createHash } from "node:crypto";

export type ConfiguredSessionRecoveryInput = {
  sessionId: string;
  workspace: string;
  title?: string;
  baseUrl?: string;
  agentPreset?: string;
  developerInstructions?: string;
};

export type ConfiguredSessionRecoveryResult = {
  status: "ready" | "archived" | "missing" | "workspace_mismatch";
  sessionId: string;
  workspace?: string;
  baseUrl?: string;
};

type RecoveryOperation = "binding.lookup" | "binding.recover";
type RecoveryRequest = ConfiguredSessionRecoveryInput & { reservationId?: string };

function reservationId(scope: string, binding: ConfiguredSessionRecoveryInput): string {
  // Stable through timeout, concurrent messages, config CAS conflicts and Manager restarts.
  const value = createHash("sha256").update(JSON.stringify([
    "configured-agent-session", scope, binding.sessionId, binding.workspace, binding.baseUrl ?? ""
  ])).digest("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-5${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

export async function recoverConfiguredAgentSession(
  scope: string,
  binding: ConfiguredSessionRecoveryInput,
  invoke: (operation: RecoveryOperation, input: RecoveryRequest) => Promise<ConfiguredSessionRecoveryResult>,
  assertCurrent: () => void
): Promise<ConfiguredSessionRecoveryResult> {
  assertCurrent();
  const original = await invoke("binding.lookup", binding);
  assertCurrent();
  if (!original || original.sessionId !== binding.sessionId) throw new Error("Agent session recovery returned the wrong original session.");
  if (original.status === "ready") return original;
  if (original.status !== "archived" && original.status !== "missing") {
    throw new Error("The configured Agent session belongs to a different workspace.");
  }
  const replacement = await invoke("binding.recover", { ...binding, reservationId: reservationId(scope, binding) });
  assertCurrent();
  if (replacement?.status !== "ready" || typeof replacement.sessionId !== "string" || !replacement.sessionId.trim()) {
    throw new Error("The configured Agent owner did not confirm an initialized session.");
  }
  return replacement;
}
