import { createRoleAutomationScheduler, roleAutomationMessage } from "./src/manager/roleAutomationScheduler.js";

export function createOwnedRuntime(ports) {
    return Object.freeze({
        readOnly: ports.managerReadOnly,
        createScheduler(source, workbench) {
            const unavailable = () => ({ statusCode: 503, data: {} });
            function requestFor(task, runId, scheduledAt, action) {
                const target = task.rule.action.target;
                if (task.rule.action.type !== "deliver_agent" || target?.kind !== "ds_bot") throw new Error("Role automation requires an explicit DSBot destination.");
                return {
                    action, agentAdapter: "dsh",
                    dsBot: { botScopeId: target.botScopeId, botId: target.botId, scheduledAt: scheduledAt.toISOString() },
                    deliveryId: runId, prompt: roleAutomationMessage(task, scheduledAt),
                    ...(target.instanceBinding ? { instanceBinding: target.instanceBinding } : { agentTargetId: target.agentTargetId }),
                    ...(target.dshBaseUrl ? { dshBaseUrl: target.dshBaseUrl } : {})
                };
            }
            return createRoleAutomationScheduler({
                source,
                diagnostic: (event, detail) => ports.managerOperationalLog.record("warn", event, detail),
                subscribeDeliveryReady: ports.subscribeDeliveryInstanceReady,
                recordScheduled(task, runId, scheduledAt) {
                    ports.recordScheduledEvent?.(task.sourceRoleId, runId, scheduledAt.getTime(), `定时任务触发：${task.rule.name || task.rawRuleId}`,
                        { id: task.rawRuleId, name: task.rule.name });
                },
                async reconcile(task, runId, assertCurrent, scheduledAt) {
                    if (task.rule.action.type === "run_workflow") return workbench?.reconcile(task.rule.action, runId, assertCurrent) ?? unavailable();
                    const request = requestFor(task, runId, scheduledAt, "ds_bot_reconcile");
                    assertCurrent();
                    return ports.handleAgentThreadRequest(request, ports.agentThreadRequestOptions(request, { requestAuthority: assertCurrent }));
                },
                async deliver(task, runId, assertCurrent, scheduledAt) {
                    if (task.rule.action.type === "run_workflow") return workbench?.start(task.rule.action, runId, assertCurrent) ?? unavailable();
                    const request = requestFor(task, runId, scheduledAt, "ds_bot_deliver");
                    assertCurrent();
                    return ports.handleAgentThreadRequest(request, ports.agentThreadRequestOptions(request, { requestAuthority: assertCurrent }));
                }
            });
        }
    });
}
