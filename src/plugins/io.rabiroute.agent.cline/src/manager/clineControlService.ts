import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverClineEnvironment, clineManualCommands, CLINE_HUB_DASHBOARD_DEFAULT_URL } from "../clineDiscovery.js";
import { readClineHistory } from "../clineCli.js";

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

/** Read-only status for the card's action bar; never installs, logs in or sends a prompt. */
export async function getClineStatus(rootDir: string): Promise<Record<string, unknown>> {
  void rootDir;
  const environment = await discoverClineEnvironment();
  const history = environment.cli.detected ? await readClineHistory({ bin: environment.cli.bin }) : undefined;
  const sessions = history?.ok ? history.records.filter(record => !record.isSubagent) : [];
  return {
    installed: environment.cli.detected,
    bin: environment.cli.bin,
    binSource: environment.cli.binSource,
    version: environment.cli.version,
    versionSource: environment.cli.versionSource,
    loggedIn: environment.auth.loggedIn,
    authSource: environment.auth.source,
    authMessage: environment.auth.detail,
    extensionInstalled: environment.extension.detected,
    extensionDirs: [...environment.extension.extensionDirs],
    taskDirs: [...environment.extension.taskDirs],
    clineHome: environment.clineHome,
    dataDir: environment.dataDir,
    sessionsDbPath: environment.sessionsDbPath,
    providersPath: environment.providersPath,
    logPath: environment.logPath,
    hubDashboardUrl: CLINE_HUB_DASHBOARD_DEFAULT_URL,
    capabilities: environment.capabilities,
    sessionCount: sessions.length,
    latestSession: sessions[0]
      ? { sessionId: sessions[0].sessionId, name: sessions[0].name, updatedAt: sessions[0].updatedAt }
      : undefined,
    historyError: history && !history.ok ? history.error : "",
    warnings: [...environment.warnings],
    commands: clineManualCommands()
  };
}

/** Windows candidates for the editor that owns a detected Cline extension folder. */
function editorExecutableCandidates(environmentDirs: readonly string[]): string[] {
  const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
  const candidates: string[] = [];
  const wanted: string[] = [];
  for (const dir of environmentDirs) {
    const normalized = dir.replace(/\\/g, "/").toLowerCase();
    if (normalized.includes("/.cursor/")) wanted.push("Cursor");
    else if (normalized.includes("/.windsurf/")) wanted.push("Windsurf");
    else if (normalized.includes("/.vscode-insiders/")) wanted.push("Code - Insiders");
    else if (normalized.includes("/.vscode-oss/")) wanted.push("VSCodium");
    else if (normalized.includes("/.positron/")) wanted.push("Positron");
    else if (normalized.includes("/.vscode/")) wanted.push("Microsoft VS Code");
  }
  if (!localAppData) return candidates;
  for (const product of [...new Set(wanted)]) {
    const exe = product === "Microsoft VS Code" ? "Code.exe" : product === "Code - Insiders" ? "Code - Insiders.exe" : `${product}.exe`;
    candidates.push(path.join(localAppData, "Programs", product, exe));
  }
  return candidates;
}

/**
 * Hands the user to the editor that already hosts the Cline extension. This is a
 * view action: no prompt, no session and no delivery claim crosses this boundary.
 * The extension's `globalStorage/tasks` tree is not the CLI session store, so opening
 * the IDE never continues a CLI session.
 */
export function openClineIde(
  request: Readonly<{ executable?: string; extensionDirs?: readonly string[]; folder?: string }> = {}
): Record<string, unknown> {
  if (process.platform !== "win32") {
    return {
      ok: false,
      mode: "unsupported",
      target: "",
      message: "打开 Cline 宿主编辑器的动作目前只在 Windows 上实现；请手动打开编辑器。IDE 只是查看入口，消息不会进入 IDE。"
    };
  }
  const requested = request.executable?.trim() ?? "";
  const candidates = [requested, ...editorExecutableCandidates(request.extensionDirs ?? [])].filter(Boolean);
  const executable = candidates.find(candidate => fs.existsSync(candidate)) ?? "";
  const folder = request.folder?.trim() ?? "";
  if (executable) {
    spawnDetached(executable, folder && fs.existsSync(folder) ? [folder] : []);
    return {
      ok: true,
      mode: "desktop",
      target: executable,
      message: `已尝试打开 ${path.basename(executable)}。它只是查看入口：Cline 扩展任务与 CLI 会话不是同一个存储，消息不会进入 IDE。`
    };
  }
  // Fall back to the editor's shell command when it is on PATH.
  spawnDetached("cmd", ["/c", "start", "", "code"]);
  return {
    ok: true,
    mode: "shell",
    target: "code",
    message: "未找到可用的编辑器可执行文件，已尝试通过 `code` 命令打开。如果系统没有该命令，请手动启动编辑器。IDE 只是查看入口。"
  };
}
