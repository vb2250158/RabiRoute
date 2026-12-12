import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createPersonaShortcutOperations } from "../plugins/io.rabiroute.manager.persona/src/manager/personaShortcutOperations.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";

test("a shortcut request without a revision can start and replay the same execution", async t => {
  const rolesRoot = await mkdtemp(path.join(tmpdir(), "rabi-shortcut-revision-"));
  const role = path.join(rolesRoot, "TestRole");
  const shortcut = path.join(role, "shortcuts", "wait-only");
  const registry = new ManagerPluginRouteRegistry();
  const changedRuns: string[] = [];
  const owner = registry.registerOperations("shortcut-revision-test", createPersonaShortcutOperations({
    rolesRoot: () => rolesRoot,
    identity: () => ({ applicationGenerationId: "test-generation", managerInstanceId: "test-manager" }),
    isReadOnly: () => false,
    changed() {},
    runChanged: (_roleId, _shortcutId, executionId) => { changedRuns.push(executionId); },
    async invokeDevice() { assert.fail("A wait-only shortcut must not call a device"); }
  }));
  const server = createServer((request, response) => {
    markAuthenticatedConnectionRequest(request, () => {});
    if (!registry.handle(request, new URL(request.url ?? "/", "http://localhost"), response)) response.writeHead(404).end();
  });
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    owner.dispose();
    await rm(rolesRoot, { recursive: true, force: true });
  });
  await mkdir(shortcut, { recursive: true });
  await writeFile(path.join(role, "persona.md"), "# Test role");
  await writeFile(path.join(role, "personaConfig.json"), "{}");
  await writeFile(path.join(shortcut, "definition.json"), JSON.stringify({
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    definition: {
      title: "Wait only",
      successCondition: "Wait elapsed",
      executable: {
        steps: [{ id: "pause", kind: "wait", milliseconds: 25 }],
        completeWhen: { step: "pause", path: "/state", equals: "elapsed" }
      }
    }
  }));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/api/roles/TestRole/shortcuts/wait-only/runs`;
  const executionId = randomUUID();
  const body = JSON.stringify({ executionId, target: { kind: "computer", instanceId: "test-device" } });
  const submit = () => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  const first = await submit();
  const result = await first.json();
  assert.equal(first.status, 200, JSON.stringify(result));
  assert.equal(result.data.state, "succeeded");
  assert.equal(result.data.executionId, executionId);
  assert.ok(changedRuns.length > 0 && changedRuns.every(id => id === executionId));
  const events = changedRuns.length;

  const replay = await submit();
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).data, result.data);
  assert.equal(changedRuns.length, events);
});
