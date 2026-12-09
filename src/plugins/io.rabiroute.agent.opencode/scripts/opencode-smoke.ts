/**
 * Real end-to-end smoke test for the opencode adapter.
 *
 * It runs the owner CLI against the owner's own storage:
 *   1. scan sessions (read-only),
 *   2. project the Route fields the settings page saves,
 *   3. deliver two real messages into one session (no new session),
 *   4. read the replies back from the owner's own records,
 *   5. provoke one failure and check the actionable diagnosis.
 *
 * Usage:
 *   node --import tsx src/plugins/io.rabiroute.agent.opencode/scripts/opencode-smoke.ts
 *
 * Environment:
 *   OPENCODE_SMOKE_MODEL   provider/model used for the real turns
 *                          (default: opencode/deepseek-v4.1-flash-free, which bills nothing)
 *   OPENCODE_SMOKE_TITLE   session title owned by this smoke test
 *                          (default: RabiRoute Smoke Test)
 *   OPENCODE_SMOKE_KEEP=1  keep the session instead of deleting it at the end
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliverOpencode, lookupSessionDirectory, resolveOpencodeBin, spawnOpencode } from "../src/opencodeCli.js";
import { discoverOpencode } from "../src/opencodeDiscovery.js";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { endpointRouteProjection } from "../../../plugin-runtime-host/messageEndpointRouteConfig.js";

const TITLE = process.env.OPENCODE_SMOKE_TITLE?.trim() || "RabiRoute Smoke Test";
const MODEL = process.env.OPENCODE_SMOKE_MODEL?.trim() || "opencode/deepseek-v4.1-flash-free";
const KEEP = process.env.OPENCODE_SMOKE_KEEP === "1";
const report: Record<string, unknown> = { title: TITLE, model: MODEL, steps: [] };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-smoke-"));
const stateFile = path.join(root, "opencode-agent-state.json");
const workDir = path.join(root, "work");
fs.mkdirSync(workDir, { recursive: true });

function step(name: string, value: Record<string, unknown>): void {
  (report.steps as Array<Record<string, unknown>>).push({ step: name, at: new Date().toISOString(), ...value });
  console.log(`\n[${name}]`, JSON.stringify(value, null, 2));
}

function fail(message: string): never {
  report.ok = false;
  report.failure = message;
  atomicWriteFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  throw new Error(message);
}

async function main(): Promise<void> {
  const bin = resolveOpencodeBin();
  report.bin = bin;
  const scan = await discoverOpencode({ cliBin: bin, limit: 100 });
  const found = scan.sessions?.find(session => session.name === TITLE);
  step("scan", {
    installed: scan.installed, version: scan.version, loggedIn: scan.auth?.loggedIn,
    sessionCount: scan.sessionCount, returned: scan.sessions?.length, hasMore: scan.sessionPage?.hasMore,
    reuse: found ? { id: found.id, name: found.name, projectPath: found.projectPath } : null,
    warnings: scan.warnings
  });
  if (!scan.installed) fail("opencode CLI is not installed.");

  let createdSession = false;
  let sessionId = found?.id;
  if (!sessionId) {
    const created = await spawnOpencode({
      command: bin,
      args: ["run", "--title", TITLE, "--dir", workDir, "--model", MODEL, "--format", "json"],
      cwd: workDir,
      stdin: "RabiRoute adapter smoke test. If you see this, reply with: RabiRoute injection OK.",
      timeoutMs: 300_000
    });
    const id = created.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      .map(line => { try { return JSON.parse(line) as { sessionID?: string } } catch { return {} } })
      .find(event => event.sessionID)?.sessionID;
    if (created.code !== 0 || !id) fail(`creating the smoke session failed: ${created.stderr || created.stdout}`);
    sessionId = id;
    createdSession = true;
    step("create-session", { sessionId, directory: workDir, exitCode: created.code });
  } else {
    step("create-session", { sessionId, reused: true, directory: found?.projectPath });
  }

  const lookup = await lookupSessionDirectory(sessionId, { bin });
  if (lookup.state !== "found") fail(`session lookup failed: ${JSON.stringify(lookup)}`);

  // Exactly what the settings page saves, projected by the shared Route owner.
  const declaration = JSON.parse(fs.readFileSync(new URL("../route-config.json", import.meta.url), "utf8"));
  const route = {
    opencodeThreadId: sessionId,
    opencodeThreadName: TITLE,
    opencodeCwd: lookup.directory,
    opencodeCliBin: "",
    opencodeModel: MODEL
  };
  const projected = endpointRouteProjection(route, declaration);
  step("save-binding", {
    route, projected,
    fieldsMatch: projected.opencodeThreadId === sessionId
      && projected.opencodeThreadName === TITLE
      && path.resolve(String(projected.opencodeCwd)) === path.resolve(lookup.directory)
  });

  const first = await deliverOpencode({
    message: "RabiRoute adapter smoke test. If you see this, reply with: RabiRoute injection OK.",
    sessionId, sessionName: TITLE, directory: lookup.directory, model: MODEL, bin, stateFile
  });
  step("deliver-1", { sessionId: first.sessionId, directory: first.directory, reply: first.replyPreview, cost: first.cost });
  if (first.sessionId !== sessionId) fail("the first delivery moved to another session.");

  const second = await deliverOpencode({
    message: "RabiRoute adapter smoke test #2 in the same thread. Reply with: RabiRoute repeat injection OK.",
    sessionId, sessionName: TITLE, directory: lookup.directory, model: MODEL, bin, stateFile
  });
  step("deliver-2", { sessionId: second.sessionId, reply: second.replyPreview, cost: second.cost });
  if (second.sessionId !== sessionId) fail("the second delivery created another session.");

  const after = await discoverOpencode({ cliBin: bin, limit: 200 });
  const matching = (after.sessions ?? []).filter(session => session.name === TITLE);
  step("verify-no-duplicate", { matching: matching.map(session => session.id), count: matching.length });
  if (matching.length !== 1) fail(`expected exactly one ${TITLE} session, found ${matching.length}.`);

  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  step("read-state", {
    statePath: stateFile, notificationCount: state.notificationCount,
    lastReplyPreview: state.lastReplyPreview, lastNotificationError: state.lastNotificationError ?? null,
    sessionLookup: state.sessionLookup
  });
  if (state.notificationCount !== 2) fail("the state file does not count two deliveries.");

  const missingId = "ses_rabiroute_smoke_missing_session";
  const failure = await deliverOpencode({
    message: "this must never be delivered", sessionId: missingId, sessionName: "missing", bin, stateFile
  }).then(() => undefined, cause => cause as { code?: string; message?: string });
  step("failure-diagnosis", { code: failure?.code, message: failure?.message });
  if (failure?.code !== "OPENCODE_SESSION_NOT_FOUND") fail(`unexpected failure code: ${failure?.code}`);
  const failedState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  step("failure-state", { lastNotificationErrorCode: failedState.lastNotificationErrorCode, bound: failedState.bound });

  if (!KEEP && createdSession) {
    const deleted = await spawnOpencode({
      command: bin, args: ["session", "delete", sessionId], cwd: lookup.directory, timeoutMs: 60_000
    });
    step("cleanup", { sessionId, exitCode: deleted.code, stderr: deleted.stderr.trim() });
  }

  report.ok = true;
  atomicWriteFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(`\nSMOKE OK — report: ${path.join(root, "report.json")}`);
}

await main();
