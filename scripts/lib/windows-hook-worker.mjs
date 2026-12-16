// One private, idle-expiring worker per installed command. No session data is cached.
import net from "node:net";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";

const [, , mode, entry, name, firstDeadline] = process.argv;
if (mode !== "--rabi-worker" || !/^rabi-hook-[0-9a-f-]+$/i.test(name)
    || path.dirname(path.resolve(entry)) !== path.dirname(fileURLToPath(import.meta.url))) throw new Error("Invalid Hook entry");
// A resident process must never pin the first project's directory.
process.chdir(os.homedir());
// Start accepting connections while the adapter loads. Its module is shared,
// but each command owns its own input, deadline and cancellation signal.
const adapter = import(pathToFileURL(entry).href);
const address = "\\\\.\\pipe\\" + name;
let idle;
function touch() {
  clearTimeout(idle);
  idle = setTimeout(() => server.close(), 900_000);
}
async function reply(text, deadlineMs, socket) {
  const until = Math.min(deadlineMs, Date.now() + 340);
  if (!Number.isFinite(until) || until <= Date.now()) return null;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  socket?.once("close", cancel);
  let timer, dispatched = false;
  try {
    const event = JSON.parse(text);
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => { cancel(); resolve(null); }, until - Date.now());
    });
    const response = adapter.then(({ processEvent }) => {
      // Timers can run late under load, so check again at the dispatch point.
      if (controller.signal.aborted || Date.now() >= until) return null;
      dispatched = true;
      return processEvent(event, controller.signal);
    });
    // Also release the connection if a dependency ignores cancellation.
    const result = await Promise.race([response, deadline]);
    return dispatched ? JSON.stringify(result ?? {}) : null;
  } catch { return "{}"; }
  finally {
    clearTimeout(timer);
    socket?.off("close", cancel);
  }
}
const server = net.createServer({ allowHalfOpen: true }, socket => {
  touch();
  socket.on("error", () => socket.destroy());
  socket.setTimeout(1500, () => socket.destroy());
  const parts = [];
  let total = 0, reading = true;
  socket.on("data", chunk => {
    if (!reading) return;
    total += chunk.length;
    if (total > 16 * 1024 * 1024) return socket.destroy();
    parts.push(chunk);
    if (chunk.at(-1) !== 0) return;
    reading = false;
    const frame = Buffer.concat(parts);
    parts.length = 0;
    const header = frame.indexOf(10);
    if (header < 1) return socket.destroy();
    const expires = Number(frame.toString("ascii", 0, header));
    void reply(frame.toString("utf8", header + 1, frame.length - 1), expires, socket).then(result => {
      if (result === null) return socket.destroy();
      if (!socket.destroyed) socket.end(result + "\n", () => socket.destroy());
    });
  });
});
server.maxConnections = 32;
server.on("error", () => clearTimeout(idle)); // A concurrent cold start may have won.
server.listen(address, touch);

// Cold start owns only its original stdin, never replay an uncertain request.
await adapter;
process.stdout.on("error", () => {});
try {
  const parts = [];
  for await (const chunk of process.stdin) parts.push(chunk);
  const result = await reply(Buffer.concat(parts).toString("utf8"), Number(firstDeadline));
  process.stdout.end(result === null ? "" : result + "\n");
} catch { /* Parent already returned. */ }
