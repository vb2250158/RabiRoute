import { registerBuiltinMessageAdapterScanProviders } from "./src/manager/messageAdapterControl.js";
// Plugin-owned feature construction. Shared state enters through host ports.
import { MessageAdapterControlService } from "./src/manager/messageAdapterControl.js";
import { MessageAdapterScanProviderRegistry } from "./src/manager/messageAdapterControl.js";
import { createMessageAdapterControlOperations } from "./src/manager/messageAdapterControl.js";
import { createConnectorStatusPreviewOperations } from "./src/manager/connectorStatusPreviewOperations.js";
import { createMessageServiceDirectory } from "../../messageEndpoints/messageServiceDirectory.js";
import { createMessageServiceOperations } from "../../messageEndpoints/messageServiceHistory.js";

export function createOwnedRuntime(ports) {
    const accounts = ports.messageAccountHistory;
    return Object.freeze({
        // Older hosts still expose the connector editor. Only advertise account reads with their complete source.
        messageAccountOperations: accounts ? createMessageServiceOperations({
            ...createMessageServiceDirectory(accounts),
            identity: accounts.identity,
            accountStates: accounts.accountStates,
            queryHistory: accounts.queryHistory
        }, "message-accounts") : undefined,
        messageEndpointScanProviders: ports.messageEndpointScanProviders,
        MessageAdapterControlService,
        MessageAdapterScanProviderRegistry,
        adapterRuntimes: ports.adapterRuntimes,
        checkHttpEndpoint: ports.checkHttpEndpoint,
        createMessageAdapterControlOperations,
        createConnectorStatusPreviewOperations: () => createConnectorStatusPreviewOperations(ports.rootDir),
        managerPluginRoutes: ports.managerPluginRoutes,
        inspectEndpoint: (type, trackProbe) => ports.messageEndpointManagers.inspect(type, trackProbe),
        readGatewayStatus: ports.readGatewayStatus,
        registerBuiltinMessageAdapterScanProviders,
        remoteAgentMessageAdapterScanResult: ports.remoteAgentMessageAdapterScanResult,
        rootDir: ports.rootDir,
        routeCallbackEndpoint: ports.routeCallbackEndpoint,
        routeHasRecentMessages: ports.routeHasRecentMessages,
        speechControl: ports.speechControl,
        standaloneGatewayPayload: ports.standaloneGatewayPayload,
    });
}
