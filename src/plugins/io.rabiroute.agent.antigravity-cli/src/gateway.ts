import { runTurn } from "./acp.js";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

export function createAgentOperations() {
  let busy = false;
  return { operations: {
    async deliver({ envelope, options, binding }: { envelope: RabiDeliveryEnvelope; options?: AgentDeliveryOptions; binding?: unknown }) {
      if (binding) throw new Error("Antigravity CLI 自动投递目前支持本机路由。");
      if (options?.imagePaths?.length) throw new Error("Antigravity CLI 当前支持文本投递。");
      const sessionId = options?.threadId || process.env.ANTIGRAVITY_ACP_SESSION_ID;
      const cwd = options?.workspace || process.env.ANTIGRAVITY_ACP_CWD;
      if (!sessionId || !cwd) throw new Error("请先绑定 Antigravity CLI 会话和工作目录。");
      if (busy) throw new Error("此路由的 Antigravity CLI 正在处理上一条消息。");
      busy = true;
      try {
        await runTurn({ cwd, sessionId, prompt: renderRabiDelivery(envelope), useApiKey: true });
      } finally {
        busy = false;
      }
    }
  } };
}
