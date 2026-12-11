import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { renderRabiDelivery, type RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { agentType, findMcode, label, runMcodeTurn } from "./mcode.js";

export function createAgentOperations() {
  return {
    operations: {
      async deliver({ envelope, options, binding }: {
        envelope: RabiDeliveryEnvelope; options?: AgentDeliveryOptions; binding?: AgentInstanceBinding;
      }, invocation?: AgentAdapterInvocation) {
        invocation?.assertCurrent?.();
        if (binding) {
          await notifyInstanceAgent(agentType, binding, envelope, options);
          return;
        }
        const launch = findMcode();
        if (!launch) throw new Error("未找到 MiniMax Code CLI。请安装官方 mcode 后重试。");
        const sessionId = options?.threadId?.trim() || process.env.RABI_MINIMAX_CODE_SESSION_ID?.trim() || "";
        const workspace = options?.workspace?.trim() || process.env.RABI_MINIMAX_CODE_CWD?.trim() || "";
        const result = await runMcodeTurn(launch, {
          sessionId, workspace, prompt: renderRabiDelivery(envelope), signal: invocation?.signal
        });
        reportAgentState(agentType, {
          agentAdapterType: agentType, monitorSessionId: result.sessionId,
          monitorSessionName: process.env.RABI_MINIMAX_CODE_SESSION_NAME?.trim() || label,
          monitorProjectPath: workspace, lastNotificationAt: new Date().toISOString()
        });
      }
    }
  };
}
