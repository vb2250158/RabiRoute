// Plugin-owned feature construction. Shared state enters through host ports.
import { createVideoOperations } from "./src/manager/videoOperations.js";
import { createVideoRuntime } from "./src/manager/videoRuntime.js";
import { runWorkBuddyCli } from "../../../packages/desktop-voice-service/src/workbuddy-cli.mjs";
export function createOwnedRuntime(ports) {
    return Object.freeze({
        createOperations: createVideoOperations,
        createRuntime: (identity) => Object.freeze({...createVideoRuntime(ports.rootDir, identity, ports.managerPluginProcessLeases, ports.managerReadOnly, async (deviceId, pathname, init) => {
            if (!ports.activePeerTunnel)
                throw new Error("Peer tunnel is not ready.");
            await ports.activePeerTunnel.ensureApplicationConnection(deviceId);
            return ports.activePeerTunnel.fetch(deviceId, "manager", pathname, init);
        }), agentTasks:ports.agentTasks, readWorkBuddyCatalog:runWorkBuddyCli})
    });
}
