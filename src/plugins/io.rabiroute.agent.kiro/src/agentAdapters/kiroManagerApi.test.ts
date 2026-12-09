import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getKiroStatus,
  scanKiroAgentAdapter,
  type KiroScanContext
} from "./kiroManagerApi.js";

/**
 * Scan contract tests. They never spawn a CLI: every probe is injected, which is exactly how the
 * Manager host runs this module inside a worker.
 */

const UUID = "f2946a26-3735-4b08-8d05-c928010302d5";
const OTHER_UUID = "0b1f5d4e-2f3a-4c62-9a11-7d5f0f9a1b22";

function context(overrides: Partial<KiroScanContext> = {}): KiroScanContext {
  return {
    rootDir: path.join(os.tmpdir(), "kiro-scan-root-does-not-exist"),
    kiroProbe: {
      installed: true,
      loggedIn: true,
      binPath: "/usr/local/bin/kiro-cli",
      cliVersion: "3.10.0",
      authKind: "Builder ID",
      message: "Kiro CLI 已登录（Builder ID）。"
    },
    kiroIde: { installed: false },
    kiroLedgerDirs: [],
    ...overrides
  };
}

test("an uninstalled CLI is reported as uninstalled with the official install commands", async () => {
  const result = await scanKiroAgentAdapter(context({
    kiroProbe: { installed: false, loggedIn: false, message: "未检测到 kiro-cli。" },
    runtimes: []
  }));
  const kiro = result.agents.kiro;
  assert.equal(kiro.type, "kiro");
  assert.equal(kiro.maturity, "experimental");
  assert.equal(kiro.installed, false);
  assert.equal(kiro.auth?.loggedIn, false);
  assert.deepEqual(kiro.sessions, []);
  assert.match(kiro.installCommands?.windows ?? "", /install\.ps1/);
  assert.match(kiro.installCommands?.posix ?? "", /cli\.kiro\.dev\/install/);
  assert.equal(kiro.restartManagerAfterInstall, true);
  assert.ok(kiro.warnings?.some(warning => warning.includes("未检测到 kiro-cli")));
  assert.ok(kiro.warnings?.some(warning => warning.includes("experimental")));
});

test("the Kiro IDE is reported separately from the CLI", async () => {
  const result = await scanKiroAgentAdapter(context({
    kiroIde: { installed: true, path: "C:\\Program Files\\Kiro" },
    kiroProbe: { installed: false, loggedIn: false },
    runtimes: []
  }));
  assert.equal(result.agents.kiro.installed, false);
  assert.equal(result.agents.kiro.installedIde, true);
  assert.equal(result.agents.kiro.idePath, "C:\\Program Files\\Kiro");
  assert.ok(result.agents.kiro.warnings?.some(warning => warning.includes("Kiro IDE")));
});

test("route-bound session ids become scan sessions and project candidates", async () => {
  const container = await fs.mkdtemp(path.join(os.tmpdir(), "kiro-scan-project-"));
  const workspace = path.join(container, "repo");
  try {
    await fs.mkdir(workspace, { recursive: true });
    const result = await scanKiroAgentAdapter(context({
      rootDir: container,
      runtimes: [{
        definition: {
          id: "route-kiro",
          kiroSessionId: UUID,
          kiroSessionName: "RabiRoute Kiro",
          kiroCwd: workspace
        } as never
      }]
    }));
    const kiro = result.agents.kiro;
    assert.equal(kiro.sessions?.length, 1);
    assert.equal(kiro.sessions?.[0].id, UUID);
    assert.equal(kiro.sessions?.[0].name, "RabiRoute Kiro");
    assert.equal(kiro.sessions?.[0].projectPath, workspace);
    assert.equal(kiro.sessions?.[0].userNamed, true);
    assert.ok(result.cwdOptions.includes(workspace));
    assert.ok(kiro.projects?.some(project => project.path === workspace));
  } finally {
    await fs.rm(container, { recursive: true, force: true });
  }
});

test("invalid route session ids are ignored instead of binding a fake target", async () => {
  const result = await scanKiroAgentAdapter(context({
    runtimes: [{ definition: { kiroSessionId: "not-a-uuid", kiroCwd: "" } as never }]
  }));
  assert.deepEqual(result.agents.kiro.sessions, []);
});

test("ledger rows and CLI listing merge by session id", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "kiro-scan-ledger-"));
  try {
    await fs.mkdir(path.join(dataDir, "kiro-cli"), { recursive: true });
    await fs.writeFile(path.join(dataDir, "kiro-cli", "sessions.json"), JSON.stringify({
      version: 1,
      workspaces: {
        "c:/work/repo": {
          sessionId: UUID,
          name: "RabiRoute Kiro",
          workspace: "C:/work/repo",
          updatedAt: "2026-12-08T00:00:00.000Z",
          deliveries: 3
        }
      }
    }), "utf8");

    const listed: Array<{ workspace: string; records: Awaited<ReturnType<NonNullable<KiroScanContext["kiroListSessions"]>>> }> = [];
    const result = await scanKiroAgentAdapter(context({
      kiroLedgerDirs: [dataDir],
      runtimes: [{ definition: { kiroCwd: "C:/work/repo" } as never }],
      kiroListSessions: async workspace => {
        listed.push({ workspace, records: [] });
        return [{
          sessionId: OTHER_UUID,
          name: "listed session",
          workspace,
          updatedAt: "2026-12-09T00:00:00.000Z",
          updatedAtMs: Date.parse("2026-12-09T00:00:00.000Z"),
          userNamed: false
        }];
      }
    }));

    const sessions = result.agents.kiro.sessions ?? [];
    assert.equal(sessions.length, 2);
    assert.ok(sessions.some(session => session.id === UUID && session.name === "RabiRoute Kiro"));
    assert.ok(sessions.some(session => session.id === OTHER_UUID));
    assert.equal(sessions[0].id, OTHER_UUID, "newest first");
    assert.equal(result.agents.kiro.sessionListingReliable, true);
    assert.equal(listed.length, 1, "one bounded listing probe per bounded workspace");
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("a listing failure is a warning, not a crash or an empty-session claim", async () => {
  const result = await scanKiroAgentAdapter(context({
    runtimes: [{ definition: { kiroCwd: "C:/work/repo" } as never }],
    kiroListSessions: async () => { throw new Error("spawn kiro-cli ENOENT"); }
  }));
  const kiro = result.agents.kiro;
  assert.equal(kiro.installed, true);
  assert.equal(kiro.sessionListingReliable, false);
  assert.ok(kiro.warnings?.some(warning => warning.includes("--list-sessions")));
  assert.ok(kiro.warnings?.some(warning => warning.includes("会话 ID")));
});

test("status payload exposes the CLI/IDE boundary and never claims a login it cannot prove", async () => {
  const status = await getKiroStatus({
    probe: { installed: true, loggedIn: false, binPath: "/usr/bin/kiro-cli", cliVersion: "3.10.0", message: "Kiro CLI 尚未登录。" },
    ide: { installed: true, path: "/Applications/Kiro.app" }
  });
  assert.equal(status.installed, true);
  assert.equal(status.loggedIn, false);
  assert.equal(status.ideInstalled, true);
  assert.equal(status.loginCommand, "kiro-cli login");
  assert.equal(status.updateCommand, "kiro-cli update");
  assert.equal(status.restartManagerAfterInstall, true);
  assert.match(status.configHome, /\.kiro$/);
});
