// One private, idle-expiring worker per installed command. No session data is cached.
import net from "node:net";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";

const [, , mode, entry, name] = process.argv;
if (mode !== "--rabi-worker" || !/^rabi-hook-[0-9a-f-]+$/i.test(name)
    || path.dirname(path.resolve(entry)) !== path.dirname(fileURLToPath(import.meta.url))) throw new Error("Invalid Hook entry");
// A resident process must never pin the first project's directory.
process.chdir(os.homedir());
const { processEvent } = await import(pathToFileURL(entry).href);
const address = "\\\\.\\pipe\\" + name;
let idle;
function touch() {
  clearTimeout(idle);
  idle = setTimeout(() => server.close(), 900_000);
}
async function reply(text) {
  try {
    const event = JSON.parse(text);
    const signal = AbortSignal.timeout(340);
    return JSON.stringify(await processEvent(event, signal) ?? {});
  } catch { return "{}"; }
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
    void reply(Buffer.concat(parts).subarray(0, -1).toString("utf8")).then(result => socket.end(result + "\n", () => socket.destroy()));
  });
});
server.maxConnections = 32;
server.on("error", () => clearTimeout(idle)); // A concurrent cold start may have won.
server.listen(address, touch);

// Cold start owns only its original stdin, never replay an uncertain request.
process.stdout.on("error", () => {});
try {
  const parts = [];
  for await (const chunk of process.stdin) parts.push(chunk);
  const result = await reply(Buffer.concat(parts).toString("utf8"));
  process.stdout.end(result + "\n");
} catch { /* Parent already returned. */ }
