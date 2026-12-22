// From the repository root, run with node --import tsx. The isolated app and its
// instrumentation must be installed first. The fixture never reads a user account.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { RabiPeerDispatcher } from "../../../../src/rabiPeerProtocol.ts";
import { PeerTunnelRuntime } from "../../../../src/peerTunnel/runtime.ts";

const [serial, address, phoneAddress, mode = "both"] = process.argv.slice(2);
assert.ok(serial && isIPv4(address) && isIPv4(phoneAddress), "Provide the phone serial, PC LAN IP and phone LAN IP");
assert.ok(Object.values(os.networkInterfaces()).flat().some(row => !row.internal && row.address === address));
assert.ok(["lan", "p2p", "both"].includes(mode));

async function listen(server, ip) {
  server.listen(0, ip);
  await once(server, "listening");
  return "http://" + ip + ":" + server.address().port;
}

async function run(expected) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rabi-agent-events-"));
  const token = randomBytes(24).toString("hex");
  const identity = { deviceId: "test-pc", generation: randomUUID(), instanceId: randomUUID() };
  const relay = { url: "https://fixture.invalid", token };
  const stages = [];
  let current = "waiting";
  const manager = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/api/agent/thread-directory?scope=local") {
      stages.push(current);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ state: current }));
    }
    if (req.method === "GET" && req.url === "/api/events") {
      stages.push("subscribed");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.write("event: ready\ndata: {}\n\n");
      res.write("event: unrelated\ndata: " + "x".repeat(16_384) + "\n\n");
      setTimeout(() => {
        current = "running";
        res.end("event: agent_thread_directory_changed\ndata: {}\n\n");
      }, 200);
      return;
    }
    res.writeHead(404).end();
  });
  const listener = http.createServer();
  let runtime;
  try {
    const baseUrl = await listen(manager, "127.0.0.1");
    const options = {
      dataDir: directory, ...identity, relay: () => relay, discover: async () => [],
      signal: async () => { throw new Error("Not an outbound peer"); },
      services: () => ({ manager: { baseUrl } }), allowApplicationConnection: () => true,
      onStatus() {}
    };
    // The second PC also has a host account. Its outbound PC list does not contain phones.
    if (expected === "p2p") options.accountRelay = () => ({ ...relay, accountId: "fixture" });
    runtime = new PeerTunnelRuntime(options);
    const dispatcher = new RabiPeerDispatcher({
      token: () => token, identity: () => identity, allowed: () => ["transport.tunnel"],
      operations: [{ capability: "transport", operation: "tunnel", execute(input) {
        stages.push(input.kind);
        return runtime.offer(input);
      } }]
    });
    listener.on("request", async (req, res) => {
      if (req.socket.remoteAddress !== phoneAddress || req.method !== "POST" || req.url !== "/api/rabilink/peer/receive"
          || req.headers.authorization || req.headers["x-rabilink-token"]) return res.writeHead(403).end();
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          if ((bytes += chunk.length) > 98_304) return res.writeHead(413).end();
          chunks.push(chunk);
        }
        const reply = await dispatcher.receive(JSON.parse(Buffer.concat(chunks).toString()));
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
      } catch { res.writeHead(400).end(); }
    });
    listener.on("upgrade", (req, socket, head) => {
      if (req.socket.remoteAddress !== phoneAddress || !runtime.upgrade(req, socket, head)) socket.destroy();
    });
    const fixture = await listen(listener, address);
    const result = await promisify(execFile)("adb", ["-s", serial, "shell", "am", "instrument", "-w",
      "-e", "fixture", fixture, "-e", "fixtureCredential", token, "-e", "expectedTransport", expected,
      "com.rabi.link.assistantacceptance.test/com.rabi.link.test.AgentEventsInstrumentation"],
      { timeout: 75_000, windowsHide: true }).catch(() => { throw new Error("Fixture instrumentation failed"); });
    const output = result.stdout.replaceAll(token, "[test credential]");
    console.log(expected, stages.join(" → "), output.trim());
    assert.match(output, /INSTRUMENTATION_CODE: -1/);
    assert.deepEqual(stages.filter(s => ["waiting", "subscribed", "running"].includes(s)), ["waiting", "subscribed", "running"]);
  } finally {
    for (const server of [listener, manager]) {
      server.close();
      server.closeAllConnections();
    }
    await runtime?.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

for (const expected of mode === "both" ? ["lan", "p2p"] : [mode]) await run(expected);
