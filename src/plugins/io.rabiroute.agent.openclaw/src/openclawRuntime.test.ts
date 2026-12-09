import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  locateOpenClawRuntime,
  readGatewayConfig,
  readRuntimePackage,
  resolveGatewayUrl,
  sortVersionDirectories,
  DEFAULT_OPENCLAW_GATEWAY_PORT,
  type OpenClawProbeFs
} from "./openclawRuntime.js";

function probeFsFor(home: string): OpenClawProbeFs {
  return {
    exists: target => fs.existsSync(target),
    readFile: target => { try { return fs.readFileSync(target, "utf8"); } catch { return null; } },
    readdir: target => {
      try {
        return fs.readdirSync(target, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
      } catch { return []; }
    },
    homedir: () => home
  };
}

function withTempWorkspace(run: (workspace: string) => void): void {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-runtime-"));
  try { run(workspace); } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}

function isolatedEnv(workspace: string): NodeJS.ProcessEnv {
  const missing = path.join(workspace, "missing-root");
  return { ProgramFiles: workspace, "ProgramFiles(x86)": missing, LOCALAPPDATA: missing, ProgramData: missing };
}
function writeFile(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}

test("an empty machine reports installed=false without inventing a runtime", () => {
  withTempWorkspace(workspace => {
    // Point every candidate root at an empty workspace so the real host install is not probed.
    const layout = locateOpenClawRuntime({
      env: isolatedEnv(path.join(workspace, "empty")),

      fs: probeFsFor(workspace)
    });
    assert.equal(layout.installed, false);
    assert.equal(layout.unpacked, false);
    assert.equal(layout.runtimeRoot, null);
    assert.equal(layout.cliEntry, null);
    assert.deepEqual(layout.pendingArchives, []);
  });
});

test("QClaw installed but still packed reports the shards that block the CLI", () => {
  withTempWorkspace(workspace => {
    const versionDir = path.join(workspace, "QClaw", "v0.2.23.532");
    writeFile(path.join(versionDir, ".qclaw-version"), "0.2.23.532");
    writeFile(path.join(versionDir, "QClaw.exe"), "");
    fs.mkdirSync(path.join(versionDir, "resources", "openclaw", "dist", "extensions"), { recursive: true });
    writeFile(path.join(versionDir, "resources", "node", "node.exe"), "");
    writeFile(path.join(versionDir, "resources", "openclaw_0.tar"), "shard");
    writeFile(path.join(versionDir, "resources", "openclaw_1.tar"), "shard");

    const layout = locateOpenClawRuntime({ env: isolatedEnv(workspace), fs: probeFsFor(workspace) });
    assert.equal(layout.installed, true);
    assert.equal(layout.unpacked, false);
    assert.equal(layout.appVersion, "0.2.23.532");
    assert.equal(layout.runtimeVersion, null);
    assert.equal(layout.pendingArchives.length, 2);
    assert.equal(layout.versionDir, versionDir);
  });
});

test("an unpacked runtime exposes the real CLI entry, version and bundled node", () => {
  withTempWorkspace(workspace => {
    const versionDir = path.join(workspace, "QClaw", "v0.2.23.532");
    writeFile(path.join(versionDir, ".qclaw-version"), "0.2.23.532");
    const runtimeRoot = path.join(versionDir, "resources", "openclaw");
    writeFile(path.join(runtimeRoot, "node_modules", "openclaw", "openclaw.mjs"), "#!/usr/bin/env node");
    writeFile(path.join(runtimeRoot, "node_modules", "openclaw", "package.json"), JSON.stringify({ name: "openclaw", version: "2026.4.21" }));
    writeFile(path.join(runtimeRoot, "config", "bin", "openclaw.cmd"), "@echo off");
    writeFile(path.join(versionDir, "resources", "node", "node.exe"), "");

    const layout = locateOpenClawRuntime({ env: isolatedEnv(workspace), fs: probeFsFor(workspace) });
    assert.equal(layout.unpacked, true);
    assert.equal(layout.runtimeVersion, "2026.4.21");
    assert.equal(layout.cliEntry, path.join(runtimeRoot, "node_modules", "openclaw", "openclaw.mjs"));
    assert.equal(layout.nodeBinary, path.join(versionDir, "resources", "node", "node.exe"));
    assert.ok(layout.cliWrapper?.endsWith(path.join("config", "bin", "openclaw.cmd")));
  });
});

test("the newest installed QClaw version wins", () => {
  withTempWorkspace(workspace => {
    for (const version of ["v0.2.9", "v0.2.23.532", "v0.2.23.1000"]) {
      writeFile(path.join(workspace, "QClaw", version, ".qclaw-version"), version.replace(/^v/, ""));
    }
    const layout = locateOpenClawRuntime({ env: isolatedEnv(workspace), fs: probeFsFor(workspace) });
    assert.equal(layout.appVersion, "0.2.23.1000");
    assert.deepEqual(sortVersionDirectories(["v0.2.9", "v0.2.23.532", "v0.2.23.1000"]), ["v0.2.23.1000", "v0.2.23.532", "v0.2.9"]);
  });
});

test("an explicit runtime root overrides discovery and is probed as-is", () => {
  withTempWorkspace(workspace => {
    const runtimeRoot = path.join(workspace, "custom-openclaw");
    writeFile(path.join(runtimeRoot, "node_modules", "openclaw", "openclaw.mjs"), "#!/usr/bin/env node");
    const layout = locateOpenClawRuntime({ env: {}, runtimeRoot, fs: probeFsFor(workspace) });
    assert.equal(layout.installed, true);
    assert.equal(layout.unpacked, true);
    assert.equal(layout.runtimeRoot, runtimeRoot);
  });
});

test("gateway config exposes port/bind/mode without leaking tokens", () => {
  const config = readGatewayConfig(JSON.stringify({
    gateway: { mode: "local", bind: "loopback", port: 18789, auth: { mode: "token", token: "secret-value" } }
  }));
  assert.deepEqual(config, { port: 18789, bind: "loopback", authMode: "token" });
  assert.equal(readGatewayConfig(null).port, null);
  assert.equal(readGatewayConfig("{not json").port, null);
});

test("gateway URL prefers the route value, then config port, then the documented default", () => {
  assert.equal(resolveGatewayUrl({ configuredUrl: "ws://127.0.0.1:19001" }), "ws://127.0.0.1:19001");
  assert.equal(resolveGatewayUrl({ configPort: 18900 }), "ws://127.0.0.1:18900");
  assert.equal(resolveGatewayUrl(), `ws://127.0.0.1:${DEFAULT_OPENCLAW_GATEWAY_PORT}`);
});

test("runtime package version is read from the real OpenClaw package, not the wrapper", () => {
  assert.equal(readRuntimePackage(JSON.stringify({ name: "openclaw", version: "2026.4.21" })), "2026.4.21");
  assert.equal(readRuntimePackage(JSON.stringify({ name: "openclaw-manage", version: "2026.4.21" })), "2026.4.21");
  assert.equal(readRuntimePackage(null), null);
});
