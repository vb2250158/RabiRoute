import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({
    async activate(context) {
        const shared = context.services.require("host.manager.message-adapter-control@2");
        await shared.prepareModules(hostModules);
        const runtime = createImplementation(shared).createOwnedRuntime(shared);
        context.services.provide("manager.message-adapter-control@1", Object.freeze({ instanceId: context.identity.instanceId }));
        for (const contribution of [
            {
                "kind": "page",
                "id": "message-adapters-page",
                "value": {
                    "surface": "web.pages",
                    "label": {
                        "fallback": "消息"
                    },
                    "routeId": "route.adapters",
                    "rendererId": "builtin.web-page.adapters.v1",
                    "slot": "route",
                    "hosts": [
                        "web"
                    ],
                    "order": 40
                }
            },
            {
                "kind": "page",
                "id": "message-accounts-page",
                "value": {
                    "surface": "web.pages",
                    "label": {
                        "fallback": "消息服务"
                    },
                    "routeId": "global.message-accounts",
                    "rendererId": "builtin.web-page.message-accounts.v1",
                    "slot": "route",
                    "hosts": [
                        "web"
                    ],
                    "order": 33
                }
            },
            {
                "kind": "navigation",
                "id": "message-accounts",
                "value": {
                    "surface": "web.navigation",
                    "label": {
                        "fallback": "消息服务"
                    },
                    "routeId": "global.message-accounts",
                    "slot": "route-primary",
                    "hosts": [
                        "web"
                    ],
                    "order": 33,
                    "icon": "mdi-message-text-outline"
                }
            }
        ]) {
            if (contribution.value.routeId === "global.message-accounts" && !runtime.messageAccountOperations) continue;
            context.contributions.register(contribution);
        }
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
        ctx.effect(async () => {
            const providers = runtime.messageEndpointScanProviders;
            const service = new runtime.MessageAdapterControlService(providers);
            let registration;
            const retire = async () => {
                const retired = registration?.dispose();
                const results = await Promise.allSettled([retired, service.stop()]);
                const failure = results.find(result => result.status === "rejected");
                if (failure) throw failure.reason;
            };
            try {
                const scanOperations = runtime.createMessageAdapterControlOperations({
                    service,
                    scanNapcatHealth: () => runtime.inspectEndpoint("napcat", probe => service.trackProbe(probe)),
                    gatewayPayload: () => runtime.standaloneGatewayPayload()
                });
                registration = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId,
                    [...scanOperations, ...runtime.createConnectorStatusPreviewOperations(), ...(runtime.messageAccountOperations ?? [])], context.lifecycle.signal);
                return retire;
            } catch (error) {
                await retire().catch(() => {});
                throw error;
            }
        }, "activate Manager message adapter control plugin");

                await Promise.all(pendingEffects);
                return disposeStartedEffects;
            } catch (error) {
                await Promise.allSettled(pendingEffects);
                await disposeStartedEffects().catch(() => {});
                throw error;
            }
        }, "activate io.rabiroute.manager.message-adapter-control");
    }
}).activate;
