import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  executeRouteCatalogTransaction,
  RouteCatalogIdempotencyConflictError,
  RouteCatalogRevisionConflictError,
  type RouteCatalogSnapshot,
  type RouteCatalogTransactionInput,
  type RouteCatalogTransactionOperation
} from "./routeCatalogTransaction.js";
import {
  executeDurableRouteCatalogMutation,
  routeCatalogOperationDigest
} from "./routeCatalogDurableTransaction.js";
import { canonicalRouteCatalogDigest, routeCatalogSnapshotIdentities } from "./routeCatalogIdentity.js";
import { discoverRoleConnectionUpgrades } from "./roleConnectionUpgrade.js";

function transaction(
  rootDir: string,
  requestId: string,
  attemptToken: string,
  operation: RouteCatalogTransactionOperation
): RouteCatalogTransactionInput {
  return {
    requestId,
    attemptToken,
    operationId: requestId,
    rootDir,
    routeRoot: path.join(rootDir, "data", "route"),
    rolesRoot: path.join(rootDir, "data", "roles"),
    managerPort: 31_337,
    readOnly: false,
    operation
  };
}

test("remote references survive committed catalog reload without materializing local personas", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-reference-"));
  try {
    const saved = executeRouteCatalogTransaction(transaction(rootDir, "remote-seed", "seed", {
      kind: "replace", config: { gateways: [{
        id: "remote-route", configName: "remote-route", agentRoleId: "RemoteOnly", agentRoleDeviceId: "pc-target", gatewayPort: 23_001
      }] }
    }));
    assert.equal(saved.gateways[0].agentRoleDeviceId, "pc-target");
    assert.equal(saved.personas.some(persona => persona.roleId === "RemoteOnly"), false);
    assert.equal(fs.existsSync(path.join(rootDir, "data", "roles", "RemoteOnly")), false);
    const reload = executeRouteCatalogTransaction({ ...transaction(rootDir, "remote-reload", "reload", { kind: "capture" }), readOnly: true });
    assert.equal(reload.gateways[0].agentRoleId, "RemoteOnly");
    assert.equal(reload.gateways[0].agentRoleDeviceId, "pc-target");
    assert.equal(reload.routeConfigHash, saved.routeConfigHash);
    assert.equal(reload.personas.some(persona => persona.roleId === "RemoteOnly"), false);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("a failed connector move restores just its source and destination before retry", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-connector-rollback-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "move", "attempt", { kind: "capture" });
  const roleDir = path.join(input.rolesRoot, "Example");
  const legacyFile = path.join(input.routeRoot, "old-route", "adapterConfig.json");
  const otherFile = path.join(input.routeRoot, "other", "adapterConfig.json");
  const connectionFile = path.join(roleDir, "connections.json");
  for (const directory of [roleDir, path.dirname(legacyFile), path.dirname(otherFile)]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  fs.writeFileSync(path.join(roleDir, "persona.md"), "# Example");
  const legacy = '{"agentRoleId":"Example","gatewayPort":23001,"messageAdapters":["speech"]}';
  fs.writeFileSync(legacyFile, legacy);
  fs.writeFileSync(otherFile, '{"gatewayPort":23002,"messageAdapters":["speech"]}');
  const [candidate] = discoverRoleConnectionUpgrades(input);
  const mutation = { ...input, operation: {
    kind: "migrate_role_connection" as const, roleId: "Example", inputFingerprint: candidate.inputFingerprint!
  } };
  const unlinkSync = fs.unlinkSync;
  const otherEdit = '{"gatewayPort":23003,"messageAdapters":["speech"]}';
  const unlink = t.mock.method(fs, "unlinkSync", (filename: fs.PathLike) => {
    if (filename === legacyFile) {
      fs.writeFileSync(otherFile, otherEdit);
      throw new Error("Simulated source unlink failure");
    }
    return unlinkSync(filename);
  });
  try {
    assert.throws(() => executeRouteCatalogTransaction(mutation), /Simulated source unlink failure/);
    assert.equal(fs.readFileSync(legacyFile, "utf8"), legacy);
    assert.equal(fs.existsSync(connectionFile), false);
    assert.equal(fs.readFileSync(otherFile, "utf8"), otherEdit);
  } finally {
    unlink.mock.restore();
  }
  const migrated = executeRouteCatalogTransaction(mutation);
  assert.ok(migrated.gateways.some(gateway => gateway.id === "old-route" && gateway.roleConnection));
  assert.equal(fs.existsSync(legacyFile), false);
  assert.equal(executeRouteCatalogTransaction(mutation).routeConfigHash, migrated.routeConfigHash);
});

test("scoped upsert changes only one route file, supports rename, and exposes durable recovery", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-scoped-save-"));
  try {
    const initial = executeRouteCatalogTransaction(transaction(rootDir, "seed", "seed", {
      kind: "replace", config: { gateways: [
        { id: "a", configName: "a", agentRoleId: "Shared", recentMessageLimit: 10, gatewayPort: 23001 },
        { id: "b", configName: "b", agentRoleId: "Shared", recentMessageLimit: 10, gatewayPort: 23002 }
      ] }
    }));
    const aPath = path.join(rootDir, "data", "route", "a", "adapterConfig.json");
    const before = fs.readFileSync(aPath, "utf8");
    const mutation = transaction(rootDir, "scoped", "attempt", {
      kind: "upsert", previousId: "b", expectedContentHash: initial.routeConfigHash,
      definition: { ...initial.gateways.find(row => row.id === "b")!, id: "renamed", configName: "renamed", recentMessageLimits: { napcat: 25 } }
    });
    const saved = executeRouteCatalogTransaction(mutation);
    assert.deepEqual(saved.gateways.map(row => row.id), ["a", "renamed"]);
    assert.equal(fs.readFileSync(aPath, "utf8"), before, "unrelated adapter file is untouched");
    assert.equal(saved.gateways.find(row => row.id === "renamed")?.recentMessageLimits?.napcat, 12, "Route edits cannot change role-owned limits");
    assert.equal(saved.gateways.find(row => row.id === "a")?.recentMessageLimits?.napcat, 12, "shared role configuration stays unchanged by Route edits");
    const replay = executeRouteCatalogTransaction(mutation);
    assert.equal(replay.routeConfigHash, saved.routeConfigHash);
    const recovered = executeRouteCatalogTransaction(transaction(rootDir, "resolve", "resolve", { kind: "capture", resolveOperationId: "scoped" }));
    assert.deepEqual(recovered.resolvedMutation, { operationId: "scoped", state: "committed" });
    const absent = executeRouteCatalogTransaction(transaction(rootDir, "absent", "absent", { kind: "capture", resolveOperationId: "never-written" }));
    assert.equal(absent.resolvedMutation?.state, "not_committed");
    assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, "collision", "collision", {
      kind: "upsert", previousId: "renamed", expectedContentHash: saved.routeConfigHash,
      definition: { ...saved.gateways[0], id: "a", configName: "a" }
    })), /different Route/);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("switching an existing primary Agent reads the role presentation only for the final snapshot", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-primary-switch-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "seed", "seed", { kind: "capture" });
  const roleDir = path.join(input.rolesRoot, "Example");
  const personaFile = path.join(roleDir, "persona.md");
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(personaFile, "# Example");
  const initial = executeRouteCatalogTransaction({ ...input, operation: { kind: "replace", config: { gateways: [
    { id: "example", agentRoleId: "Example", gatewayPort: 23_001, agentAdapters: ["codex", "dsh"], primaryAgentTarget: "local:codex" }
  ] } } });
  const open = t.mock.method(fs, "openSync");
  const saved = executeRouteCatalogTransaction(transaction(rootDir, "switch", "save", {
    kind: "upsert", previousId: "example", expectedContentHash: initial.routeConfigHash,
    definition: { ...initial.gateways[0]!, primaryAgentTarget: "local:dsh" }
  }));
  assert.equal(saved.gateways[0]?.primaryAgentTarget, "local:dsh");
  assert.equal(saved.personas.find(item => item.roleId === "Example")?.displayName, "Example");
  assert.equal(open.mock.calls.filter(call => call.arguments[0] === personaFile).length, 1);
});

test("a failed in-place Route save preserves a concurrent edit to unrelated role configuration", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-scoped-rollback-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "seed", "seed", { kind: "capture" });
  const otherRole = path.join(input.rolesRoot, "Other");
  fs.mkdirSync(otherRole, { recursive: true });
  const otherConfig = path.join(otherRole, "personaConfig.json");
  fs.writeFileSync(otherConfig, "{}");
  const initial = executeRouteCatalogTransaction({ ...input, operation: { kind: "replace", config: { gateways: [
    { id: "example", configName: "example", gatewayPort: 23_001, agentAdapters: ["codex", "dsh"], primaryAgentTarget: "local:codex" }
  ] } } });
  const target = path.join(input.routeRoot, "example", "adapterConfig.json");
  const previous = fs.readFileSync(target, "utf8");
  const rename = fs.renameSync;
  const concurrent = '{"example":"edited concurrently"}';
  let fail = true;
  t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
    rename(...args);
    // Inject failure after the replacement is visible, so rollback must restore the file.
    if (fail && args[1] === target) {
      fail = false;
      fs.writeFileSync(otherConfig, concurrent);
      throw new Error("Simulated Route write failure");
    }
  });
  assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, "switch", "save", {
    kind: "upsert", previousId: "example", expectedContentHash: initial.routeConfigHash,
    definition: { ...initial.gateways[0]!, primaryAgentTarget: "local:dsh" }
  })), /Simulated Route write failure/);
  assert.equal(fs.readFileSync(target, "utf8"), previous);
  assert.equal(fs.readFileSync(otherConfig, "utf8"), concurrent);
});

test("an Agent binding upsert without previousId writes only its journaled route on failure and retry", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-binding-rollback-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "read", "read", { kind: "capture" });
  const other = path.join(input.routeRoot, "alpha", "adapterConfig.json");
  const target = path.join(input.routeRoot, "beta", "adapterConfig.json");
  for (const file of [other, target]) fs.mkdirSync(path.dirname(file), { recursive: true });
  // A batch rewrite would normalize alpha before beta fails, outside beta's journal.
  const untouched = '{"gatewayPort":23001,"messageAdapters":["speech"]}';
  const original = '{"gatewayPort":23002,"agentAdapters":["codex","dsh"],"primaryAgentTarget":"local:codex"}';
  fs.writeFileSync(other, untouched);
  fs.utimesSync(other, 1, 1);
  fs.writeFileSync(target, original);
  const current = executeRouteCatalogTransaction(input).gateways.find(item => item.id === "beta")!;
  const save = transaction(rootDir, "bind", "attempt", {
    kind: "upsert", definition: { ...current, primaryAgentTarget: "local:dsh" }
  });
  const rename = fs.renameSync;
  let fail = true;
  t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
    rename(...args);
    if (fail && args[1] === target) {
      fail = false;
      throw new Error("Simulated binding write failure");
    }
  });
  assert.throws(() => executeRouteCatalogTransaction(save), /Simulated binding write failure/);
  assert.equal(fs.readFileSync(target, "utf8"), original);
  assert.equal(fs.readFileSync(other, "utf8"), untouched);
  const saved = executeRouteCatalogTransaction(save);
  assert.equal(saved.gateways.find(item => item.id === "beta")?.primaryAgentTarget, "local:dsh");
  assert.equal(fs.statSync(other).mtimeMs, 1000, "alpha was never replaced, even during recovery");
});

test("saving a role connection moves its legacy settings and retains its runtime identity", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-role-connection-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const id = "old-name";
  const seed = transaction(rootDir, "seed", "seed", {
    kind: "replace", config: { gateways: [
      { id, agentRoleId: "Example", name: "Old display name", gatewayPort: 23001, messageAdapters: ["speech"],
        agentAdapters: ["dsh"], dshSessionId: "existing-session" }
    ] }
  });
  const roleDir = path.join(seed.rolesRoot, "Example");
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(path.join(roleDir, "persona.md"), "# Example");
  const initial = executeRouteCatalogTransaction(seed);
  const routeDir = path.join(seed.routeRoot, id);
  const legacyFile = path.join(routeDir, "adapterConfig.json");
  const history = path.join(routeDir, "history.jsonl");
  fs.writeFileSync(history, "original history");
  const migration = transaction(rootDir, "migrate", "migrate", {
    kind: "upsert", previousId: id, expectedContentHash: initial.routeConfigHash,
    definition: { ...initial.gateways[0], roleConnection: true }
  });
  const saved = executeRouteCatalogTransaction(migration);
  assert.equal(fs.existsSync(legacyFile), false);
  assert.equal(fs.readFileSync(history, "utf8"), "original history");
  const persisted = JSON.parse(fs.readFileSync(path.join(roleDir, "connections.json"), "utf8"));
  assert.equal(persisted.runtimeId, id);
  for (const field of ["id", "name", "routeName", "configName", "agentRoleId"]) assert.equal(Object.hasOwn(persisted, field), false);
  assert.deepEqual(persisted.messageAdapters, ["speech"]);
  assert.equal(persisted.dshSessionId, initial.gateways[0].dshSessionId);
  assert.equal(saved.gateways[0].agentRoleId, "Example");
  assert.equal(saved.gateways[0].id, id);
  assert.equal(executeRouteCatalogTransaction(migration).contentHash, saved.contentHash);
  const reload = executeRouteCatalogTransaction({ ...transaction(rootDir, "read", "read", { kind: "capture" }), readOnly: true });
  assert.deepEqual(reload.gateways, saved.gateways);
});

function journalPath(rootDir: string, directory: "pending" | "receipts", operationId: string): string {
  return path.join(
    rootDir,
    "data",
    "route",
    ".rabiroute-route-catalog",
    directory,
    `${canonicalRouteCatalogDigest(operationId)}.json`
  );
}

function emptySnapshot(input: RouteCatalogTransactionInput): RouteCatalogSnapshot {
  const content = {
    routeRoot: path.resolve(input.routeRoot),
    rolesRoot: path.resolve(input.rolesRoot),
    gateways: [],
    personas: []
  };
  return Object.freeze({
    requestId: input.requestId,
    attemptToken: input.attemptToken,
    ...content,
    ...routeCatalogSnapshotIdentities(content)
  });
}

test("child transaction recaptures after each mutation and enforces the expected content revision", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-transaction-"));
  try {
    const personaDir = path.join(rootDir, "data", "roles", "DaiMao");
    fs.mkdirSync(personaDir, { recursive: true });
    fs.writeFileSync(path.join(personaDir, "persona.md"), "# 呆猫角色提示词\n", "utf8");
    fs.writeFileSync(path.join(personaDir, "avatar.png"), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(personaDir, "personaConfig.json"), JSON.stringify({ avatar: "avatar.png" }));
    fs.mkdirSync(path.join(personaDir, "voice"));
    fs.writeFileSync(path.join(personaDir, "voice", "voice-profile.json"), JSON.stringify({
      default_model: "local-tts",
      language: "zh",
      speed: 1.1,
      voice_style_summary: "calm"
    }));
    const first = executeRouteCatalogTransaction(transaction(rootDir, "replace", "attempt-1", {
      kind: "replace",
      config: {
        gateways: [{
          id: "A",
          configName: "A",
          gatewayPort: 20_001,
          agentRoleId: "Rabi"
        }]
      }
    }));
    assert.equal(first.requestId, "replace");
    assert.equal(first.attemptToken, "attempt-1");
    assert.match(first.contentHash, /^[a-f0-9]{64}$/);
    assert.match(first.routeConfigHash, /^[a-f0-9]{64}$/);
    assert.match(first.presentationHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(first.gateways.map(item => item.id), ["A"]);
    assert.deepEqual(first.personas.map(item => ({
      roleId: item.roleId,
      isPersona: item.isPersona,
      displayName: item.displayName,
      avatarConfigured: item.avatarConfigured
    })), [
      { roleId: "DaiMao", isPersona: true, displayName: "呆猫", avatarConfigured: true },
      { roleId: "Rabi", isPersona: false, displayName: "Rabi", avatarConfigured: false }
    ]);
    assert.match(first.personas[0].avatarVersion ?? "", /^\d+-3$/);
    assert.equal(first.personas[0].files[0].content, "# 呆猫角色提示词\n");
    assert.deepEqual(first.personas[0].speech, {
      voiceReady: true,
      defaultModel: "local-tts",
      language: "zh",
      speed: 1.1,
      voiceStyleSummary: "calm"
    });

    fs.writeFileSync(path.join(personaDir, "persona.md"), "# 呆猫新标题\n", "utf8");
    const presentationRefresh = executeRouteCatalogTransaction(transaction(rootDir, "presentation", "attempt-p", {
      kind: "capture"
    }));
    assert.equal(presentationRefresh.routeConfigHash, first.routeConfigHash);
    assert.notEqual(presentationRefresh.presentationHash, first.presentationHash);
    assert.notEqual(presentationRefresh.contentHash, first.contentHash);

    const second = executeRouteCatalogTransaction(transaction(rootDir, "upsert", "attempt-2", {
      kind: "upsert",
      definition: {
        id: "B",
        configName: "B",
        gatewayPort: 20_002,
        agentRoleId: "YeYu"
      },
      expectedContentHash: first.routeConfigHash
    }));
    assert.deepEqual(second.gateways.map(item => item.id).sort(), ["A", "B"]);
    assert.notEqual(second.contentHash, first.contentHash);

    assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, "stale", "attempt-3", {
      kind: "remove",
      routeId: "A",
      expectedContentHash: first.routeConfigHash
    })), RouteCatalogRevisionConflictError);

    const removed = executeRouteCatalogTransaction(transaction(rootDir, "remove", "attempt-4", {
      kind: "remove",
      routeId: "A",
      expectedContentHash: second.routeConfigHash
    }));
    assert.deepEqual(removed.gateways.map(item => item.id), ["B"]);

    executeRouteCatalogTransaction(transaction(rootDir, "role-file", "attempt-5", {
      kind: "ensure_role_file",
      roleId: "YeYu",
      roleFile: "notes/persona.md"
    }));
    assert.equal(
      fs.readFileSync(path.join(rootDir, "data", "roles", "YeYu", "notes", "persona.md"), "utf8"),
      ""
    );

    executeRouteCatalogTransaction(transaction(rootDir, "role-folder", "attempt-6", {
      kind: "ensure_role_folder",
      roleId: "Rabi"
    }));
    assert.equal(fs.statSync(path.join(rootDir, "data", "roles", "Rabi")).isDirectory(), true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("role subfolder transactions validate paths, reject read-only writes and distinguish replay targets", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-subfolder-"));
  try {
    const input = transaction(rootDir, "media-folder", "attempt", {
      kind: "ensure_role_folder", roleId: "example", subfolder: "xiaomi-media"
    });
    assert.throws(() => executeRouteCatalogTransaction({ ...input, readOnly: true }), /read.only/i);
    const target = path.join(input.rolesRoot, "example", "xiaomi-media");
    assert.equal(fs.existsSync(target), false);
    const first = executeRouteCatalogTransaction(input);
    assert.equal(fs.statSync(target).isDirectory(), true);
    assert.equal(executeRouteCatalogTransaction(input).contentHash, first.contentHash);
    assert.throws(() => executeRouteCatalogTransaction({ ...input, operation: {
      kind: "ensure_role_folder", roleId: "example", subfolder: "other"
    } }), RouteCatalogIdempotencyConflictError);
    executeRouteCatalogTransaction(transaction(rootDir, "camera-folder", "attempt", {
      kind: "ensure_role_folder", roleId: "example", subfolder: "camera"
    }));
    assert.equal(fs.statSync(path.join(input.rolesRoot, "example", "camera")).isDirectory(), true);
    for (const subfolder of ["", "..", "../outside", "nested/child", "C:\\outside", "CON"]) {
      assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, `invalid-${subfolder}`, "attempt", {
        kind: "ensure_role_folder", roleId: "example", subfolder
      })), /Invalid persona subfolder/);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(target)).sort(), ["camera", "xiaomi-media"]);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("failed role subfolder capture rolls back the new directory but preserves the role", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-subfolder-rollback-"));
  const input = transaction(rootDir, "media-folder", "attempt", {
    kind: "ensure_role_folder", roleId: "example", subfolder: "xiaomi-media"
  });
  const roleDir = path.join(input.rolesRoot, "example");
  const target = path.join(roleDir, "xiaomi-media");
  try {
    fs.mkdirSync(roleDir, { recursive: true });
    let captures = 0;
    assert.throws(() => executeDurableRouteCatalogMutation(input, {
      capture() {
        if (++captures === 2) throw new Error("post-write capture failed");
        return emptySnapshot(input);
      },
      prepare() {},
      mutate() { fs.mkdirSync(target); }
    }), /post-write capture failed/);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.statSync(roleDir).isDirectory(), true);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("durable mutation rolls back newly-created files and nested directories when post-write capture fails", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-rollback-"));
  const input = {
    ...transaction(rootDir, "rollback-new-file", "attempt-rollback", {
      kind: "ensure_role_file",
      roleId: "YeYu",
      roleFile: "notes/nested/persona.md"
    }),
    operationId: "rollback-new-file"
  };
  const target = path.join(input.rolesRoot, "YeYu", "notes", "nested", "persona.md");
  let captures = 0;
  try {
    assert.throws(() => executeDurableRouteCatalogMutation(input, {
      capture() {
        captures += 1;
        if (captures === 2) throw new Error("post-write capture failed");
        return emptySnapshot(input);
      },
      prepare() {},
      mutate() {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "partial", "utf8");
      }
    }), /post-write capture failed/);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(path.join(input.rolesRoot, "YeYu")), false);
    assert.equal(fs.existsSync(journalPath(rootDir, "pending", input.operationId)), false);
    assert.equal(fs.existsSync(journalPath(rootDir, "receipts", input.operationId)), false);

    const retried = executeDurableRouteCatalogMutation(input, {
      capture: () => emptySnapshot(input),
      prepare() {},
      mutate() {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "committed", "utf8");
      }
    });
    assert.equal(retried.routeConfigHash, emptySnapshot(input).routeConfigHash);
    assert.equal(fs.readFileSync(target, "utf8"), "committed");
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("matching committed receipt wins over a stale pending journal and never rolls committed files back", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-receipt-recovery-"));
  const operationId = "receipt-before-pending-delete";
  const input = {
    ...transaction(rootDir, "commit", "attempt-commit", {
      kind: "replace",
      config: { gateways: [{ id: "A", configName: "A", gatewayPort: 20_001 }] }
    }),
    operationId
  };
  try {
    executeRouteCatalogTransaction(input);
    const adapterPath = path.join(input.routeRoot, "A", "adapterConfig.json");
    const pending = journalPath(rootDir, "pending", operationId);
    fs.mkdirSync(path.dirname(pending), { recursive: true });
    fs.writeFileSync(pending, `${JSON.stringify({
      version: 1,
      state: "applying",
      operationId,
      operationDigest: routeCatalogOperationDigest(input),
      routeRoot: path.resolve(input.routeRoot),
      rolesRoot: path.resolve(input.rolesRoot),
      fullRouteConfigSet: true,
      fullPersonaConfigSet: true,
      files: [{ target: adapterPath, existed: false }],
      directories: []
    }, null, 2)}\n`, "utf8");

    executeRouteCatalogTransaction(transaction(rootDir, "recover", "attempt-recover", { kind: "capture" }));
    assert.equal(fs.existsSync(adapterPath), true, "committed adapter was incorrectly rolled back");
    assert.equal(fs.existsSync(pending), false, "stale pending marker was not finalized");
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("operationId replay ignores stale CAS and dynamic Manager port but rejects a different mutation", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-idempotency-"));
  const operationId = "stable-upstream-key";
  const config = { gateways: [{ id: "A", configName: "A", gatewayPort: 20_001 }] };
  try {
    const committed = executeRouteCatalogTransaction({
      ...transaction(rootDir, "first-request", "first-attempt", { kind: "replace", config }),
      operationId
    });
    const replayed = executeRouteCatalogTransaction({
      ...transaction(rootDir, "retry-request", "retry-attempt", {
        kind: "replace",
        config,
        expectedContentHash: "0".repeat(64)
      }),
      managerPort: 49_999,
      operationId
    });
    assert.equal(replayed.routeConfigHash, committed.routeConfigHash);
    assert.equal(replayed.requestId, "retry-request");
    assert.equal(replayed.attemptToken, "retry-attempt");
    assert.deepEqual(replayed.gateways.map(item => item.id), ["A"]);

    assert.throws(() => executeRouteCatalogTransaction({
      ...transaction(rootDir, "misuse-request", "misuse-attempt", {
        kind: "replace",
        config: { gateways: [{ id: "B", configName: "B", gatewayPort: 20_002 }] }
      }),
      operationId
    }), RouteCatalogIdempotencyConflictError);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("recovery fails closed on an out-of-root journal without deleting the evidence", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-malicious-journal-"));
  const input = transaction(rootDir, "capture", "capture-attempt", { kind: "capture" });
  const operationId = "escaped-journal";
  const pending = journalPath(rootDir, "pending", operationId);
  const escaped = path.join(rootDir, "escaped.txt");
  try {
    fs.mkdirSync(path.dirname(pending), { recursive: true });
    fs.mkdirSync(input.rolesRoot, { recursive: true });
    fs.writeFileSync(pending, `${JSON.stringify({
      version: 1,
      state: "applying",
      operationId,
      operationDigest: "a".repeat(64),
      routeRoot: path.resolve(input.routeRoot),
      rolesRoot: path.resolve(input.rolesRoot),
      fullRouteConfigSet: false,
      fullPersonaConfigSet: false,
      files: [{ target: escaped, existed: false }],
      directories: []
    }, null, 2)}\n`, "utf8");
    assert.throws(() => executeRouteCatalogTransaction(input), /escaped its roots|outside its storage root/);
    assert.equal(fs.existsSync(pending), true, "invalid recovery evidence must remain fail-closed");
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("a committed receipt survives a replay capture failure and remains replayable", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-committed-replay-"));
  const input = {
    ...transaction(rootDir, "commit-replay", "attempt-commit-replay", {
      kind: "ensure_role_folder",
      roleId: "YeYu"
    }),
    operationId: "commit-replay"
  };
  const target = path.join(input.rolesRoot, "YeYu");
  try {
    executeDurableRouteCatalogMutation(input, {
      capture: () => emptySnapshot(input),
      prepare() {},
      mutate: () => { fs.mkdirSync(target, { recursive: true }); }
    });
    const receipt = journalPath(rootDir, "receipts", input.operationId);
    assert.equal(fs.existsSync(receipt), true);
    assert.throws(() => executeDurableRouteCatalogMutation(input, {
      capture: () => { throw new Error("replay capture unavailable"); },
      prepare() { throw new Error("must not prepare a committed replay"); },
      mutate() { throw new Error("must not reapply a committed replay"); }
    }), /replay capture unavailable/);
    assert.equal(fs.existsSync(target), true);
    assert.equal(fs.existsSync(receipt), true);

    const replayed = executeDurableRouteCatalogMutation(input, {
      capture: () => emptySnapshot(input),
      prepare() { throw new Error("must not prepare a committed replay"); },
      mutate() { throw new Error("must not reapply a committed replay"); }
    });
    assert.equal(replayed.routeConfigHash, emptySnapshot(input).routeConfigHash);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("captured gateways are canonically ordered before route hashes are published", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-catalog-order-"));
  try {
    const snapshot = executeRouteCatalogTransaction(transaction(rootDir, "ordered", "ordered-attempt", {
      kind: "replace",
      config: {
        gateways: [
          { id: "Z", configName: "Z", gatewayPort: 20_002 },
          { id: "A", configName: "A", gatewayPort: 20_001 }
        ]
      }
    }));
    assert.deepEqual(snapshot.gateways.map(item => item.id), ["A", "Z"]);
    assert.deepEqual(routeCatalogSnapshotIdentities(snapshot).routeConfigHash, snapshot.routeConfigHash);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("route catalog identities survive child-process JSON serialization", () => {
  const source = {
    routeRoot: "C:/RabiRoute/data/route",
    rolesRoot: "C:/RabiRoute/data/roles",
    gateways: [{ id: "demo", optionalLabel: undefined }],
    personas: [{
      rolesRoot: "C:/RabiRoute/data/roles",
      roleId: "Rabi",
      displayName: "Rabi",
      isPersona: true,
      avatarConfigured: false,
      avatarVersion: undefined
    }]
  };
  const transported = JSON.parse(JSON.stringify(source));
  assert.deepEqual(routeCatalogSnapshotIdentities(source), routeCatalogSnapshotIdentities(transported));
});

test("a connector with stored settings refuses a binding before a journal, even if the client omits the constraint", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "connector-binding-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "before", "one", { kind: "capture" });
  const file = path.join(input.routeRoot, "inbox", "adapterConfig.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = JSON.stringify({
    messageServiceConnection: true, messageAdapters: ["wecom"], gatewayPort: 23001,
    automationRules: { retained: "review" }, notificationRules: [], roleBindingConstraint: "legacy"
  });
  fs.writeFileSync(file, original);
  fs.utimesSync(file, 1, 1);
  const snapshot = executeRouteCatalogTransaction(input);
  const current = snapshot.gateways[0]!;
  assert.equal(current.roleBindingConstraint, "account", "the constraint comes from the original settings");
  const next = { ...current, roleBindingConstraint: undefined, agentRoleId: "Example" };
  for (const kind of ["one", "no-id", "all"] as const) {
    const expectedContentHash = snapshot.routeConfigHash;
    const operation: RouteCatalogTransactionOperation = kind === "all"
      ? { kind: "replace", config: { gateways: [next] }, expectedContentHash }
      : { kind: "upsert", definition: next, previousId: kind === "one" ? "inbox" : undefined, expectedContentHash };
    const request = transaction(rootDir, "bind-" + kind, "attempt", operation);
    assert.throws(() => executeRouteCatalogTransaction(request), { statusCode: 409, code: "account_settings" });
    const checked = executeRouteCatalogTransaction(transaction(rootDir, "receipt-" + kind, "read", {
      kind: "capture", resolveOperationId: request.operationId
    }));
    assert.equal(checked.resolvedMutation?.state, "not_committed");
    assert.equal(checked.routeConfigHash, snapshot.routeConfigHash);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.equal(fs.statSync(file).mtimeMs, 1000, "the original was never replaced");
  }
  const changed = executeRouteCatalogTransaction(transaction(rootDir, "port", "attempt", {
    kind: "upsert", previousId: "inbox", definition: { ...current, gatewayPort: 23002 },
    expectedContentHash: snapshot.routeConfigHash
  }));
  assert.equal(changed.gateways[0]?.roleBindingConstraint, "account");
  assert.equal(changed.gateways[0]?.gatewayPort, 23002);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.roleBindingConstraint, undefined);
  assert.deepEqual(stored.automationRules, { retained: "review" });
});

test("a bulk save cannot re-key a role-owned file and then retire its original path", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "role-storage-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "before-owner", "snapshot", { kind: "capture" });
  const file = path.join(input.rolesRoot, "Example", "connections.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = JSON.stringify({ runtimeId: "old", gatewayPort: 23001, messageAdapters: ["wecom"], automationRules: [] });
  fs.writeFileSync(file, bytes);
  const initial = executeRouteCatalogTransaction(input);
  const renamed = { ...initial.gateways[0]!, id: "new", configName: "new" };
  assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, "rename-owner", "attempt", {
    kind: "replace", config: { gateways: [renamed] }, expectedContentHash: initial.routeConfigHash
  })), { code: "connection_owner_conflict", statusCode: 409 });
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  const next = executeRouteCatalogTransaction(transaction(rootDir, "read-owner", "snapshot", {
    kind: "capture", resolveOperationId: "rename-owner"
  }));
  assert.equal(next.resolvedMutation?.state, "not_committed");
  assert.equal(next.gateways[0]?.id, "old");
});

test("a second spelling of an existing Windows account cannot replace or erase it", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-storage-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const seed = transaction(rootDir, "mail-read", "snapshot", { kind: "capture" });
  const file = path.join(seed.routeRoot, "mail", "adapterConfig.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = JSON.stringify({ gatewayPort: 23001, messageServiceConnection: true, messageAdapters: ["wecom"],
    automationRules: [], defaultMessageDeliveryTemplate: "protected" });
  fs.writeFileSync(file, bytes);
  const original = executeRouteCatalogTransaction(seed);
  const alias = { ...original.gateways[0]!, id: "MAIL", configName: "MAIL", gatewayPort: 23002, agentRoleId: "Example" };
  const distinct = process.platform !== "win32" && !fs.existsSync(path.join(seed.routeRoot, "MAIL", "adapterConfig.json"));
  if (distinct) {
    const separate = executeRouteCatalogTransaction(transaction(rootDir, "mail-distinct", "attempt", {
      kind: "upsert", definition: alias, expectedContentHash: original.routeConfigHash
    }));
    assert.equal(separate.gateways.length, 2);
  } else if (process.platform === "win32") {
    for (const kind of ["upsert", "replace"] as const) {
      assert.throws(() => executeRouteCatalogTransaction(transaction(rootDir, "mail-" + kind, "attempt", kind === "upsert"
        ? { kind, definition: alias, expectedContentHash: original.routeConfigHash }
        : { kind, config: { gateways: [alias] }, expectedContentHash: original.routeConfigHash }
      )), { code: "connection_owner_conflict" });
      assert.equal(fs.readFileSync(file, "utf8"), bytes);
    }
  }
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
});

test("linking an independent message account never makes it a legacy role connector", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-independent-account-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const input = transaction(rootDir, "linked", "attempt", { kind: "capture" });
  const role = path.join(input.rolesRoot, "Example");
  const account = path.join(input.routeRoot, "inbox", "adapterConfig.json");
  const legacy = path.join(input.routeRoot, "primary", "adapterConfig.json");
  for (const dir of [role, path.dirname(account), path.dirname(legacy)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(role, "persona.md"), "# Example");
  const bytes = JSON.stringify({ agentRoleId: "Example", gatewayPort: 23001, messageServiceConnection: true, messageAdapters: ["wecom"] });
  fs.writeFileSync(account, bytes);
  assert.deepEqual(discoverRoleConnectionUpgrades(input), []);
  fs.writeFileSync(legacy, JSON.stringify({ agentRoleId: "Example", gatewayPort: 23002, messageAdapters: ["speech"] }));
  const candidates = discoverRoleConnectionUpgrades(input);
  assert.equal(candidates.length, 1);
  const result = executeRouteCatalogTransaction({ ...input, operation: {
    kind: "migrate_role_connection", roleId: "Example", inputFingerprint: candidates[0].inputFingerprint!
  } });
  assert.equal(fs.readFileSync(account, "utf8"), bytes);
  assert.equal(fs.existsSync(legacy), false);
  assert.ok(result.gateways.some(g => g.id === "primary" && g.roleConnection && !g.messageServiceConnection));
  assert.ok(result.gateways.some(g => g.id === "inbox" && !g.roleConnection && g.messageServiceConnection));
  assert.deepEqual(discoverRoleConnectionUpgrades(input), []);
});

test("an ID-only independent account update commits its own directory and reloads the requested change", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-independent-edit-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const account = { id: "Team__inbox", messageServiceConnection: true, gatewayPort: 23_001, messageAdapters: ["wecom"] };
  const seed = executeRouteCatalogTransaction(transaction(rootDir, "seed", "seed", {
    kind: "replace", config: { gateways: [account] }
  }));
  const request = transaction(rootDir, "edit", "edit", {
    kind: "upsert", previousId: account.id, expectedContentHash: seed.routeConfigHash,
    definition: { ...account, gatewayPort: 23_002 }
  });
  const saved = executeRouteCatalogTransaction(request);
  assert.equal(saved.gateways[0]?.gatewayPort, 23_002);
  assert.notEqual(saved.routeConfigHash, seed.routeConfigHash);
  assert.equal(executeRouteCatalogTransaction(request).routeConfigHash, saved.routeConfigHash);
  const disk = executeRouteCatalogTransaction({ ...transaction(rootDir, "read", "read", { kind: "capture" }), readOnly: true });
  assert.deepEqual(disk.gateways.map(g => [g.id, g.gatewayPort]), [[account.id, 23_002]]);
  assert.equal(disk.routeConfigHash, saved.routeConfigHash);
});

test("adding an independent account keeps an existing connector named after its suffix", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-independent-add-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const other = { id: "inbox", messageServiceConnection: true, gatewayPort: 23_001, messageAdapters: ["wecom"] };
  const seed = executeRouteCatalogTransaction(transaction(rootDir, "seed", "seed", {
    kind: "replace", config: { gateways: [other] }
  }));
  const file = path.join(rootDir, "data", "route", other.id, "adapterConfig.json");
  const saved = executeRouteCatalogTransaction(transaction(rootDir, "add", "add", {
    kind: "upsert", expectedContentHash: seed.routeConfigHash,
    definition: { ...other, id: "Team__inbox", gatewayPort: 23_002 }
  }));
  assert.deepEqual(new Map(saved.gateways.map(g => [g.id, g.gatewayPort])), new Map([["inbox", 23_001], ["Team__inbox", 23_002]]));
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).gatewayPort, 23_001);
  const disk = executeRouteCatalogTransaction({ ...transaction(rootDir, "read", "read", { kind: "capture" }), readOnly: true });
  assert.equal(disk.routeConfigHash, saved.routeConfigHash);
});
