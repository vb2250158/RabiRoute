import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { relayDesktopStdio } from "./windowsDesktopStdioRelay.js";

test("relays Desktop requests, server requests and notifications with their original JSON-RPC identities", async t => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const connected = once(server, "connection");
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const opened = once(socket, "open");
  const [peer] = await connected as [WebSocket];
  t.after(() => { socket.terminate(); peer.terminate(); });
  await opened;

  const desktopInput = new PassThrough();
  const desktopOutput = new PassThrough();
  const desktopLines = createInterface({ input: desktopOutput, crlfDelay: Infinity });
  t.after(() => desktopLines.close());
  const messages: string[] = [];
  peer.on("message", body => messages.push(body.toString()));
  const relay = relayDesktopStdio(socket, desktopInput, desktopOutput);

  desktopInput.write('{"id":"desktop-request","method":"thread/read",');
  const requestReceived = once(peer, "message");
  desktopInput.write('"params":{"threadId":"fixture"}}\r\n');
  const [, requestWasBinary] = await requestReceived;
  assert.equal(requestWasBinary, false);
  assert.equal(messages[0], '{"id":"desktop-request","method":"thread/read","params":{"threadId":"fixture"}}');

  const response = '{"id":"desktop-request","result":{"threadId":"fixture"}}';
  const notification = '{"method":"turn/started","params":{"threadId":"fixture","turnId":"active"}}';
  const approval = '{"id":"approval","method":"item/commandExecution/requestApproval","params":{"threadId":"fixture"}}';
  const received: string[] = [];
  const desktopRead = new Promise<void>(resolve => {
    desktopLines.on("line", line => {
      received.push(line);
      if (received.length === 3) resolve();
    });
  });
  peer.send(response);
  peer.send(notification);
  peer.send(approval);
  await desktopRead;
  assert.deepEqual(received, [response, notification, approval]);

  const approvalReceived = once(peer, "message");
  const reply = '{"id":"approval","result":{"decision":"decline"}}';
  desktopInput.write(reply + "\n");
  const [, approvalWasBinary] = await approvalReceived;
  assert.equal(approvalWasBinary, false);
  assert.equal(messages[1], reply);

  // The server may stop independently while Desktop's stdin is still open.
  peer.close();
  await relay;
  assert.equal(desktopOutput.writableEnded, false);
});
