import assert from "node:assert/strict";
import test from "node:test";
import { previewRows, mergeDirectory, saveDirectory, loadDirectory, type DisplayMachine } from "../../../../ribiwebgui/src/agentSessions/agentEndPreview";
import { inspectSkills, installIntegration } from "../../../../ribiwebgui/src/agentSessions/agentEndActions";

const host: DisplayMachine = {
  kind: "host", instanceId: "pc", local: true, connected: true, status: "online",
  computerSettings: { hidden: "private" },
  agents: [{ agentId: "local:test", name: "Test", provider: "test", enabled: true, bindable: true, workspace: "private" }],
  setup: { status: "ready", installed: new Set(["test"]), hasPresence: true, agents: new Map([["test", { mcp: { state: "missing", canInstall: true } }]]) }
};

test("preview excludes sensitive fields, is read-only, survives a timeout and clears on authoritative absence", t => {
  let value = "";
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => value, setItem: (_: string, data: string) => value = data, removeItem: () => value = "" } });
  t.after(() => { if (old) Object.defineProperty(globalThis, "localStorage", old); else Reflect.deleteProperty(globalThis, "localStorage"); });
  saveDirectory([host], new Map([["test", "stale"], ["unrelated", "ready"]]));
  assert.doesNotMatch(value, /private|canInstall/);
  const preview = loadDirectory();
  assert.equal(preview[0].preview, true);
  assert.deepEqual(preview[0].skillPreview, { test: "stale" });
  assert.equal(preview[0].agents[0].bindable, false);
  const lost = { ...host, agents: [], setup: { status: "timeout" as const } };
  assert.equal(mergeDirectory(preview, [lost], false)[0].agents.length, 1);
  assert.equal(mergeDirectory(preview, [{ ...lost, setup: { status: "denied" } }], false)[0].agents.length, 0);
  assert.equal(mergeDirectory(preview, [{ ...host, agents: [] }], false)[0].agents.length, 0);
  assert.equal(mergeDirectory(previewRows([host]), [host], false)[0].preview, undefined);
  value = "{";
  assert.deepEqual(loadDirectory(), []);
});

test("Skill reads never write. Explicit installs target one owner once and do not retry unknown replies", async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (url, init) => {
    calls.push((init?.method ?? "GET") + " " + url);
    if (init?.method === "POST" && calls.length === 3) throw new Error("lost response");
    return Response.json({ ok: true, present: [], missing: [], stale: ["a"] });
  };
  assert.equal(await inspectSkills(request, "test", {}, new AbortController().signal), "stale");
  assert.equal(await installIntegration(request, "test", "hooks", {}), true);
  await assert.rejects(installIntegration(request, "test", "skills", {}));
  assert.deepEqual(calls, ["GET /api/agent-adapters/skills?adapter=test", "POST /api/agent-adapters/hooks/update?adapter=test", "POST /api/agent-adapters/skills/sync?adapter=test"]);
});
