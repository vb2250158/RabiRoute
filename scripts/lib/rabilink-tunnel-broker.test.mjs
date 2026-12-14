import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { attachTunnelBroker } from "./rabilink-tunnel-broker.mjs";

test("a burst through a slow relay reader drains in order, then the same connection can reply", { timeout: 15000 }, async t => {
  const server = createServer();
  const broker = attachTunnelBroker(server, () => "fixture");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `ws://127.0.0.1:${server.address().port}/api/rabilink/tunnel/socket?room=${randomUUID()}`;
  const sender = new WebSocket(url);
  const reader = new WebSocket(url);
  t.after(() => { sender.terminate(); reader.terminate(); broker.close(); server.close(); });
  await Promise.all([once(sender, "open"), once(reader, "open")]);
  reader.pause();
  const frames = 1024;
  const drained = new Promise((resolve, reject) => {
    let count = 0;
    reader.on("close", () => reject(new Error("relay closed during transfer")));
    reader.on("message", data => {
      if (data.length !== 16384 || data.readUInt32BE() !== count++) reject(new Error("lost or reordered data"));
      if (count === frames) resolve();
    });
  });
  for (let index = 0; index < frames; index++) {
    const bytes = Buffer.alloc(16384);
    bytes.writeUInt32BE(index);
    sender.send(bytes);
  }
  setTimeout(() => reader.resume(), 150);
  await drained;
  const reply = once(sender, "message");
  reader.send("done");
  assert.equal((await reply)[0].toString(), "done");
});
