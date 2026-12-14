import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Compatibility for published adapters without a dedicated presence report. Only
// known launchers, never an arbitrary provider name, profile, log or Route path.
const commands = new Map<string, string[]>(Object.entries({
  aider: ["aider"], amp: ["amp"], antigravityCli: ["agy"], claudeCode: ["claude"], cline: ["cline"],
  codebuddy: ["codebuddy"], codex: ["codex"], copilotCli: ["copilot"], crush: ["crush"], cursorCli: ["cursor-agent"],
  doubaoCli: ["doubao"], dsh: ["dsh"], geminiCli: ["gemini"], goose: ["goose"], iflow: ["iflow"], kiloCode: ["kilo"],
  kimiCli: ["kimi"], kiro: ["kiro-cli"], minimaxCode: ["mcode"], openclaw: ["openclaw"], opencode: ["opencode"],
  openhands: ["openhands", "agent-canvas"], qoder: ["qodercli"], qwenCode: ["qwen"], rooCode: ["roo"],
  trae: ["traecli"], windsurf: ["windsurf"], zed: ["zed", "zeditor"]
}));
const desktop = new Map(Object.entries({
  antigravity: "Antigravity", workbuddy: "WorkBuddy", grokBot: "Grok Bot", windsurf: "Windsurf", zed: "Zed", warp: "Warp"
}));

function localRoot(value: string | undefined): value is string {
  return !!value && path.isAbsolute(value) && !/^[\\/]{2}/.test(value) && !value.includes("\0");
}

/** Resolve only local launch targets. Do not start the program or inspect user data. */
export function clientPresenceReader(signal: AbortSignal, env = process.env, home = os.homedir()) {
  const windows = process.platform === "win32";
  const roots = new Set((env.PATH || env.Path || "").split(path.delimiter).map(s => s.trim().replace(/^"(.*)"$/, "$1")).filter(localRoot).slice(0, 96));
  if (localRoot(home)) roots.add(path.join(home, ".local", "bin"));
  if (windows && localRoot(env.APPDATA)) roots.add(path.join(env.APPDATA, "npm"));
  const candidates = new Map<string, string[]>();
  function add(type: string, root: string | undefined, file: string) {
    if (!localRoot(root)) return;
    const list = candidates.get(type) ?? [];
    list.push(path.join(root, file));
    candidates.set(type, list);
  }
  for (const [type, name] of desktop) {
    if (windows) {
      add(type, env.ProgramFiles, `${name}/${name}.exe`);
      add(type, env.LOCALAPPDATA, `Programs/${name}/${name}.exe`);
    } else if (process.platform === "darwin") {
      for (const root of ["/Applications", path.join(home, "Applications")]) add(type, root, `${name}.app/Contents/MacOS/${name}`);
    }
  }
  if (windows) {
    add("antigravityCli", env.LOCALAPPDATA, "agy/bin/agy.exe");
    add("antigravityCli", env.LOCALAPPDATA, "RabiRoute/tools/antigravity-cli/agy.exe");
    add("doubaoCli", env.LOCALAPPDATA, "doubao_cli/app/current/doubao.exe");
    add("minimaxCode", env.LOCALAPPDATA, "RabiRoute/tools/minimax-code/mcode.exe");
    add("codebuddy", home, ".codebuddy/bin/codebuddy.exe");
    add("kiro", env.LOCALAPPDATA, "Programs/Kiro/kiro-cli.exe");
  }
  add("amp", home, windows ? ".amp/bin/amp.exe" : ".amp/bin/amp");
  add("minimaxCode", home, windows ? ".minimax-code/mcode.exe" : ".minimax-code/mcode");
  // Share directory enumeration across simultaneous providers. Stat only potential matches.
  // Do not cache negatives across snapshots or after the current batch settles.
  const pending = new Map<string, Promise<Set<string> | undefined>>();
  const key = (name: string) => windows ? name.toLowerCase() : name;
  const listings = () => [...roots].map(root => {
    let listing = pending.get(root);
    if (!listing) {
      listing = readdir(root).then(names => new Set(names.map(key)), (error: NodeJS.ErrnoException) =>
        error.code === "ENOENT" || error.code === "ENOTDIR" ? new Set<string>() : undefined)
        .finally(() => pending.delete(root));
      pending.set(root, listing);
    }
    return { root, listing };
  });
  return async (type: string): Promise<boolean> => {
    signal.throwIfAborted();
    const files = new Set(candidates.get(type));
    const names = commands.get(type);
    if (names) {
      const directories = listings();
      const results = await Promise.all(directories.map(entry => entry.listing));
      signal.throwIfAborted();
      for (const [index, { root }] of directories.entries()) {
        if (windows && type === "claudeCode" && /[\\/]AnthropicClaude$/i.test(root)) continue;
        const available = results[index];
        for (const command of names) for (const suffix of windows ? [".exe", ".cmd", ".bat"] : [""]) {
          const filename = command + suffix;
          // On execute-only directories retain the original direct check.
          if (!available || available.has(key(filename))) files.add(path.join(root, filename));
        }
      }
    }
    for (const file of files) {
      signal.throwIfAborted();
      try {
        const info = await stat(file);
        if (!info.isFile() || !info.size) continue;
        if (!windows) await access(file, constants.X_OK);
        return true;
      } catch { /* No positive evidence from this location. */ }
    }
    return false;
  };
}
