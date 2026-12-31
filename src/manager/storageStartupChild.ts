import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeRoleId, sanitizeConfigName } from "../shared/routeIdentity.js";
import type { StorageStartupTask } from "./storageStartupProcess.js";

// A child serves one task. Keep a single retention check and retry queue
// across its stage boundaries, while still flushing every stage immediately.
let diagnostics: { stateRoot: string; log: import("./operationalLog.js").ManagerOperationalLog } | undefined;
async function startupDiagnostics() {
  if (!diagnostics) {
    const [{ resolveRuntimeLayout }, { createManagerOperationalLog }] = await Promise.all([
      import("../shared/runtimeLayout.js"), import("./operationalLog.js")
    ]);
    const { stateRoot } = resolveRuntimeLayout(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
    diagnostics = { stateRoot, log: createManagerOperationalLog({ rootDir: stateRoot }) };
  }
  return diagnostics;
}

async function recordPlanStage(task: Extract<StorageStartupTask, { kind: "plan" }>, action: string, outcome: string, durationMs?: number): Promise<void> {
  try {
    const { log } = await startupDiagnostics();
    log.record("info", "plan_storage_startup_stage", {
      group: "storage", action, outcome, durationMs, owner: "storage_startup_child",
      target: { type: "role", id: task.roleId }
    });
    await log.flush();
  } catch (loggingError) {
    process.stderr.write("Storage startup stage diagnostics unavailable.\n");
  }
}

async function planStage<Value>(task: Extract<StorageStartupTask, { kind: "plan" }>, action: string, run: () => Promise<Value> | Value): Promise<Value> {
  await recordPlanStage(task, action, "started");
  const start = performance.now();
  const value = await run();
  await recordPlanStage(task, action, "completed", performance.now() - start);
  return value;
}

// Each process handles one bounded task. Loading plan recovery and migration
// code before a directory read would spend the same deadline on unrelated work.
async function execute(task: StorageStartupTask): Promise<unknown> {
  switch (task.kind) {
    case "data_upgrade_discovery": {
      const { discoverDataUpgradesInChild } = await import("./dataUpgradeOperations.js");
      return discoverDataUpgradesInChild(task.layout, task.rolesRoot, task.routeRoot, task.recoverConnections);
    }
    case "role_connection_upgrade": {
      const { roleConnectionTransactionId, roleConnectionUpgradeCommitted } = await import("./roleConnectionUpgrade.js");
      if (roleConnectionUpgradeCommitted(task.roots.routeRoot, task.upgradeId, task.item.id)) return true;
      const operationId = roleConnectionTransactionId(task.upgradeId, task.item.id);
      const { executeRouteCatalogTransaction } = await import("./routeCatalogTransaction.js");
      executeRouteCatalogTransaction({ ...task.roots, requestId: operationId, attemptToken: "data-upgrade", operationId,
        managerPort: 0, readOnly: false, operation: { kind: "migrate_role_connection",
          roleId: task.item.id.slice("role-connection:".length), inputFingerprint: task.item.inputFingerprint ?? "" }
      });
      return true;
    }
    case "directories": {
      try {
        const { startupDirectoryNames } = await import("./startupDirectoryNames.js");
        return startupDirectoryNames(fs.readdirSync(task.root, { withFileTypes: true }),
          task.catalog === "routes" ? sanitizeConfigName : sanitizeRoleId);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    }
    case "catalog_recovery": {
      const { recoverRouteCatalogTransactions } = await import("./routeCatalogDurableTransaction.js");
      recoverRouteCatalogTransactions(task.input);
      return true;
    }
    case "route": {
      const { readStartupRoute } = await import("./routeCatalogConnection.js");
      return readStartupRoute(task.input, task.configName);
    }
    case "persona": {
      const { readRouteCatalogPersona } = await import("./routeCatalogPersona.js");
      if (!task.connection) return readRouteCatalogPersona(task.rolesRoot, task.roleId, task.roleFiles);
      const root = path.resolve(task.connection.rootDir, task.connection.rolesRoot);
      if (!task.roleId || sanitizeRoleId(task.roleId) !== task.roleId || path.relative(root, task.rolesRoot)) {
        throw new Error("Invalid startup role connection identity.");
      }
      const { readStartupRoleConnection } = await import("./routeCatalogConnection.js");
      const connection = await readStartupRoleConnection(task.connection, task.roleId);
      // Use the repository's local projection, never a second scan or a raw connection path.
      const files = connection ? [...task.roleFiles, connection.agentRoleFile ?? "persona.md"] : task.roleFiles;
      return { ...readRouteCatalogPersona(task.rolesRoot, task.roleId, files), connection };
    }
    case "plan": {
      const roleId = sanitizeRoleId(task.roleId);
      if (!roleId || roleId !== task.roleId) throw new Error("Invalid startup role identity.");
      const { runPlanStorageStartupGate } = await import("./planStorageStartupGate.js");
      const { migrateRolePlanLayoutAtStartup, recoverPlanLayoutTransactions } = await import("./planStorageStartupMigration.js");
      const { recoverPlanLifecycleTransitions } = await import("../planStorageRepository.js");
      const { recoverPlanFeedbackStoreTransactions } = await import("../planFeedback.js");
      const { recoverStoredPlanPackages } = await import("../planStoragePackageRecovery.js");
      return runPlanStorageStartupGate({
        rolesRoot: task.rolesRoot,
        roleDirectories: [path.join(task.rolesRoot, roleId)],
        readOnly: false,
        recoverRoleLifecycle: roleDir => planStage(task, "lifecycle", () => recoverPlanLifecycleTransitions(roleDir)),
        migrateRole: roleDir => planStage(task, "layout", () => task.allowMigration
          ? migrateRolePlanLayoutAtStartup(roleDir)
          : recoverPlanLayoutTransactions(roleDir)),
        recoverRoleFeedback: roleDir => planStage(task, "feedback", () => recoverPlanFeedbackStoreTransactions(roleDir)),
        recoverRolePackages: roleDir => planStage(task, "packages", () => recoverStoredPlanPackages(roleDir))
      });
    }
  }
}

let startupTask: StorageStartupTask | undefined;
try {
  const encoded = process.env.RABIROUTE_STORAGE_STARTUP_TASK;
  if (!encoded) throw new Error("Storage startup task is missing.");
  startupTask = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as StorageStartupTask;
  const value = await execute(startupTask);
  if (typeof process.send !== "function") throw new Error("Storage startup IPC is missing.");
  process.send({ ok: true, value }, () => { process.disconnect(); process.exit(0); });
} catch (error) {
  try {
    const { stateRoot, log } = await startupDiagnostics();
    const { managerOperationalError } = await import("./operationalLog.js");
    log.record("error", "plan_storage_startup_child_failed", {
      group: "storage", action: startupTask?.kind, owner: "storage_startup_child",
      ...(startupTask?.kind === "plan" ? { target: { type: "role", id: startupTask.roleId } } : {}),
      error: managerOperationalError(error, stateRoot)
    });
    await log.flush();
  } catch (loggingError) {
    // Keep the original failure opaque even when its private diagnostic cannot be saved.
    process.stderr.write("Storage startup failure diagnostics unavailable.\n");
  }
  if (typeof process.send === "function") {
    process.send({ ok: false }, () => { process.disconnect(); process.exit(1); });
  } else process.exit(1);
}
