import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { DataUpgradeItem } from "../shared/dataUpgradeContract.js";
import { adapterConfigPath, roleConnectionConfigPath, roleFilePath } from "../shared/routePaths.js";
import { sanitizeConfigName, sanitizeRoleId } from "../shared/routeIdentity.js";
import { atomicWriteFileSync } from "../shared/filePersistence.js";
import { readCommittedReceipt } from "./routeCatalogDurableTransaction.js";

export type RoleConnectionUpgradeRoots = { rootDir: string; routeRoot: string; rolesRoot: string };

function readFile(file: string): Buffer | undefined {
  try {
    if (!fs.lstatSync(file).isFile()) return undefined;
    return fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function connectionCandidates({ routeRoot, rolesRoot }: RoleConnectionUpgradeRoots) {
  const byRole = new Map<string, Array<{ id: string; bytes: Buffer }>>();
  for (const entry of fs.existsSync(routeRoot) ? fs.readdirSync(routeRoot, { withFileTypes: true }) : []) {
    if (!entry.isDirectory() || sanitizeConfigName(entry.name) !== entry.name) continue;
    const bytes = readFile(adapterConfigPath(routeRoot, entry.name));
    if (!bytes) continue;
    let config: { agentRoleId?: unknown; agentRoleDeviceId?: unknown; messageServiceConnection?: unknown } | null;
    try { config = JSON.parse(bytes.toString("utf8")); } catch { continue; }
    // A linked message account keeps its own configuration, even if it is the only account.
    if (config?.messageServiceConnection) continue;
    const roleId = sanitizeRoleId(config?.agentRoleId);
    if (!roleId || config?.agentRoleDeviceId) continue;
    const matches = byRole.get(roleId) ?? [];
    matches.push({ id: entry.name, bytes });
    byRole.set(roleId, matches);
  }
  return [...byRole].flatMap(([roleId, matches]) => {
    if (matches.length !== 1 || !readFile(roleFilePath(rolesRoot, roleId)) ||
      fs.existsSync(roleConnectionConfigPath(rolesRoot, roleId))) return [];
    const { id: runtimeId, bytes } = matches[0];
    const item: DataUpgradeItem = {
      id: `role-connection:${roleId}`,
      title: `消息连接器 · ${roleId}`,
      description: "将旧版消息端与 Agent 配置迁入角色目录，保留原运行 ID、会话绑定和日志。",
      inputFingerprint: createHash("sha256").update(runtimeId).update("\0").update(bytes).digest("hex"),
      recordCount: 1, bytes: bytes.length, state: "pending"
    };
    return [{ item, runtimeId, bytes }];
  });
}

export function discoverRoleConnectionUpgrades(roots: RoleConnectionUpgradeRoots): DataUpgradeItem[] {
  return connectionCandidates(roots).map(({ item }) => item);
}

export function roleConnectionTransactionId(operationId: string, itemId: string): string {
  return "role-connection:" + createHash("sha256").update(JSON.stringify([operationId, itemId])).digest("hex");
}

export function roleConnectionUpgradeCommitted(routeRoot: string, operationId: string, itemId: string): boolean {
  return Boolean(readCommittedReceipt({ routeRoot, operationId: roleConnectionTransactionId(operationId, itemId) }));
}

export function prepareRoleConnectionMove(roots: RoleConnectionUpgradeRoots, roleId: string, inputFingerprint: string) {
  const candidate = connectionCandidates(roots).find(entry => entry.item.id === `role-connection:${roleId}`);
  if (!candidate || candidate.item.inputFingerprint !== inputFingerprint) throw new Error("Role connection source changed after confirmation.");
  const { runtimeId, bytes } = candidate;
  const legacyFile = adapterConfigPath(roots.routeRoot, runtimeId);
  const connectionFile = roleConnectionConfigPath(roots.rolesRoot, roleId);
  const {
    id: _id, configName: _configName, runtimeId: _runtimeId, roleConnection: _roleConnection,
    agentRoleId: _agentRoleId, agentRoleDeviceId: _agentRoleDeviceId, ...settings
  } = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
  return {
    runtimeId,
    files: [legacyFile, connectionFile],
    move() {
      // The connector schema changes ownership only. Keep persisted settings so
      // older rules and unrelated defaults are not revalidated or rewritten.
      atomicWriteFileSync(connectionFile, JSON.stringify({
        ...(runtimeId !== sanitizeConfigName(roleId) ? { runtimeId } : {}),
        ...settings
      }, null, 2));
      fs.unlinkSync(legacyFile);
    }
  };
}
