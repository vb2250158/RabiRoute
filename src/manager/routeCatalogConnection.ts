import fs from "node:fs";
import path from "node:path";
import type { GatewayDefinition } from "../shared/gatewayConfigModel.js";
import { sanitizeConfigName } from "../shared/routeIdentity.js";
import { adapterConfigPath, roleConnectionConfigPath } from "../shared/routePaths.js";
import type { ManagerConfigRepository } from "./configRepository.js";
import type { RouteCatalogTransactionInput } from "./routeCatalogTransaction.js";

function startupConfigName(name: string): string {
  const configName = sanitizeConfigName(name);
  if (!configName || configName !== name) throw new Error("Invalid startup config identity.");
  return configName;
}

export function readRouteCatalogDefinition(
  repository: ManagerConfigRepository,
  name: string
): GatewayDefinition | null {
  return repository.readLegacyConnection(startupConfigName(name));
}

// A missing optional file needs no gateway projection. Only shortcut the
// canonical roots sent by the Manager. Let the repository resolve all other
// roots, validate them and read every present connection from its own path.
function missingConnection(
  rootDir: string, root: string, id: string, configPath: (root: string, id: string) => string
): boolean {
  if (typeof root !== "string" || root.includes("\0") || root !== path.resolve(rootDir, root)) return false;
  try {
    fs.statSync(configPath(root, id));
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

export async function readStartupRoute(
  input: RouteCatalogTransactionInput,
  name: string
): Promise<GatewayDefinition | null> {
  const configName = startupConfigName(name);
  if (missingConnection(input.rootDir, input.routeRoot, configName, adapterConfigPath)) return null;
  const { ManagerConfigRepository } = await import("./configRepository.js");
  return new ManagerConfigRepository(input).readLegacyConnection(configName);
}

export async function readStartupRoleConnection(
  input: RouteCatalogTransactionInput,
  roleId: string
): Promise<GatewayDefinition | null> {
  if (missingConnection(input.rootDir, input.rolesRoot, roleId, roleConnectionConfigPath)) return null;
  const { ManagerConfigRepository } = await import("./configRepository.js");
  return new ManagerConfigRepository(input).readRoleConnection(roleId);
}
