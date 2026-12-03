import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import test from "node:test";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { remoteControlSearch } from "../plugins/io.rabiroute.manager.route-control/src/manager/remoteControlSearch.js";
import type { DeviceComputerPort } from "../plugins/io.rabiroute.manager.route-control/src/manager/deviceControlOperations.js";
import type { SearchQuery } from "./unifiedSearch.js";

test("remote controller search reads the selected owner and distinguishes absence from unavailable", async () => {
  const request = new IncomingMessage(new Socket());
  const rows = ["active", "absent", "offline", "failed"].map(name => ({
    instanceId: name, name, ownerDeviceId: "peer", status: name === "offline" ? "offline" : "online"
  }));
  const calls: string[] = [];
  const port: DeviceComputerPort = {
    get operation(): never { throw new Error("Search uses list and invoke without registering a computer operation."); },
    list: async () => ({ computers: rows, sourceErrors: [] }),
    async invoke(input, target) {
      calls.push(target.instanceId);
      assert.equal(target.ownerDeviceId, "peer");
      assert.equal((input.body as Record<string, unknown>).action, "control.status");
      if (target.instanceId === "failed") throw new Error("disconnected");
      return { status: 200, body: { data: { state: target.instanceId, source: target.instanceId === "active" ? { label: "operator", taskId: "task" } : undefined } } };
    }
  };
  const read = (q: string, scopes = ["remote-control"]) => remoteControlSearch(port, request).read({
    query: { q, scopes } as SearchQuery, position: 0, deadlineAt: Date.now() + 5000, signal: new AbortController().signal
  });
  await assert.rejects(read("active"), /authenticated/);
  markAuthenticatedConnectionRequest(request);
  assert.equal((await read("unrelated", ["remote-control", "operations"])).items.length, 0);
  const selected = await read("active 当前有谁在操作", ["remote-control", "operations"]);
  assert.equal(selected.items.length, 1);
  assert.match(selected.items[0]!.excerpt, /operator.*task/);
  assert.deepEqual(calls, ["active"]);
  const all = await read("");
  assert.deepEqual(all.items.map(item => item.handle.controlState), ["active", "absent", "unknown", "unknown"]);
  assert.equal(all.complete, false);
  assert.ok(!calls.includes("offline"));
});
