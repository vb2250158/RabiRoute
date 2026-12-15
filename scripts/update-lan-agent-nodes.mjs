import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { discoverManagerIdentity } from "./lib/discover-manager-url.mjs";

const publication = /^[a-f0-9]{64}$/;
const version = /^\d+\.\d+\.\d+$/;
// The PowerShell script used to inspect the console must fit in one terminal input (16 KiB).
const idleProbeBatchSize = 8;
const cleanOutput = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
const terminalRoute = id => "/api/lan-agent/instances/" + encodeURIComponent(id) + "/terminals";

export function loadReceipt(filename) {
  const receipt = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (receipt.schemaVersion !== 1 || !version.test(receipt.version) || !publication.test(receipt.digest)
    || !receipt.managerGuid || !Array.isArray(receipt.nodes)) throw new Error("Invalid node maintenance receipt.");
  return receipt;
}

export function saveReceipt(filename, receipt) {
  const temporary = filename + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, filename);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

export async function openManager(expectedGuid) {
  const discovered = await discoverManagerIdentity({ timeoutMs: 22000 });
  const origin = new URL(discovered.managerBaseUrl);
  const api = async (route, body, timeout = 25000) => {
    const response = await fetch(new URL(route, origin), {
      method: body === undefined ? "GET" : "POST",
      headers: { connection: "close", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout)
    });
    const json = await response.json();
    if (!response.ok || (json.code !== undefined && json.code !== 0)) {
      throw new Error(json.message ?? ("Manager HTTP " + response.status));
    }
    if (json.applicationGenerationId && json.applicationGenerationId !== discovered.applicationGenerationId) {
      throw new Error("Manager generation changed during the request.");
    }
    return json.data ?? json.result ?? json;
  };
  const meta = await api("/meta");
  if (!meta.health?.live || !["healthy", "degraded"].includes(meta.health.state)
    || meta.applicationGenerationId !== discovered.applicationGenerationId
    || meta.managerInstanceId !== discovered.managerInstanceId) throw new Error("Discovered Manager identity is not ready.");
  const identity = await api("/.well-known/rabiroute-manager");
  if (!identity.guid || identity.applicationGenerationId !== discovered.applicationGenerationId
    || identity.managerInstanceId !== discovered.managerInstanceId
    || expectedGuid && expectedGuid !== identity.guid) throw new Error("Manager stable identity differs from the receipt.");
  return { api, guid: identity.guid };
}

export async function readNodes(api) {
  return (await api("/api/lan-agent/nodes")).nodes;
}

export function activeTerminals(api, nodeId) {
  return api(terminalRoute(nodeId)).then(value => value.sessions.filter(session => session.state !== "exited"));
}

async function promptIsIdle(api, route, session) {
  const replay = await api(route + "/" + encodeURIComponent(session.terminalId) + "?after=0");
  const events = replay.outputEvents ?? [];
  const tail = cleanOutput(events.slice(-6).map(event => event.data ?? "").join("")).trimEnd().split(/[\r\n]/).at(-1)?.trim();
  if (!tail || !events.length || replay.terminal?.nextInputSequence !== session.nextInputSequence) return false;
  if (session.shell === "powershell") return /^PS [^<>]+>$/i.test(tail);
  return session.shell === "cmd" && /^[a-z]:[^<>]+>$/i.test(tail);
}

const consolePromptReader = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
public static class RabiMaintenanceConsole {
    [StructLayout(LayoutKind.Sequential)] struct Coord { public short X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public short L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct BufferInfo {
        public Coord Size, Cursor; public short Attributes; public Rect Window; public Coord MaximumWindow;
    }
    [DllImport("kernel32")] static extern bool FreeConsole();
    [DllImport("kernel32")] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string file, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32")] static extern bool GetConsoleScreenBufferInfo(IntPtr handle, out BufferInfo info);
    [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool ReadConsoleOutputCharacter(IntPtr handle, [Out] char[] content, uint length, Coord start, out uint read);
    public static bool AtPrompt(uint pid, string shell) {
        FreeConsole();
        if (!AttachConsole(pid)) return false;
        IntPtr handle = new IntPtr(-1);
        try {
            handle = CreateFile("CONOUT$", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            BufferInfo info;
            if (handle == new IntPtr(-1) || !GetConsoleScreenBufferInfo(handle, out info) || info.Size.X <= 0) return false;
            // ConPTY wraps the default workspace across rows. Only join full
            // preceding rows, and require the complete prompt at the cursor.
            string prompt = "";
            for (int y = info.Cursor.Y; y >= 0 && prompt.Length < 32768; y--) {
                int width = y == info.Cursor.Y ? info.Cursor.X : info.Size.X;
                if (width == 0) continue;
                // ReadConsoleOutputCharacter returns a count, not a null-terminated string.
                var line = new char[width];
                uint read;
                if (!ReadConsoleOutputCharacter(handle, line, (uint)width, new Coord { Y = (short)y }, out read) || read != width) return false;
                if (y != info.Cursor.Y && Char.IsWhiteSpace(line[width - 1])) return false;
                prompt = new string(line) + prompt;
                string value = prompt.TrimEnd();
                if (!value.EndsWith(">") || value.Substring(0, value.Length - 1).IndexOfAny(new char[] {'<','>'}) >= 0) return false;
                if (Regex.IsMatch(value, shell == "cmd" ? @"^[a-z]:\\[^<>]*>$" : @"^PS [a-z]:\\[^<>]*>$", RegexOptions.IgnoreCase)) return true;
            }
            return false;
        } finally {
            if (handle != new IntPtr(-1)) CloseHandle(handle);
            FreeConsole();
        }
    }
}`;

async function idleTerminals(api, route, sessions, promptChecks, markProbe) {
  const pids = sessions.map(session => session.pid).filter(pid => Number.isInteger(pid) && pid > 0);
  if (pids.length !== sessions.length) return new Set();
  const terminalId = randomUUID();
  const marker = "RABI_IDLE_" + randomUUID().replaceAll("-", "");
  markProbe(terminalId);
  try {
    await api(route, { action: "open", terminalId, shell: "powershell" });
    const replayConfirmed = sessions.filter((_, index) => promptChecks[index]).map(session => session.pid);
    let script = "$owners=@(" + pids.join(",") + "); $all=@(Get-CimInstance Win32_Process -ErrorAction Stop); " +
      "$idle=@($owners|Where-Object { $owner=$_; ($all.ProcessId -contains $owner) -and " +
      "!($all|Where-Object { $_.ParentProcessId -eq $owner -and $_.Name -notin 'conhost.exe','OpenConsole.exe' }) }); ";
    script += "$confirmed=@($idle|Where-Object { @(" + replayConfirmed.join(",") + ") -contains $_ }); ";
    if (replayConfirmed.length !== sessions.length) {
      const readChecks = sessions.filter((_, index) => !promptChecks[index]).map(session =>
        "if ([RabiMaintenanceConsole]::AtPrompt(" + session.pid + ",'" + session.shell + "')) { Write-Output " + session.pid + " }");
      const source = "$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'\r\n" + consolePromptReader +
        "\r\n'@\r\n" + readChecks.join("\r\n");
      // Keep the interactive line below the Windows console input limit.
      const encoded = Buffer.from(source, "utf8").toString("base64");
      script += "$ps=Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'; " +
        "$src=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "')); " +
        "$rendered=@(& $ps -NoProfile -NonInteractive -EncodedCommand ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($src)))); " +
        "$confirmed+=@($idle|Where-Object { $rendered -contains [string]$_ }); ";
    }
    script += "Write-Output ('" + marker.slice(0, 9) + "'+'" + marker.slice(9) + ":'+($confirmed -join ',')+':END');";
    await api(route, { action: "input", terminalId, sequence: 1, data: script + "\r" });
    let after = 0, output = "";
    for (let attempt = 0; attempt < 8; attempt++) {
      const replay = await api(route + "/" + terminalId + "?after=" + after + "&waitMs=2000");
      after = replay.nextOutputSequence;
      output += (replay.outputEvents ?? []).map(event => event.data ?? "").join("");
      const match = cleanOutput(output).match(new RegExp(marker + ":([0-9,]*):END"));
      if (match) return new Set(match[1].split(",").filter(Boolean).map(Number));
      await delay(250);
    }
    return new Set();
  } finally {
    const closed = await api(route, { action: "close", terminalId });
    if (closed.state !== "exited") throw new Error("Maintenance probe terminal has not exited.");
    markProbe(null);
  }
}

export async function restoreTerminals(api, node, save) {
  const route = terminalRoute(node.nodeId);
  if (node.probeId) {
    const probe = await api(route, { action: "get", terminalId: node.probeId }).catch(() => null);
    if (probe && probe.state !== "exited") await api(route, { action: "close", terminalId: node.probeId });
    node.probeId = null;
    save();
  }
  const active = await activeTerminals(api, node.nodeId);
  for (const terminal of node.terminals ?? []) {
    if (terminal.restored) continue;
    const original = active.find(session => session.terminalId === terminal.originalId);
    if (original) continue;
    if (!terminal.closed) {
      const previous = await api(route, { action: "get", terminalId: terminal.originalId }).catch(() => null);
      if (previous?.state !== "exited") continue;
    }
    const replacement = active.find(session => session.terminalId === terminal.replacementId);
    const result = replacement ?? await api(route, { action: "open", terminalId: terminal.replacementId,
      shell: terminal.shell, cwd: terminal.cwd });
    if (result.state !== "running") throw new Error("Replacement terminal has not reached its shell prompt.");
    terminal.restored = true;
    save();
  }
}

async function requestSwitch(api, node, receipt, save, closeOpenTerminals) {
  const route = terminalRoute(node.nodeId);
  const current = await activeTerminals(api, node.nodeId);
  if (!closeOpenTerminals && current.length && !node.platform.startsWith("win32")) {
    node.state = "waiting-for-existing-terminals";
    save();
    return;
  }
  if (current.length && !closeOpenTerminals) {
    if (current.some(session => !["powershell", "cmd"].includes(session.shell))) {
      node.state = "waiting-for-existing-terminals";
      node.openTerminals = current.length;
      save();
      return;
    }
    for (let start = 0; start < current.length; start += idleProbeBatchSize) {
      const batch = current.slice(start, start + idleProbeBatchSize);
      const prompts = await Promise.all(batch.map(session => promptIsIdle(api, route, session)));
      const idle = await idleTerminals(api, route, batch, prompts, id => { node.probeId = id; save(); });
      if (batch.some(session => !idle.has(session.pid))) {
        node.state = "waiting-for-idle-confirmation";
        node.openTerminals = current.length;
        save();
        return;
      }
    }
    const refreshed = await activeTerminals(api, node.nodeId);
    const unchanged = refreshed.length === current.length && current.every(previous => refreshed.some(session =>
      session.terminalId === previous.terminalId && session.pid === previous.pid
      && session.nextInputSequence === previous.nextInputSequence));
    if (!unchanged) {
      node.state = "waiting-for-terminal-change";
      save();
      return;
    }
  }
  for (const session of current) {
    const latest = await api(route, { action: "get", terminalId: session.terminalId });
    if (latest.state === "exited") continue;
    if (latest.state !== "running" || latest.pid !== session.pid ||
      !closeOpenTerminals && latest.nextInputSequence !== session.nextInputSequence) {
      throw new Error("Terminal changed before restart.");
    }
    const terminal = { originalId: session.terminalId, replacementId: randomUUID(), shell: session.shell, cwd: session.cwd };
    node.terminals.push(terminal);
    save();
    const closed = await api(route, { action: "close", terminalId: session.terminalId });
    if (closed.state !== "exited") throw new Error("An existing terminal has not exited.");
    terminal.closed = true;
    save();
  }
  const latest = (await readNodes(api)).find(item => item.nodeId === node.nodeId);
  if (!latest?.connected || latest.releaseDigest !== receipt.digest) throw new Error("Node registration or signed selection changed before restart.");
  node.state = "requesting";
  node.requestedAt = new Date().toISOString();
  save();
  const result = await api("/api/lan-agent/nodes/" + encodeURIComponent(node.nodeId) + "/update", { version: receipt.version });
  node.state = result.updateState;
  node.lastUpdateAt = result.lastUpdateAt;
  save();
}

async function main() {
  const [filename, targetVersion, digest, ...options] = process.argv.slice(2);
  const closeOpenTerminals = options.includes("--close-open-terminals");
  const requestedIds = options.filter(arg => arg !== "--close-open-terminals");
  if (!filename || !version.test(targetVersion) || !publication.test(digest)) {
    throw new Error("Usage: node scripts/update-lan-agent-nodes.mjs <receipt.json> <version> <assigned-release-digest> [node-id ...] [--close-open-terminals]");
  }
  const target = path.resolve(filename);
  const previous = fs.existsSync(target) ? loadReceipt(target) : null;
  if (previous && (previous.version !== targetVersion || previous.digest !== digest)) throw new Error("The receipt belongs to another release.");
  const { api, guid } = await openManager(previous?.managerGuid);
  const nodes = await readNodes(api);
  const receipt = previous ?? { schemaVersion: 1, managerGuid: guid, version: targetVersion, digest,
    nodes: nodes.filter(node => node.releaseDigest === digest).map(node => ({ nodeId: node.nodeId, name: node.name,
      platform: node.platform, originalVersion: node.version, terminals: [] })) };
  if (!receipt.nodes.length) throw new Error("No registered nodes have this signed release assigned.");
  if (requestedIds.some(id => !receipt.nodes.some(node => node.nodeId === id))) throw new Error("Requested node is absent from the maintenance receipt.");
  const save = () => saveReceipt(target, receipt);
  save();
  for (const node of receipt.nodes) {
    if (requestedIds.length && !requestedIds.includes(node.nodeId)) continue;
    try {
      delete node.error;
      const live = (await readNodes(api)).find(item => item.nodeId === node.nodeId);
      if (!live?.connected || live.releaseDigest !== digest) node.state = live?.connected ? "selection-changed" : "offline";
      else if (live.version === targetVersion) node.state = "connected-on-target";
      else if (live.targetVersion === targetVersion && ["requested", "updating"].includes(live.updateState)) node.state = live.updateState;
      else if (node.requestedAt || node.terminals.some(terminal => terminal.closed && !terminal.restored)) node.state = "awaiting-recovery";
      else await requestSwitch(api, node, receipt, save, closeOpenTerminals);
    } catch (error) {
      node.error = error.message;
      if (node.state !== "requesting") {
        node.state = "needs-recovery";
        await restoreTerminals(api, node, save).catch(() => {});
      }
    }
    save();
    process.stdout.write(JSON.stringify({ nodeId: node.nodeId, state: node.state, error: node.error }) + "\n");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
