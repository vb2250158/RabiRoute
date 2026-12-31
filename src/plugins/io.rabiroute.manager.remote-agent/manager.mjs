import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";

export const activate = definePlugin({
    async activate(context) {
        const shared = context.services.require("host.manager.remote-agent@2");
        await shared.prepareModules(hostModules);
        const runtime = createImplementation(shared).createOwnedRuntime(shared);
        context.services.provide("manager.remote-agent@1", Object.freeze({ instanceId: context.identity.instanceId }));
        let hub;
        let registration;
        let previousHub;
        let disposal;
        const stopOwner = () => disposal ??= (async () => {
            const failures = [];
            try { hub?.stopAccepting(); } catch (error) { failures.push(error); }
            try { await registration?.dispose(); } catch (error) { failures.push(error); }
            try { await hub?.shutdown(); } catch (error) { failures.push(error); }
            if (failures.length) throw new AggregateError(failures, "Manager Remote Agent owner cleanup failed.");
        })();

        context.effects.add(async () => {
            // Construction only retains options; no discovery, connection or task starts here.
            const defaultGatewayId = (reply = {}) => {
                const profile = String(reply.routeProfileId ?? "").trim();
                const role = String(reply.roleId ?? "").trim();
                const eligible = [...runtime.runtimes.values()].filter(({ definition, readiness }) => definition.enabled !== false
                    && !definition.agentRoleDeviceId && readiness !== "stopping"
                    && (!role || definition.agentRoleId === role)
                    && (!profile || definition.id === profile || definition.routeProfiles?.some(item => item.id === profile && item.enabled !== false)));
                return eligible.length === 1 ? eligible[0].definition.id : undefined;
            };
            hub = new runtime.RemoteAgentHub({
                managerPort: runtime.managerPort,
                managerHost: runtime.managerHost,
                publicHost: runtime.remoteAgentPublicHost,
                discoveryPort: Number(process.env.REMOTE_AGENT_DISCOVERY_PORT ?? "8798"),
                passwordStorePath: runtime.path.join(runtime.rootDir, "data", "remote-agent-connections.json"),
                fileStoreDir: runtime.path.join(runtime.rootDir, "data", "remote-agent-files"),
                getDefaultGatewayId: defaultGatewayId,
                captureOrigin: (gatewayId, profileId, roleId) => runtime.captureGatewayCallback(gatewayId, profileId, roleId),
                onTaskEvent: runtime.handleRemoteAgentTaskEvent,
                onConversationRecord: (record, signal) => {
                    if (signal.aborted) return;
                    const gatewayRuntime = record.gatewayId ? runtime.runtimes.get(record.gatewayId) : undefined;
                    if (!gatewayRuntime) {
                        console.warn("Remote Agent conversation record skipped: Gateway not found (" + (record.gatewayId || "missing") + ")");
                        return;
                    }
                    try {
                        runtime.appendMessageContextToDir(runtime.roleDirForDefinition(gatewayRuntime.definition), record);
                    } catch (error) {
                        runtime.appendLog(gatewayRuntime, "remote agent conversation record failed: " + (error instanceof Error ? error.message : String(error)));
                    }
                }
            });
            // Adopt before registration so a registration failure still joins this private hub.
            context.effects.adopt(stopOwner, "prepared Manager Remote Agent hub");
            registration = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId, runtime.createRemoteAgentOperations({
                listDevices: () => hub.listDevices(),
                listTasks: limit => hub.listTasks(limit),
                scanLan: guard => hub.scanLan(undefined, guard),
                connectDevice: (body, guard) => hub.connectDevice(body, guard),
                disconnectDevice: (deviceId, guard) => hub.disconnectDevice(deviceId, guard),
                createTask: (body, guard) => hub.createTask(body, guard),
                receiveTaskEvent: (event, guard) => hub.receiveTaskEvent(event, undefined, guard),
                applyTaskDefaults: body => {
                    if (typeof runtime.captureGatewayCallback !== "function") throw new Error("Update the Host to support original Gateway callbacks. Task not sent.");
                    const reply = body.originReplyContext ?? {};
                    const supplied = [body.originGatewayId, body.gatewayId, reply.gatewayId, reply.runtimeRouteId]
                        .map(value => String(value ?? "").trim()).filter(Boolean);
                    const originGatewayId = supplied[0] || defaultGatewayId(reply);
                    if (!originGatewayId || new Set(supplied).size > 1 || reply.agentRoleDeviceId)
                        throw new Error("Specify one originating local gateway using originGatewayId.");
                    return runtime.remoteAgentTaskWithGatewayDefaults({ ...body, originGatewayId }, runtime.captureGatewayCallback);
                }
            }), context.lifecycle.signal);
            return stopOwner;
        }, "prepare Manager Remote Agent hub");

        context.publication.add({
            publish() {
                if (!hub) throw new Error("Manager Remote Agent hub was not prepared.");
                previousHub = runtime.remoteAgentHub;
                runtime.remoteAgentHub = hub;
            },
            rollback() {
                if (runtime.remoteAgentHub === hub) runtime.remoteAgentHub = previousHub;
            },
            async retire() {
                if (runtime.remoteAgentHub === hub) runtime.remoteAgentHub = undefined;
                await stopOwner();
            }
        }, "Manager Remote Agent hub owner");
    }
}).activate;
