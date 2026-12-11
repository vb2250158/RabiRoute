import { notifyAntigravity } from '../../antigravityRuntime.js';
import { notifyInstanceAgent } from '@rabiroute/host-api/agentAdapters/lanAgentAdapter';
import { renderRabiDelivery } from '@rabiroute/host-api/shared/rabiMessage';
import type { AgentDeliveryOptions } from '@rabiroute/host-api/agentAdapters/contracts';
import type { AgentInstanceBinding } from '@rabiroute/host-api/shared/agentInstance';
import type { RabiDeliveryEnvelope } from '@rabiroute/host-api/shared/rabiMessage';
export function createAgentOperations() { return { operations: { async deliver({ envelope, options, binding }: {
            envelope: RabiDeliveryEnvelope;
            options?: AgentDeliveryOptions;
            binding?: AgentInstanceBinding;
        }) { if (binding) {
            await notifyInstanceAgent("antigravity", binding, envelope, options);
            return;
        }
        const result = await notifyAntigravity(renderRabiDelivery(envelope));
        if (result.record.status === "submitted") {
            throw Object.assign(new Error("Antigravity 已提交请求，暂未在原会话确认收到。请先打开原会话核对，再决定是否重发。"), {
                code: "AGENT_DELIVERY_UNCONFIRMED",
                sessionId: result.thread.id
            });
        }
    } } }; }
