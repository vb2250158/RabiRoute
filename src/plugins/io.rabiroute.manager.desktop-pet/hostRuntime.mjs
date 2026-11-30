// Plugin-owned feature construction. Shared state enters through host ports.
import { DesktopPetOwner } from "./src/manager/desktopPetRoutes.js";
import { createDesktopPetOperations } from "./src/manager/desktopPetOperations.js";
import { createDesktopPetPrimaryDisplayReader } from "./src/manager/desktopPetDisplay.js";
export function createOwnedRuntime(ports) {
    return Object.freeze({
        DesktopPetOwner,
        createDesktopPetOperations,
        readPrimaryDisplay: createDesktopPetPrimaryDisplayReader(ports.environment?.RABIROUTE_PACKAGE_ROOT),
        desktopSettings: ports.desktopSettings,
        managerPluginRoutes: ports.managerPluginRoutes,
        publishManagerEvent: ports.publishManagerEvent,
        resolveRoleDir: ports.roleDirForApi,
    });
}
