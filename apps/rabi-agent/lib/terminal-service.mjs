import { TERMINAL_LIMITS } from "./interactive-protocol.mjs";
import fs from "node:fs";
import { TerminalHistory } from "./terminal-history.mjs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const terminalId = value => {
  if (typeof value !== "string" || !new RegExp(TERMINAL_LIMITS.idPattern).test(value)) throw new Error("Invalid terminal ID.");
  return value;
};
function commandOptions({ command, mode, shell }) {
  if (command === undefined && mode === undefined) return {}; // Existing interactive clients.
  mode ??= "background";
  if (!["background", "resident", "detached"].includes(mode)) throw new Error("Unsupported command mode.");
  if (typeof command !== "string" || !command.trim() || command.includes("\0") ||
      Buffer.byteLength(command) > TERMINAL_LIMITS.inputBytes) throw new Error("A nonempty command of at most 16 KiB is required.");
  if (shell === "cmd" && (command.length > 8000 || /[\r\n]/.test(command))) throw new Error("Use a single CMD line of at most 8000 characters.");
  if (shell === "powershell" && command.length > (mode === "detached" ? 2900 : 12000)) throw new Error("PowerShell command exceeds the Windows command line limit.");
  return { mode, commandHash: createHash("sha256").update(JSON.stringify([mode, command])).digest("hex") };
}

function terminalEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RABI_|RABIROUTE_|CODEX_)/i.test(key)));
}

function shellArguments(shell, command) {
  if (shell === "cmd") return ["/D", "/S", "/C", '"' + command + '"'];
  if (shell === "powershell") return ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")];
  return ["-c", command];
}

export class TerminalService {
  constructor({ emit, timeout = (_key, fallback) => fallback, defaultCwd = os.homedir(), onChange = () => undefined, historyDirectory }) {
    this.timeout = timeout;
    this.emit = emit; this.defaultCwd = defaultCwd; this.onChange = onChange;
    this.sessions = new Map(); this.stopped = false;
    this.history = new TerminalHistory(historyDirectory);
    this.openAdmission = Promise.resolve(); this.pendingOpens = 0;
    this.historyDiagnostics = [];
  }
  get hostPid() { return this.windowsHost?.child.pid; }
  get activeCount() { return [...this.sessions.values()].filter(item => item.state !== "exited").length; }
  get shells() { return process.platform === "win32" ? ["cmd", "powershell"] : ["zsh", "bash", "sh"].filter(shell => fs.existsSync(`/bin/${shell}`)); }
  snapshot(item) {
    return { terminalId: item.id, shell: item.shell, cwd: item.cwd, state: item.state, pid: item.pid,
      createdAt: item.createdAt, nextInputSequence: item.nextInputSequence, exitCode: item.exitCode };
  }
  async execute(input) {
    if (this.stopped) throw new Error("The main program is stopping.");
    if (input.action === "list") return { shells: this.shells, sessions: [...this.sessions.values()].map(item => this.snapshot(item)) };
    const id = terminalId(input.terminalId);
    if (input.action === "open") {
      this.pendingOpens++;
      const admission = this.openAdmission.then(() => this.admitOpen(id, input));
      this.openAdmission = admission.then(() => undefined, () => undefined);
      let admitted;
      try { admitted = await admission; }
      catch (error) {
        // Admission is before native start. Once a session has been reserved,
        // preserve uncertainty instead of claiming that nothing happened.
        if (!this.sessions.has(id)) error.code = "TERMINAL_OPEN_NOT_STARTED";
        throw error;
      } finally {
        this.pendingOpens--;
        // A detached exit can publish while admission still holds the last busy count.
        if (!this.pendingOpens && !this.activeCount) this.onChange();
      }
      if (admitted.archived) {
        if (admitted.archived.startError) throw new Error(admitted.archived.startError);
        return admitted.archived.terminal;
      }
      await admitted.item.ready; return this.snapshot(admitted.item);
    }
    let item = this.sessions.get(id);
    if (!item) {
      const archived = await this.history.read(id);
      if (archived && ["get", "close"].includes(input.action)) return archived.terminal;
      if (archived) throw new Error("Terminal is not running.");
    }
    if (!item) throw new Error("Terminal not found; query the current session list.");
    if (input.action === "get") return this.snapshot(item);
    if (input.action === "close") { await this.close(item); return this.snapshot(item); }
    if (item.state !== "running") throw new Error("Terminal is not running.");
    if (input.action === "input") {
      if (!Number.isSafeInteger(input.sequence) || input.sequence < 1 || typeof input.data !== "string" || Buffer.byteLength(input.data) > TERMINAL_LIMITS.inputBytes) throw new Error("Input requires a sequence and at most 16 KiB of text.");
      const digest = createHash("sha256").update(input.data).digest("hex");
      if (input.sequence < item.nextInputSequence) {
        if (item.inputs.get(input.sequence) !== digest) throw new Error("Input receipt expired or conflicts; do not replay it.");
        return this.snapshot(item);
      }
      if (input.sequence !== item.nextInputSequence) throw new Error("Input sequence mismatch; query the terminal before continuing.");
      this.write(item, { action: "input", data: input.data });
      item.inputs.set(input.sequence, digest); item.nextInputSequence++;
      if (item.inputs.size > TERMINAL_LIMITS.inputReceipts) item.inputs.delete(item.inputs.keys().next().value);
      return this.snapshot(item);
    }
    if (input.action === "resize") {
      if (!Number.isInteger(input.cols) || !Number.isInteger(input.rows) || input.cols < TERMINAL_LIMITS.minCols || input.cols > TERMINAL_LIMITS.maxCols || input.rows < TERMINAL_LIMITS.minRows || input.rows > TERMINAL_LIMITS.maxRows) throw new Error("Invalid terminal dimensions.");
      this.write(item, { action: "resize", cols: input.cols, rows: input.rows });
      return this.snapshot(item);
    }
    throw new Error("Unsupported terminal operation.");
  }
  async admitOpen(id, input) {
      if (this.stopped) throw new Error("The main program is stopping.");
      if (!this.shells.includes(input.shell)) throw new Error("Choose a shell advertised by this computer.");
      const options = commandOptions(input);
      const cwd = input.cwd || this.defaultCwd;
      if (typeof cwd !== "string" || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error("Working directory must be an existing absolute directory on the remote computer.");
      const canonical = fs.realpathSync(cwd);
      let item = this.sessions.get(id);
      const archived = item ? undefined : await this.history.read(id);
      if (archived) {
        if (archived.commandHash !== options.commandHash || archived.terminal.shell !== input.shell || archived.terminal.cwd !== canonical) throw new Error("Terminal identity conflict; the existing session is unchanged.");
        return { archived };
      }
      if (item) {
        if (item.commandHash !== options.commandHash || item.shell !== input.shell || item.cwd !== canonical) throw new Error("Terminal identity conflict; the existing session is unchanged.");
        return { item };
      }
      if (this.sessions.size >= TERMINAL_LIMITS.retainedSessions) {
        // Archive confirmed history opportunistically; never evict a live owner.
        // One damaged/conflicting receipt must not poison every independent
        // completed session; failed original records remain queryable.
        for (const candidate of this.sessions.values()) {
          if (candidate.state !== "exited") continue;
          try {
            await this.history.save(this.receipt(candidate));
            this.sessions.delete(candidate.id); break;
          } catch (error) {
            this.historyDiagnostics.push({ terminalId: candidate.id, code: String(error.code || error.name || "ARCHIVE_FAILED").slice(0, 64) });
            if (this.historyDiagnostics.length > 8) this.historyDiagnostics.shift();
            // Keep the failed original receipt in memory; other terminals remain usable.
          }
        }
      }
      if (this.stopped) throw new Error("The main program is stopping.");
      item = { id, ...options, shell: input.shell, cwd: canonical, state: "starting", createdAt: new Date().toISOString(), nextInputSequence: 1, inputs: new Map() };
      this.sessions.set(id, item);
      if (item.mode === "detached") {
        item.ready = this.launchDetached(item, input.command);
        await item.ready;
      } else this.start(item, input.command);
      return { item };
  }
  async launchDetached(item, command) {
    const windows = process.platform === "win32";
    const executable = windows ? path.join(process.env.SystemRoot, "System32/cmd.exe") : "/bin/" + item.shell;
    let args = shellArguments(item.shell, command);
    if (item.shell === "powershell") {
      // Windows PowerShell can exit before executing its script when it has
      // no console. A detached CMD supplies the console and waits for it.
      const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
      args = shellArguments("cmd", '"' + powershell + '" ' + args.join(" "));
    }
    try {
      const child = spawn(executable, args, { cwd: item.cwd, env: terminalEnvironment(),
        detached: true, windowsHide: true, windowsVerbatimArguments: windows, stdio: "ignore" });
      await new Promise((resolve, reject) => { child.once("error", reject); child.once("spawn", resolve); });
      child.unref();
      item.pid = child.pid;
      item.exitCode = null; // The launch channel ends here. The application is independent.
    } catch {
      item.startError = "Detached command could not start.";
      throw new Error(item.startError);
    } finally {
      item.state = "exited";
      this.emit({ terminalId: item.id, type: "exit", exitCode: item.exitCode ?? null });
      this.onChange();
    }
    if (this.history.directory) await this.history.save(this.receipt(item));
  }
  receipt(item) {
    return { schemaVersion: 1, terminal: this.snapshot(item), inputs: [...item.inputs],
      ...(item.commandHash ? { commandHash: item.commandHash } : {}),
      ...(item.startError ? { startError: item.startError } : {}) };
  }
  write(item, value) {
    const stream = item.child?.stdin;
    const frame = JSON.stringify(item.shared ? { terminalId: item.id, ...value } : value) + "\n";
    if (!stream?.writable || stream.writableLength > TERMINAL_LIMITS.inputQueueBytes ||
        item.queuedBytes > TERMINAL_LIMITS.inputQueueBytes) {
      throw new Error("Terminal input is unavailable or backpressured; query before continuing.");
    }
    stream.write(frame);
    if (item.shared && value.action !== "open") {
      const size = Buffer.byteLength(frame);
      item.queuedBytes += size;
      item.queued.push(size);
    }
  }
  createHost(windows) {
    const script = fileURLToPath(new URL(windows ? "../terminal/host.ps1" : "../terminal/posix-host.mjs", import.meta.url));
    const native = fileURLToPath(new URL("../dist/native/RabiAgent.Terminal.exe", import.meta.url));
    const nativeAvailable = windows && fs.existsSync(native);
    // Old signed releases use their existing PS host until the enrollment
    // minimum signed release requires native executable assets.
    const executable = nativeAvailable ? native : windows ? path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe") : process.execPath;
    const child = spawn(executable, nativeAvailable ? [] : windows ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script] : [script], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...terminalEnvironment(), RABI_TERMINAL_FORCE_CLOSE_MS: String(this.timeout("agent.terminal.forceClose",500)), RABI_TERMINAL_PROCESS_SCAN_MS: String(this.timeout("agent.terminal.processScan",2000)), RABI_TERMINAL_NATIVE_STOP_MS: String(this.timeout("agent.terminal.nativeStop",5000)) }
    });
    const host = { child, items: new Map() };
    child.stdout.setEncoding("utf8");
    child.stderr.resume();
    child.stdin.on("error", () => child.kill());
    let buffer = "";
    child.stdout.on("data", data => {
      buffer += data;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        const item = windows ? host.items.get(event.terminalId) : host.items.values().next().value;
        item?.receive(event);
      }
      if (buffer.length > 131072) child.kill();
    });
    child.once("error", () => {
      for (const item of host.items.values()) item.fail(new Error("Native terminal host could not start."));
    });
    child.once("close", code => {
      if (this.windowsHost === host) this.windowsHost = undefined;
      for (const item of host.items.values()) item.finish(code);
    });
    return host;
  }
  start(item, command) {
    const windows = process.platform === "win32";
    const host = windows ? this.windowsHost ??= this.createHost(true) : this.createHost(false);
    const { child } = host;
    host.items.set(item.id, item);
    item.child = child;
    item.shared = windows;
    item.queuedBytes = 0;
    item.queued = [];
    let resolveReady;
    item.ready = new Promise((resolve, reject) => {
      let settled = false;
      resolveReady = () => { if (!settled) { settled = true; resolve(); } };
      item.fail = error => { if (!settled) { settled = true; item.startError = error.message; reject(error); } };
    });
    const deadline = setTimeout(() => {
      item.fail(new Error("Native terminal startup timed out."));
      void this.close(item).catch(() => {}); // A later exit receipt still completes item.closed.
    }, this.timeout("agent.terminal.start", 30000));
    const publish = event => this.emit({ terminalId: item.id, ...event });
    item.closed = new Promise(resolve => {
      item.finish = code => {
        host.items.delete(item.id);
        clearTimeout(deadline);
        item.fail(new Error("Native terminal startup failed."));
        item.state = "exited";
        item.exitCode ??= code;
        item.queued = [];
        publish({ type: "exit", exitCode: item.exitCode });
        this.onChange();
        resolve();
      };
    });
    item.receive = event => {
      if (event.type === "ready" && item.state === "starting") {
        item.state = "running"; item.pid = event.pid;
        clearTimeout(deadline); resolveReady(); this.onChange();
      }
      if (event.type === "consumed") item.queuedBytes -= item.queued.shift() ?? 0;
      if (event.type === "error") {
        item.fail(new Error(event.message || "Terminal host failed."));
        if (!windows) child.stdin.end();
      }
      if (event.type === "output" && typeof event.data === "string") {
        publish({ type: "output", data: event.data.slice(0, TERMINAL_LIMITS.eventCodeUnits) });
      }
      if (event.type === "exit") {
        item.exitCode = event.code;
        if (windows && host.items.size > 1) item.finish(event.code);
        else {
          // Keep the final session until the host really exits. A new open gets a fresh pipe.
          if (this.windowsHost === host) this.windowsHost = undefined;
          child.stdin.end();
        }
      }
    };
    try { this.write(item, { action: "open", shell: item.shell, cwd: item.cwd,
      ...(command ? { mode: item.mode, args: windows ? shellArguments(item.shell, command).join(" ") : shellArguments(item.shell, command) } : {}) }); }
    catch (error) {
      item.fail(error);
      if (host.items.size > 1) item.finish(1);
      else child.kill();
    }
  }
  close(item) {
    if (item.state === "exited") return;
    if (item.mode === "detached") return item.ready;
    if (item.closePromise) return item.closePromise;
    item.state = "closing"; this.onChange();
    item.closePromise = (async () => {
      const { child } = item;
      if (item.shared) {
        if (child.stdin.writable) child.stdin.write(JSON.stringify({ terminalId: item.id, action: "close" }) + "\n");
      } else child.stdin.end();
      let deadline;
      try {
        await Promise.race([item.closed, new Promise((_, reject) => {
          deadline = setTimeout(() => {
            const host = this.windowsHost;
            if (host?.child === child && [...host.items.values()].some(other => other.state !== "closing")) {
              reject(new Error("Terminal exit remains unconfirmed; other shells are still running."));
            } else child.kill();
          }, this.timeout("agent.terminal.stop", 3000));
        })]);
      } finally { clearTimeout(deadline); item.closePromise = undefined; }
    })();
    return item.closePromise;
  }
  closeAll() { return Promise.all([...this.sessions.values()].map(item => this.close(item))); }
  stop() {
    this.stopped = true;
    this.stopPromise ??= (async () => {
      // Admission may own an archive write before any native child exists.
      // Join it before declaring this owner stopped or closing its children.
      await this.openAdmission;
      await this.closeAll();
    })();
    return this.stopPromise;
  }
}
