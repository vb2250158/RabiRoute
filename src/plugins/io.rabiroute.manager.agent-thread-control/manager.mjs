import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({
    async activate(context) {
        const shared = context.services.require("host.manager.agent-thread-control@2");
        const core = context.services.require("host.manager.core@2");
        await shared.prepareModules(hostModules);
        const runtime = createImplementation(shared).createOwnedRuntime(shared);
        context.services.provide("manager.agent-thread-control@1", Object.freeze({ instanceId: context.identity.instanceId }));
        for (const contribution of [
            {
                "kind": "page",
                "id": "thread-agent-sessions-page",
                "value": {
                    "surface": "web.pages",
                    "label": {
                        "fallback": "Agent会话"
                    },
                    "routeId": "global.agent-sessions",
                    "rendererId": "builtin.web-page.agent-directory.v1",
                    "slot": "route",
                    "hosts": [
                        "web"
                    ],
                    "order": 34,
                    "requiredCapabilities": [
                        "web.agent-sessions"
                    ]
                }
            },
            {
                "kind": "navigation",
                "id": "thread-agent-sessions",
                "value": {
                    "surface": "web.navigation",
                    "label": {
                        "fallback": "Agent服务"
                    },
                    "routeId": "global.agent-sessions",
                    "slot": "route-primary",
                    "hosts": [
                        "web"
                    ],
                    "order": 34,
                    "icon": "mdi-forum-outline",
                    "requiredCapabilities": [
                        "web.agent-sessions"
                    ]
                }
            }
        ])
            context.contributions.register(contribution);
        context.effects.add(async () => {
            const pendingEffects = [];
            const disposers = [];
            const disposeStartedEffects = async () => {
                let firstError;
                for (const dispose of [...disposers].reverse()) {
                    try { await dispose(); } catch (error) { firstError ??= error; }
                }
                if (firstError) throw firstError;
            };
            const ctx = Object.freeze({
                effect(starter, label) {
                    const pending = Promise.resolve().then(starter).then(dispose => {
                        if (typeof dispose !== "function") throw new Error(`Plugin effect did not return a disposer: ${label ?? "effect"}.`);
                        disposers.push(dispose);
                        return dispose;
                    });
                    pendingEffects.push(pending);
                    return pending;
                }
            });
            try {
        const directory = runtime.createAgentThreadDirectory(() => core.createManagerEventOperationDefinition().handler({}).stream);
        const owner = runtime.createAgentThreadControlOwner({
            agentRequests: runtime.agentRequests,
            messageProcessingBoard: runtime.messageProcessingBoard,
            applyManagedAgentThreadDefaults: runtime.applyManagedAgentThreadDefaults,
            agentThreadRequestOptions: runtime.agentThreadRequestOptions,
            readEndpointDeliveryOptions: runtime.readEndpointDeliveryOptions,
            getTrustedRemoteSource: runtime.getTrustedLanAgentSource,
            getTrustedDeviceSource: runtime.getTrustedDeviceSource,
            handleAgentThreadRequest: async (body, options, device) => directory?.cachedRequest(body, options)
                ?? runtime.handleAgentThreadRequest(body, options, device),
            agentThreadRequestFailureData: runtime.agentThreadRequestFailureData,
            setMessageProcessingPlanBaseline: runtime.setMessageProcessingPlanBaseline,
            publishManagerEvent: runtime.publishManagerEvent,
            operationalLog: runtime.managerOperationalLog,
            operationalError: error => runtime.managerOperationalError(error, runtime.rootDir)
        });
        ctx.effect(async () => {
            const registration = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId,
                [...runtime.createAgentThreadControlOperations(owner), ...(directory?.operations ?? []),
                    ...(directory?.workspaceOperations?.(owner) ?? [])], context.lifecycle.signal);
            const stopDirectory = directory?.start();
            return async () => {
                try { await registration.dispose(); } finally { await stopDirectory?.(); }
            };
        }, "activate Manager Agent thread control plugin");

                await Promise.all(pendingEffects);
                return disposeStartedEffects;
            } catch (error) {
                await Promise.allSettled(pendingEffects);
                await disposeStartedEffects().catch(() => {});
                throw error;
            }
        }, "activate io.rabiroute.manager.agent-thread-control");
    }
}).activate;
