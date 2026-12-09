import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentScanRuntimeSnapshot } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { getAmpStatus, listAmpThreadSessions, probeAmpCli, scanAmpAgentAdapter, type AmpCliProbe, type AmpScanContext } from "./ampManagerApi.js";

const FAKE_AMP = "C:\\tools\\amp.exe";

const baseProbe: AmpCliProbe = {
  installed: true,
  binPath: FAKE_AMP,
  launchSource: "configured",
  version: "0.0.1796817645-g356eb0",
  loggedIn: true,
  authMethod: "amp-api-key",
  authMessage: "通过环境变量 AMP_API_KEY 认证。",
  authDetails: [],
  warnings: []
};

function runtimeWith(fields: Record<string, string>): AgentScanRuntimeSnapshot {
  return { definition: fields as unknown as AgentScanRuntimeSnapshot["definition"] };
}

function emptyRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "amp-scan-"));
}

test("an absent CLI is reported as not installed without spawning anything", async () => {
  const probe = await probeAmpCli({
    env: { PATH: "" },
    home: path.join(os.tmpdir(), "amp-nobody"),
    isFile: () => false,
    skipAuthProbe: true
  });
  assert.equal(probe.installed, false);
  assert.equal(probe.binPath, "");
  assert.equal(probe.authMethod, "none");
  assert.match(probe.authMessage, /未检测到 amp/);
});

test("an access token is trusted only when the CLI exists", async () => {
  const withKey = await probeAmpCli({
    env: { AMP_CLI_BIN: FAKE_AMP, AMP_API_KEY: "sgamp_abc123", PATH: "" },
    isFile: file => file === FAKE_AMP,
    run: async () => ({ stdout: "0.0.1796817645-g356eb0\n", stderr: "" })
  });
  assert.equal(withKey.installed, true);
  assert.equal(withKey.loggedIn, true);
  assert.equal(withKey.authMethod, "amp-api-key");
  assert.equal(withKey.version, "0.0.1796817645-g356eb0");
  assert.equal(JSON.stringify(withKey).includes("sgamp_abc123"), false);

  const shortLived = await probeAmpCli({
    env: { AMP_CLI_BIN: FAKE_AMP, AMP_API_KEY: "short-token", PATH: "" },
    isFile: file => file === FAKE_AMP,
    run: async () => ({ stdout: "1.0.0", stderr: "" })
  });
  assert.equal(shortLived.loggedIn, true);
  assert.match(shortLived.warnings.join("\n"), /sgamp_/);
});

test("saved accounts come from amp account list and are described as a text heuristic", async () => {
  const probe = await probeAmpCli({
    env: { AMP_CLI_BIN: FAKE_AMP, PATH: "" },
    isFile: file => file === FAKE_AMP,
    run: async (_command, args) => {
      if (args.includes("--version")) return { stdout: "0.0.1796817645-g356eb0\n", stderr: "" };
      return { stdout: "someone@example.com   active\n", stderr: "" };
    }
  });
  assert.equal(probe.loggedIn, true);
  assert.equal(probe.authMethod, "saved-account");
  assert.match(probe.warnings.join("\n"), /amp account list/);

  const empty = await probeAmpCli({
    env: { AMP_CLI_BIN: FAKE_AMP, PATH: "" },
    isFile: file => file === FAKE_AMP,
    run: async (_command, args) => args.includes("--version")
      ? { stdout: "0.0.1\n", stderr: "" }
      : { stdout: "No accounts found. Run amp login.\n", stderr: "" }
  });
  assert.equal(empty.loggedIn, false);
  assert.match(empty.authMessage, /amp login/);

  const broken = await probeAmpCli({
    env: { AMP_CLI_BIN: FAKE_AMP, PATH: "" },
    isFile: file => file === FAKE_AMP,
    run: async (_command, args) => {
      if (args.includes("--version")) return { stdout: "0.0.1\n", stderr: "" };
      throw Object.assign(new Error("boom"), { stderr: "account list failed", stdout: "" });
    }
  });
  assert.equal(broken.loggedIn, false);
  assert.match(broken.authMessage, /无法确认登录态/);
  assert.match(broken.authDetails.join("\n"), /account list failed/);
});

test("scan reports install, auth, bound threads, ledger threads and the experimental caveats", async () => {
  const root = emptyRoot();
  try {
    const ledgerDir = path.join(root, "data", "route", "route-1", "amp");
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, "threads.json"), JSON.stringify({
      version: 1,
      threads: {
        "T-ledger1": { threadId: "T-ledger1", name: "Rabi ledger", workspace: root, updatedAt: "2026-12-08T00:00:00.000Z", deliveries: 2 },
        "T-ledger2": { threadId: "T-ledger2", name: "Older", updatedAt: "2026-12-01T00:00:00.000Z", deliveries: 1 }
      }
    }), "utf8");

    const scanned = await scanAmpAgentAdapter({
      rootDir: root,
      ampProbe: baseProbe,
      runtimes: [runtimeWith({ ampThreadId: "T-bound1", ampThreadName: "Bound thread", ampCwd: root })]
    } as AmpScanContext);

    const agent = scanned.agents.amp;
    assert.equal(agent.type, "amp");
    assert.equal(agent.installed, true);
    assert.equal(agent.auth?.loggedIn, true);
    assert.deepEqual((agent.sessions ?? []).map(session => session.id), ["T-ledger1", "T-ledger2", "T-bound1"]);
    assert.equal(agent.sessions?.[0]?.name, "Rabi ledger");
    assert.equal(agent.sessions?.at(-1)?.userNamed, true);
    assert.ok((agent.installCandidates ?? []).some(candidate => candidate.label.includes("@ampcode/cli")));
    const warnings = (agent.warnings ?? []).join("\n");
    assert.match(warnings, /experimental/);
    assert.match(warnings, /ampcode\.com\/threads/);
    assert.match(warnings, /云端/);
    assert.equal(scanned.cwdOptions.includes(root), true);
    assert.deepEqual(scanned.ampBins, [FAKE_AMP]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scan without a CLI keeps the install path actionable", async () => {
  const root = emptyRoot();
  try {
    const scanned = await scanAmpAgentAdapter({
      rootDir: root,
      ampProbe: { ...baseProbe, installed: false, binPath: "", loggedIn: false, authMethod: "none", authMessage: "未检测到 amp 可执行文件。" }
    } as AmpScanContext);
    const agent = scanned.agents.amp;
    assert.equal(agent.installed, false);
    assert.equal(agent.sessions?.length, 0);
    const warnings = (agent.warnings ?? []).join("\n");
    assert.match(warnings, /未检测到 amp 可执行文件/);
    assert.match(warnings, /ampcode\.com\/install\.sh/);
    assert.match(warnings, /WSL/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("status exposes the documented paths and commands", async () => {
  const status = await getAmpStatus({
    env: { AMP_CLI_BIN: FAKE_AMP, AMP_API_KEY: "sgamp_abc", PATH: "" },
    home: path.join(os.tmpdir(), "amp-status-home"),
    isFile: file => file === FAKE_AMP,
    run: async () => ({ stdout: "0.0.1\n", stderr: "" })
  });
  assert.equal(status.installed, true);
  assert.equal(status.loggedIn, true);
  assert.equal(status.installCommands.npm, "npm install -g @ampcode/cli");
  assert.match(status.configDir, /\.config/);
  assert.equal(status.threadUrlPrefix, "https://ampcode.com/threads/");
});

test("the session list is read from every Route ledger, newest first", () => {
  const root = emptyRoot();
  try {
    for (const [route, threadId, updatedAt] of [
      ["route-1", "T-older11", "2026-12-01T00:00:00.000Z"],
      ["route-2", "T-newer22", "2026-12-08T00:00:00.000Z"]
    ] as const) {
      const directory = path.join(root, "data", "route", route, "amp");
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "threads.json"), JSON.stringify({
        version: 1,
        threads: { [threadId]: { threadId, updatedAt, deliveries: 1 } }
      }), "utf8");
    }
    const sessions = listAmpThreadSessions(root);
    assert.deepEqual(sessions.map(session => session.id), ["T-newer22", "T-older11"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
