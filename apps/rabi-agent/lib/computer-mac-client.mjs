import { EventEmitter } from "node:events";
import { spawn, execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../desktop/computer-mac.swift", import.meta.url));
const run = promisify(execFile);
const fault = (code, message, uncertain = false) => Object.assign(new Error(message), { code, uncertain });

const appName = "RabiRoute 远程控制";
const bundleId = "io.rabiroute.remote-control";
const icon = fileURLToPath(new URL("../desktop/rabi-agent.ico", import.meta.url));
const version = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

// Only replace our own installed bundle. Keep the previous version for rollback.
export async function prepareMacDesktop() {
  const digest = createHash("sha256").update(await fs.promises.readFile(source))
    .update(await fs.promises.readFile(icon)).update(version).digest("hex");
  const directory = path.join(os.homedir(), "Applications");
  const app = path.join(directory, appName + ".app");
  await fs.promises.mkdir(directory, { recursive: true });
  let previous;
  if (fs.existsSync(app)) {
    const info = path.join(app, "Contents/Info.plist");
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", info]);
    const installed = JSON.parse(stdout);
    if (installed.CFBundleIdentifier !== bundleId || !installed.RabiBuild) throw fault("COMPUTER_MAC_INSTALL", "请检查同名应用 " + app);
    await run("/usr/bin/codesign", ["--verify", "--strict", app]);
    if (installed.RabiBuild === digest) return app;
    previous = path.join(directory, "." + bundleId + "-" + randomUUID() + ".backup");
  }
  const staging = path.join(directory, "." + randomUUID() + ".app");
  const contents = path.join(staging, "Contents");
  await fs.promises.mkdir(path.join(contents, "MacOS"), { recursive: true, mode: 0o700 });
  try {
    await fs.promises.mkdir(path.join(contents, "Resources"));
    const arch = process.arch === "x64" ? "x86_64" : "arm64";
    await run("/usr/bin/xcrun", ["swiftc", "-swift-version", "5", "-target", arch + "-apple-macos14.0", source,
      "-o", path.join(contents, "MacOS/RabiRouteRemoteControl")], { timeout: 90000 });
    await run("/usr/bin/sips", ["-s", "format", "icns", icon, "--out", path.join(contents, "Resources/RabiRoute.icns")]);
    const info = path.join(contents, "Info.plist");
    await fs.promises.writeFile(info, JSON.stringify({
      CFBundleIdentifier: bundleId, CFBundleName: appName, CFBundleDisplayName: appName,
      CFBundleExecutable: "RabiRouteRemoteControl", CFBundlePackageType: "APPL", CFBundleIconFile: "RabiRoute.icns",
      CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: "14.0", LSUIElement: true,
      NSHighResolutionCapable: true, RabiBuild: digest, NSHumanReadableCopyright: "RabiRoute",
      NSScreenCaptureUsageDescription: "向你已连接的 RabiRoute 设备显示这台 Mac 的桌面。"
    }));
    await run("/usr/bin/plutil", ["-convert", "xml1", info]);
    await run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", bundleId, staging]);
    await run("/usr/bin/codesign", ["--verify", "--strict", staging]);
    if (previous) await fs.promises.rename(app, previous);
    try { await fs.promises.rename(staging, app); }
    catch (error) {
      if (previous) await fs.promises.rename(previous, app);
      throw error;
    }
    return app;
  } catch (error) {
    await fs.promises.rm(staging, { recursive: true, force: true });
    throw fault("COMPUTER_MAC_BUILD", "请检查 macOS 14 或更新版本和 Xcode 命令行工具。" + error.message);
  }
}

// Launch Services owns the privacy identity. One local, user-private socket per launch.
async function launch(app) {
  const directory = await fs.promises.mkdtemp("/tmp/rabi-desktop-");
  const endpoint = path.join(directory, "agent.sock");
  const server = createServer();
  let child;
  try {
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(fault("COMPUTER_MAC_START", "远程控制应用连接超时。")), 8000);
      const failed = error => { clearTimeout(timeout); reject(error); };
      server.once("error", failed);
      server.once("connection", socket => {
        clearTimeout(timeout);
        resolve({ child, socket });
      });
      server.listen(endpoint, () => {
        child = spawn("/usr/bin/open", ["-W", "-n", "-g", app, "--args", endpoint], { stdio: "ignore" });
        child.once("error", failed);
        child.once("close", () => failed(fault("COMPUTER_MAC_START", "远程控制应用已退出。")));
      });
    });
  } finally {
    server.close();
    await fs.promises.rmdir(directory);
  }
}

export class MacComputerClient extends EventEmitter {
  constructor({ children, prepare = prepareMacDesktop, open = launch }) {
    super();
    this.children = children;
    this.prepare = prepare;
    this.open = open;
    this.sequence = 0;
    this.pending = new Map();
    this.stopping = false;
    this.available = Number(os.release().split(".")[0]) >= 23 && fs.existsSync(source);
  }
  async start() {
    const executable = await this.prepare();
    if (this.stopping) throw fault("COMPUTER_STOPPED", "Mac desktop is closing.");
    const { child, socket } = await this.open(executable);
    this.socket = socket;
    this.child = child;
    this.children.add(child);
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    lines.on("line", line => {
      let reply;
      try { reply = JSON.parse(line); } catch { socket.end(); return; }
      if (reply.event === "control-ended") { this.emit(reply.event, reply); return; }
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      this.pending.delete(reply.id);
      clearTimeout(pending.timer);
      if (reply.error) pending.reject(fault(reply.code, reply.error));
      else pending.resolve(reply.result);
    });
    let issue;
    child.once("error", error => { issue = error; });
    socket.on("error", error => { issue = error; socket.end(); });
    this.closed = new Promise(resolve => child.once("close", () => {
      this.children.delete(child);
      this.child = this.starting = undefined;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(fault("COMPUTER_RESULT_UNCERTAIN", issue?.message ?? "Mac desktop worker exited.", true));
      }
      this.pending.clear();
      this.emit("closed");
      resolve();
    }));
    child.once("close", () => socket.destroy());
    socket.once("close", () => { if (this.child === child) child.kill(); });
    return socket;
  }
  async request(action, body = {}, options = {}) {
    if (action === "input.gamepad.close") return { state: "closed" };
    if (action === "settings.patch" && !this.child) return {};
    if (action === "control.end" && !this.child && !this.starting) return { state: "ended" };
    if (body.inputMode && body.inputMode !== "shared") throw fault("COMPUTER_UNSUPPORTED", "Mac 仅支持共享前台键鼠。");
    if (this.stopping) throw fault("COMPUTER_STOPPED", "Mac desktop is closing.");
    this.starting ??= this.start().catch(error => { this.starting = undefined; throw error; });
    const socket = await this.starting;
    if (!socket.writable || this.stopping) throw fault("COMPUTER_STOPPED", "Mac desktop is closing.");
    options.signal?.throwIfAborted();
    options.beforeSend?.();
    const id = ++this.sequence;
    const line = JSON.stringify({ id, action, body }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        socket.end();
        reject(fault("COMPUTER_RESULT_UNCERTAIN", "Mac desktop response timed out.", true));
      }, action === "input.execute" ? 35000 : 15000);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(line);
    });
  }
  async close() {
    this.stopping = true;
    await this.starting?.catch(() => {});
    const child = this.child;
    if (!child) return;
    this.socket.end();
    const timer = setTimeout(() => child.kill(), 5000);
    try { await this.closed; } finally { clearTimeout(timer); }
  }
}
