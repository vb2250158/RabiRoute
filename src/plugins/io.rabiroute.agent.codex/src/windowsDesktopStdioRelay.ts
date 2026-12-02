import { createInterface } from "node:readline";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWebSocketStream, type WebSocket } from "ws";

/** Keep Desktop's private stdio protocol on its own App Server connection. */
export async function relayDesktopStdio(socket: WebSocket, input: Readable, output: Writable,
  observe?: { desktop?: (line: string) => void | Promise<void>; server?: (line: string) => void | Promise<void> }): Promise<void> {
  const desktopLines = createInterface({ input, crlfDelay: Infinity });
  // Object mode preserves the WebSocket message boundary when multiple server
  // notifications arrive before Desktop reads its next stdio chunk.
  const connection = createWebSocketStream(socket, { readableObjectMode: true, decodeStrings: false });
  const send = pipeline(Readable.from(desktopLines), async function* (lines: AsyncIterable<string>) {
    for await (const line of lines) {
      await observe?.desktop?.(line);
      yield line;
    }
  }, connection);
  const receive = pipeline(connection, async function* (frames: AsyncIterable<string | Buffer>) {
    for await (const frame of frames) {
      if (typeof frame !== "string") throw new Error("Codex App Server must send text frames to Desktop.");
      yield `${frame}\n`;
      await observe?.server?.(frame);
    }
  }, output, { end: false });

  try {
    await Promise.race([send, receive]);
  } finally {
    desktopLines.close();
    connection.destroy();
    await Promise.allSettled([send, receive]);
  }
}
