import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { MacComputerClient } from "../lib/computer-mac-client.mjs";
import { collectReleaseAssetPaths } from "../lib/release-assets.mjs";
import { ComputerService } from "../lib/computer-service.mjs";

test("signed Mac desktop release includes worker, client and bundle icon", () => {
  const assets = collectReleaseAssetPaths(fileURLToPath(new URL("../", import.meta.url)));
  for (const file of ["desktop/computer-mac.swift", "lib/computer-mac-client.mjs", "desktop/rabi-agent.ico"]) {
    assert.ok(assets.includes(file), file);
  }
});

function worker(t, onRequest) {
  const child = new EventEmitter();
  const requests = [], children = new Set();
  const socket = new Duplex({
    read() {},
    write(bytes, encoding, done) {
      const input = JSON.parse(bytes);
      requests.push(input);
      const response = onRequest(input);
      if (response) this.push(JSON.stringify({ id: input.id, ...response }) + "\n");
      done();
    },
    final(done) { setImmediate(() => child.emit("close")); done(); }
  });
  child.kill = () => child.emit("close");
  const client = new MacComputerClient({ children, prepare: async () => "RabiRoute", open: async () => ({ child, socket }) });
  t.after(async () => { await client.close(); assert.equal(children.size, 0); });
  return { client, child, socket, requests };
}

test("permission denial stays local, rejected admission never sends input", async t => {
  const { client, requests } = worker(t, ({ action }) => action === "control.begin"
    ? { code: "COMPUTER_MAC_SCREEN_PERMISSION", error: "Grant Screen Recording" }
    : { result: { displays: [] } });
  await assert.rejects(client.request("control.begin"), { code: "COMPUTER_MAC_SCREEN_PERMISSION" });
  assert.deepEqual(await client.request("displays.list"), { displays: [] });
  await assert.rejects(client.request("input.execute", {}, { beforeSend() { throw Error("revoked"); } }), /revoked/);
  await assert.rejects(client.request("input.execute", { inputMode: "exclusive" }), { code: "COMPUTER_UNSUPPORTED" });
  assert.equal(requests.length, 2);
});

test("browser session forwards live input once and honors a local stop", async t => {
  const { client, socket, requests } = worker(t, ({ action }) => ({ result: action === "control.begin"
    ? { state: "active", webLiveInput: true } : { state: "injected", completedActions: 1 } }));
  const service = new ComputerService({ instanceId: "mac", nativeFactory: () => client });
  t.after(() => service.stop());
  const context = { sourceId: "webgui:mac-test" };
  const session = await service.execute({ action: "control.begin", requestId: "begin" }, context);
  assert.equal(session.webLiveInput, true);
  const input = { action: "input.execute", requestId: "input", inputMode: "shared", controlSessionId: session.controlSessionId,
    webLiveInput: true, actions: [{ type: "keyDown", keys: ["Win"] }] };
  assert.equal((await service.execute(input, context)).state, "injected");
  await service.execute(input, context);
  assert.equal(requests.filter(x => x.action === "input.execute").length, 1);
  const ended = once(client, "control-ended");
  socket.push(JSON.stringify({ event: "control-ended", controlSessionId: session.controlSessionId, reason: "local-stop" }) + "\n");
  await ended;
  assert.equal((await service.execute({ action: "control.status" }, context)).state, "ended");
});

test("loss of the Mac app leaves a pending result uncertain without replay", async t => {
  const { client, child, requests } = worker(t, () => { setImmediate(() => child.emit("close")); });
  await assert.rejects(client.request("input.execute"), { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true });
  assert.equal(requests.length, 1);
});
