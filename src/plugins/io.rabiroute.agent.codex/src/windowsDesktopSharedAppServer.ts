import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, unlink, writeFile, rmdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { WebSocket } from "ws";

type SharedAppServerInput = {
  executable: string;
  desktopArgs: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  privateDirectory: string;
  verifyListener: (port: number, processId: number) => Promise<void>;
};

export function isDesktopAppServerCommand(args: readonly string[]): boolean {
  let index = 0;
  while (args[index] === "-c" || args[index] === "--config" || args[index]?.startsWith("--config=")) {
    index += args[index].startsWith("--config=") ? 1 : 2;
  }
  return args[index] === "app-server";
}

export function desktopAppServerArgs(args: readonly string[], tokenFile: string): string[] {
  if (!isDesktopAppServerCommand(args) || args.some(arg => arg === "--" || /^--ws-/.test(arg))) {
    throw new Error("Expected an ordinary Codex Desktop app-server launch.");
  }
  const retained = [...args];
  const listen = retained.findIndex(arg => arg === "--listen" || arg.startsWith("--listen="));
  if (listen >= 0) {
    const separateValue = retained[listen] === "--listen";
    const value = separateValue ? retained[listen + 1] : retained[listen].slice("--listen=".length);
    if (value !== "stdio://") throw new Error("Codex Desktop already selected another App Server transport.");
    retained.splice(listen, separateValue ? 2 : 1);
  }
  if (retained.includes("--stdio") || retained.some(arg => arg === "--listen" || arg.startsWith("--listen="))) {
    throw new Error("Codex Desktop passed conflicting App Server transport arguments.");
  }
  return [...retained, "--listen", "ws://127.0.0.1:0", "--ws-auth", "capability-token", "--ws-token-file", tokenFile];
}

function readListeningPort(child: ChildProcess): Promise<number> {
  const lines = createInterface({ input: child.stderr!, crlfDelay: Infinity });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("Codex App Server did not announce a loopback listener.")), 15_000);
    function finish(result: number | Error) {
      clearTimeout(timer);
      child.off("exit", exited);
      child.off("error", failed);
      lines.close();
      if (typeof result === "number") resolve(result);
      else reject(result);
    }
    function exited() { finish(new Error("Codex App Server exited before announcing its loopback listener.")); }
    function failed(error: Error) { finish(error); }
    child.once("exit", exited);
    child.once("error", failed);
    lines.on("line", line => {
      const port = Number(/^\s*listening on: ws:\/\/127\.0\.0\.1:(\d{1,5})\s*$/.exec(line)?.[1]);
      if (port > 0 && port <= 65535) finish(port);
    });
  });
}

/** Candidate launcher core shared by Desktop's stdio relay and the Rabi client. */
export async function startSharedDesktopAppServer(input: SharedAppServerInput) {
  if (![input.executable, input.cwd, input.privateDirectory].every(value => path.isAbsolute(value))) {
    throw new Error("Codex Desktop launcher requires absolute executable and state paths.");
  }
  const directory = await mkdtemp(path.join(input.privateDirectory, "app-server-"));
  const tokenPath = path.join(directory, "token");
  const token = randomBytes(32).toString("base64url");
  let child: ChildProcess | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit").catch(() => {});
    }
    await unlink(tokenPath).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  })();

  try {
    await writeFile(tokenPath, token, { flag: "wx", mode: 0o600 });
    child = spawn(input.executable, desktopAppServerArgs(input.desktopArgs, tokenPath), {
      cwd: input.cwd, env: input.env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
    });
    // Windows may reset the redirected stream when the App Server ends.
    child.stderr?.on("error", () => {});
    const port = await readListeningPort(child);
    child.stderr?.resume();
    const pid = child.pid!;
    const verify = async () => {
      if (closing || child!.exitCode !== null || child!.signalCode !== null) throw new Error("The original Codex App Server has exited.");
      await input.verifyListener(port, pid);
    };
    await verify();
    return {
      pid, port, credentialDirectory: directory, close,
      async connect() {
        await verify();
        const socket = new WebSocket(`ws://127.0.0.1:${port}`, {
          headers: { Authorization: `Bearer ${token}` }, followRedirects: false, handshakeTimeout: 5_000
        });
        try {
          await once(socket, "open");
          await verify();
          return socket;
        } catch (error) {
          socket.terminate();
          throw error;
        }
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}
