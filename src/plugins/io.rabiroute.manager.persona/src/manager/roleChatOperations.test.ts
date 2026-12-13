import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import type { GatewayRuntime } from "../../../../manager/runtimeRegistry.js";
import { readRoleChat } from "../../../../roleChatLedger.js";
import { createRoleChatOperations } from "./roleChatOperations.js";

test("two clients see the same committed role chat, including attachment-only sends", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "role-chat-operation-"));
  const role = path.join(root, "Fixture");
  await fs.mkdir(role);
  const registry = new ManagerPluginRouteRegistry();
  const runtime = { definition: { id: "fixture-route" } } as GatewayRuntime;
  const notifications: unknown[] = [];
  let sends = 0;
  let phoneWakes = 0;
  const registration = registry.registerOperations("persona", createRoleChatOperations({
    roleDirectory: id => path.join(root, id),
    read: async (directory, query) => readRoleChat(directory, query),
    route: () => runtime,
    deliver: async (_runtime, _id, _text, attachments) => {
      sends++;
      assert.equal(await fs.readFile(attachments[0]!.path!, "utf8"), "fixture attachment");
    },
    broadcastPhone: async () => { phoneWakes++; },
    isReadOnly: () => false,
    identity: () => ({ applicationGenerationId: "fixture-app", managerInstanceId: "fixture-manager" }),
    publish: (event, data) => notifications.push({ event, data })
  }));
  const server = http.createServer((req, res) => {
    if (!registry.handle(req, new URL(req.url!, "http://fixture"), res)) res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await registration.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const url = base + "/api/roles/Fixture/role-chat";
  const payload = "fixture attachment";
  const upload = await fetch(url + "/attachments", { method: "POST", body: payload, headers: { "content-type": "application/octet-stream" } });
  assert.equal(upload.status, 200, await upload.clone().text());
  const { data: { id } } = await upload.json();
  const send = () => fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "web-fixture", attachments: [{ id, name: "fixture.txt", kind: "file" }] }) });
  const sent = await send();
  assert.equal(sent.status, 200, await sent.clone().text());
  const receipt = (await sent.json()).data;
  assert.equal(receipt.delivery, "delivered");
  const secondClient = (await (await fetch(url + "?after=0")).json()).data;
  assert.deepEqual(secondClient.messages, [receipt.row]);
  const exact = await fetch(url + "?id=web-fixture");
  assert.equal(exact.status, 200);
  assert.deepEqual((await exact.json()).data, { messages: [receipt.row], hasMore: false });
  assert.equal((await fetch(url + "?id=web-missing")).status, 404);
  assert.equal((await fetch(url + "?id=web-fixture&after=0")).status, 400);
  assert.equal((await fetch(url + "?id=web-fixture&id=web-other")).status, 400);
  assert.equal((await fetch(base + "/api/roles/Other/role-chat?id=web-fixture")).status, 404);
  assert.equal(await (await fetch(base + receipt.row.attachments[0].url)).text(), payload);
  assert.equal((await send()).status, 200);
  assert.equal(sends, 1);
  assert.equal(phoneWakes, 1);
  assert.deepEqual(notifications, [{ event: "role_chat_changed", data: { roleId: "Fixture", cursor: 1 } }]);
  assert.equal((await fetch(base + "/api/roles/Other/role-chat")).status, 404);
});
