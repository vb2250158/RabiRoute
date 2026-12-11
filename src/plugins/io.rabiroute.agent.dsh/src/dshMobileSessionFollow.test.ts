import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { observeDshMobileSession } from "./dshMobileSessionFollow.js";

const sessionId = "session-00000000-0000-0000-0000-000000000001";

async function fakeDsh(t: test.TestContext, handler: (socket: WebSocket, streamId: string) => void) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "dsh-session-follow-"));
  const authFile = path.join(directory, "auth.json");
  const launchLog = path.join(directory, "launch.log");
  const previous = process.env.RABI_DSH_AUTH_FILE;
  const httpPaths: string[] = [];
  const server = http.createServer((request, response) => {
    httpPaths.push(request.url ?? "");
    response.writeHead(303, { location: "/", "set-cookie": "dsh-auth-fixture=fixture.signature; Path=/; HttpOnly; SameSite=Strict" }).end();
  });
  const sockets = new WebSocketServer({ server, path: "/api/remote.mux" });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (previous === undefined) delete process.env.RABI_DSH_AUTH_FILE;
    else process.env.RABI_DSH_AUTH_FILE = previous;
    await fs.rm(directory, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  process.env.RABI_DSH_AUTH_FILE = authFile;
  await fs.writeFile(authFile, JSON.stringify({ endpoints: [{ baseUrl, launchLogPath: launchLog }] }));
  await fs.writeFile(launchLog, `dsh web: ${baseUrl}/?token=fixture-token`);
  sockets.on("connection", (socket, request) => {
    assert.equal(request.url, "/api/remote.mux");
    assert.equal(request.headers.origin, baseUrl);
    assert.equal(request.headers.cookie, "dsh-auth-fixture=fixture.signature");
    socket.once("message", raw => {
      const open = JSON.parse(raw.toString());
      assert.equal(open.type, "open");
      assert.equal(open.endpoint, "session/follow");
      assert.deepEqual(open.payload, { args: { request: {
        address: { kind: "session", sessionId }, activate: false, maxMessages: 500,
        turnWindow: { minMessages: 128, minTurns: 2 }, compactProjections: true
      } } });
      handler(socket, open.streamId);
    });
  });
  return { baseUrl, httpPaths };
}

function item(socket: WebSocket, streamId: string, value: unknown) {
  socket.send(JSON.stringify({ type: "item", streamId, value }));
}

function record(type: string, seq: number) {
  return { type: "event", event: { type, seq, time: 123, data: { turn: 4 } } };
}

test("follows the original passive session with authenticated snapshot, then ordered live events", { timeout: 10_000 }, async t => {
  const { baseUrl, httpPaths } = await fakeDsh(t, (socket, streamId) => {
    item(socket, streamId, { type: "snapshot", header: { id: sessionId }, cursor: 11, hasMore: true,
      records: [record("turn/start", 10), record("user/message", 11)] });
    item(socket, streamId, record("user/message", 11));
    item(socket, streamId, { type: "event", event: { ...record("assistant/message", 12).event, surfaceOp: "append" } });
    item(socket, streamId, record("turn/end", 13));
    socket.close();
  });
  const consumed: Array<unknown> = [];
  await observeDshMobileSession({ sessionId, baseUrl, onRecord: (record, phase) => {
    consumed.push([phase, record]);
  }, onSnapshotReady: ({ cursor, hasMore }) => { consumed.push(["ready", cursor, hasMore]); } });
  assert.deepEqual(consumed, [
    ["snapshot", record("turn/start", 10).event],
    ["snapshot", record("user/message", 11).event],
    ["ready", 11, true],
    ["live", { ...record("assistant/message", 12).event, surfaceOp: "append" }],
    ["live", record("turn/end", 13).event]
  ]);
  assert.deepEqual(httpPaths, ["/?token=fixture-token"]);
});

test("cancels the native logical stream and rejects a gap without exposing later events", { timeout: 10_000 }, async t => {
  let streamId: string | undefined;
  let resolveCancellation: (frame: unknown) => void = () => {};
  const cancelled = new Promise(resolve => { resolveCancellation = resolve; });
  const { baseUrl } = await fakeDsh(t, (socket, id) => {
    streamId = id;
    socket.once("message", raw => resolveCancellation(JSON.parse(raw.toString())));
    item(socket, id, { type: "snapshot", header: { id: sessionId }, cursor: 10, hasMore: true, records: [record("turn/start", 10)] });
    item(socket, id, record("turn/end", 12));
  });
  const consumed: number[] = [];
  await assert.rejects(observeDshMobileSession({ sessionId, baseUrl, onRecord: event => { consumed.push(event.seq); } }), /skipped a durable event/);
  assert.deepEqual(await cancelled, { type: "cancel", streamId });
  assert.deepEqual(consumed, [10]);
});

test("aborting the observation closes the open session without waiting for an event", { timeout: 10_000 }, async t => {
  let resolveCancelled: (frame: unknown) => void = () => {};
  const cancelled = new Promise(resolve => { resolveCancelled = resolve; });
  const { baseUrl } = await fakeDsh(t, (socket, streamId) => {
    socket.once("message", raw => resolveCancelled(JSON.parse(raw.toString()).type === "cancel" && JSON.parse(raw.toString()).streamId === streamId));
    item(socket, streamId, { type: "snapshot", header: { id: sessionId }, cursor: -1, hasMore: false, records: [] });
  });
  const controller = new AbortController();
  await observeDshMobileSession({ sessionId, baseUrl, signal: controller.signal, onRecord: () => assert.fail("No events expected"),
    onSnapshotReady: () => controller.abort() });
  assert.equal(await cancelled, true);
});
