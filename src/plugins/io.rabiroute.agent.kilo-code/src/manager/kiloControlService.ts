import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverKiloEnvironment, kiloManualCommands } from "../kiloDiscovery.js";
import { readKiloSessionList } from "../kiloCli.js";

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

/**
 * Read-only status for the card's action bar.
 *
 * It reads the executable, `kilo --version`, the extension folders, `auth.json`
 * and `kilo session list`; it never installs, logs in, opens a TUI or starts a
 * prompt.
 */
export async function getKiloStatus(rootDir: string): Promise<Record<string, unknown>> {
  void rootDir;
  const environment = await discoverKiloEnvironment();
  const list = environment.cli.detected ? await readKiloSessionList({ bin: environment.cli.bin, limit: 20 }) : undefined;
  const records = list?.ok ? list.records : [];
  return {
    installed: environment.cli.detected,
    bin: environment.cli.bin,
    binSource: environment.cli.binSource,
    version: environment.cli.version,
    versionSource: environment.cli.versionSource,
    aliasDetected: environment.cli.aliasDetected,
    loggedIn: environment.auth.loggedIn,
    authSource: environment.auth.source,
    authMessage: environment.auth.detail,
    authProviders: [...environment.auth.providers],
    extensionInstalled: environment.extension.detected,
    extensionDirs: [...environment.extension.extensionDirs],
    storageDirs: [...environment.extension.storageDirs],
    dataDir: environment.data.dataDir,
    dataDirSource: environment.data.dataDirSource,
    configDir: environment.data.configDir,
    cacheDir: environment.data.cacheDir,
    logDir: environment.data.logDir,
    dbPath: environment.data.dbPath,
    dbPathSource: environment.data.dbPathSource,
    dbPathChannelSensitive: environment.data.dbPathChannelSensitive,
    authPath: environment.data.authPath,
    capabilities: environment.capabilities,
    sessionCount: records.length,
    latestSession: records[0]
      ? { sessionId: records[0].sessionId, name: records[0].name, updatedAt: records[0].updatedAt }
      : undefined,
    sessionError: list && !list.ok ? list.error : "",
    blocker: environment.blocker,
    warnings: [...environment.warnings],
    commands: kiloManualCommands()
  };
}

/** Windows candidates for the editor that owns a detected Kilo Code extension folder. */
function editorExecutableCandidates(extensionDirs: readonly string[], storageDirs: readonly string[]): string[] {
  const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
  const candidates: string[] = [];
  const wanted: string[] = [];
  for (const dir of [...extensionDirs, ...storageDirs]) {
    const normalized = dir.replace(/\\/g, "/").toLowerCase();
    if (normalized.includes("/cursor/")) wanted.push("Cursor");
    else if (normalized.includes("/windsurf/")) wanted.push("Windsurf");
    else if (normalized.includes("/vscode-insiders/") || normalized.includes("/code - insiders/")) wanted.push("Code - Insiders");
    else if (normalized.includes("/vscode-oss/") || normalized.includes("/vscodium/")) wanted.push("VSCodium");
    else if (normalized.includes("/positron/")) wanted.push("Positron");
    else if (normalized.includes("/.vscode/") || normalized.includes("/code/")) wanted.push("Microsoft VS Code");
  }
  if (!localAppData) return candidates;
  for (const product of [...new Set(wanted)]) {
    const exe = product === "Microsoft VS Code" ? "Code.exe" : `${product}.exe`;
    candidates.push(path.join(localAppData, "Programs", product, exe));
    candidates.push(path.join(localAppData, product, exe));
  }
  return candidates;
}

/**
 * Hands the user to the editor that already hosts the Kilo Code extension.
 *
 * This is a view action: no prompt, no session and no delivery claim crosses this
 * boundary. The extension shares the CLI's `kilo.db`, but its webview is not the
 * live owner of a turn started by `kilo run`, so opening the IDE never continues a
 * delivery.
 */
export function openKiloIde(
  request: Readonly<{ executable?: string; extensionDirs?: readonly string[]; storageDirs?: readonly string[]; folder?: string }> = {}
): Record<string, unknown> {
  if (process.platform !== "win32") {
    return {
      ok: false,
      mode: "unsupported",
      target: "",
      message: "打开 Kilo Code 宿主编辑器的动作目前只在 Windows 上实现；请手动打开编辑器。IDE 只是查看入口，消息不会进入 IDE 面板。"
    };
  }
  const requested = request.executable?.trim() ?? "";
  const candidates = [
    requested,
    ...editorExecutableCandidates(request.extensionDirs ?? [], request.storageDirs ?? [])
  ].filter(Boolean);
  const executable = candidates.find(candidate => fs.existsSync(candidate)) ?? "";
  const folder = request.folder?.trim() ?? "";
  if (executable) {
    spawnDetached(executable, folder && fs.existsSync(folder) ? [folder] : []);
    return {
      ok: true,
      mode: "desktop",
      target: executable,
      message: `已尝试打开 ${path.basename(executable)}。它只是查看入口：消息由 CLI 执行并写入共用会话库，不会实时出现在 IDE 聊天面板。`
    };
  }
  spawnDetached("cmd", ["/c", "start", "", "code"]);
  return {
    ok: true,
    mode: "shell",
    target: "code",
    message: "未找到可用的编辑器可执行文件，已尝试通过 `code` 命令打开。如果系统没有该命令，请手动启动编辑器。IDE 只是查看入口。"
  };
}
