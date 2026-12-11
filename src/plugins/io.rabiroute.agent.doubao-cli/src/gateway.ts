import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import { renderRabiDelivery, type RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { sendDoubaoTurn } from "./acp.js";

export function createAgentOperations() {
  let busy = false;
  return { operations: {
    async deliver({ envelope, options, binding }: { envelope: RabiDeliveryEnvelope; options?: AgentDeliveryOptions; binding?: unknown }) {
      if (binding) throw new Error("豆包 CLI 目前支持在运行 RabiRoute 的电脑上投递。");
      if (options?.imagePaths?.length) throw new Error("豆包 CLI 当前支持文本投递。");
      const sessionId = (options?.threadId || process.env.DOUBAO_ACP_SESSION_ID)?.trim();
      const cwd = (options?.workspace || process.env.DOUBAO_ACP_CWD)?.trim();
      if (!sessionId || !cwd) throw new Error("请先绑定豆包工作任务并选择本机工作目录。");
      if (busy) throw new Error("此路由的豆包 CLI 正在处理上一条消息。");
      busy = true;
      try {
        await sendDoubaoTurn({ cwd, sessionId, prompt: renderRabiDelivery(envelope) });
      } finally {
        busy = false;
      }
    }
  } };
}
