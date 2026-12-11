// Plugin-owned feature construction. Shared state enters through host ports.
import { createVideoOperations } from "./src/manager/videoOperations.js";
import { createVideoRuntime } from "./src/manager/videoRuntime.js";
import { runWorkBuddyCli } from "../../../packages/desktop-voice-service/src/workbuddy-cli.mjs";
import { createWorkBuddyDesktopAuthDiscovery } from "../io.rabiroute.manager.voice-assistant/src/workbuddy-desktop-auth.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createModelCallHistory } from "./modelCallStore.mjs";

async function readDesktopAuth(root) {
    if (process.platform !== "win32") return;
    const file = join(root, "data", "voice-assistant", "host-options.json");
    const settings = await readFile(file, "utf8").then(JSON.parse).catch(error => {
        if (error.code !== "ENOENT") throw Error("WORKBUDDY_CLI_AUTH_SOURCE_INVALID");
    });
    return createWorkBuddyDesktopAuthDiscovery({ dshHome: settings?.workbuddyDshHome });
}

export function createOwnedRuntime(ports) {
    return Object.freeze({
        createOperations: createVideoOperations,
        createRuntime: (identity) => {
            let desktopAuth;
            const runtime = createVideoRuntime(ports.rootDir, identity, ports.managerPluginProcessLeases, ports.managerReadOnly, async (deviceId, pathname, init) => {
                if (!ports.activePeerTunnel) throw new Error("Peer tunnel is not ready.");
                await ports.activePeerTunnel.ensureApplicationConnection(deviceId);
                return ports.activePeerTunnel.fetch(deviceId, "manager", pathname, init);
            }, ports.modelSharingForRequest);
            const modelCallHistory = createModelCallHistory(ports.rootDir, () => runtime.auditWorkbench?.("model_call_history_write_failed", "model-services", "failed"));
            return Object.freeze({ ...runtime, modelCallHistory, externalModelApi: ports.externalModelApi, sharedModelAllowed: ports.sharedVideoModelAllowed, agentTasks: ports.agentTasks,
                queryWorkbenchProcessRetirement: ports.queryHostWorkbenchProcessRetirement,
                workbenchHostProcessScope: ports.workbenchHostProcessScope,
                queryWorkbenchHostProcessRetirement: ports.queryWorkbenchHostProcessRetirement,
                readWorkBuddyCatalog: runWorkBuddyCli,
                workBuddyDesktopAuth: async () => (await (desktopAuth ??= readDesktopAuth(ports.rootDir)))?.() });
        },
    });
}
