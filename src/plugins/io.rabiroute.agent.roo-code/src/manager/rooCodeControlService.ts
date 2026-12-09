import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverRooCodeEnvironment, rooCodeManualCommands } from "../rooCodeDiscovery.js";

/**
 * Manager-side view of the Roo Code adapter: a read-only status report and a
 * "bring my editor to the front" action.
 *
 * Neither call creates a task, starts a CLI turn or writes user-level configuration.
 * Sessions are deliberately absent: the CLI only lists them per workspace, so the
 * workspace-scoped read lives in the scan (`roo list sessions -w <workspace>`).
 */

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

function countTaskDirectories(directory: string): number {
  try {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith("_") && !entry.name.startsWith(".")).length;
  } catch {
    return 0;
  }
}

export async function getRooCodeStatus(rootDir: string): Promise<Record<string, unknown>> {
  void rootDir;
  const environment = await discoverRooCodeEnvironment();
  return {
    installed: environment.cli.detected,
    bin: environment.cli.bin,
    binSource: environment.cli.binSource,
    identityConfirmed: environment.cli.identityConfirmed,
    version: environment.cli.version,
    versionSource: environment.cli.versionSource,
    loggedIn: environment.auth.loggedIn,
    authSource: environment.auth.source,
    authMessage: environment.auth.detail,
    provider: environment.auth.provider,
    providerEnvVar: environment.auth.envVar,
    extensionInstalled: environment.extension.detected,
    extensionDirs: [...environment.extension.extensionDirs],
    editorDirs: [...environment.extension.editors],
    taskDirs: [...environment.extension.taskDirs],
    customStoragePaths: [...environment.extension.customStoragePaths],
    extensionTaskCount: environment.extension.taskCount,
    rooHome: environment.rooHome,
    cliInstallDir: environment.cliInstallDir,
    cliBinDir: environment.cliBinDir,
    cliTasksDir: environment.cliTasksDir,
    cliTaskCount: countTaskDirectories(environment.cliTasksDir),
    cliSettingsPath: environment.cliSettingsPath,
    platform: {
      id: environment.platformId,
      cliSupported: environment.cliPlatformSupported,
      nodeVersion: environment.nodeVersion,
      nodeSupported: environment.nodeSupported
    },
    capabilities: environment.capabilities,
    blocker: environment.blocker,
    warnings: [...environment.warnings],
    nextStep: environment.cli.detected
      ? "扫描会按所选工作目录读取 `roo list sessions`；投递需要 provider 的 API key 环境变量。"
      : "先在 macOS/Linux 上执行官方安装脚本（Windows 无官方 CLI 构建），或打开编辑器人工接力。",
    commands: rooCodeManualCommands()
  };
}

/** Windows candidates for the editors whose data directory was detected. */
function editorExecutableCandidates(editorDirs: readonly string[]): string[] {
  const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
  if (!localAppData) return [];
  const products: Array<{ match: string; product: string; exe: string }> = [
    { match: "/cursor/", product: "Cursor", exe: "Cursor.exe" },
    { match: "/windsurf/", product: "Windsurf", exe: "Windsurf.exe" },
    { match: "/code - insiders/", product: "Code - Insiders", exe: "Code - Insiders.exe" },
    { match: "/vscodium/", product: "VSCodium", exe: "VSCodium.exe" },
    { match: "/positron/", product: "Positron", exe: "Positron.exe" },
    { match: "/code/", product: "Microsoft VS Code", exe: "Code.exe" }
  ];
  const candidates: string[] = [];
  for (const dir of editorDirs) {
    const normalized = dir.replace(/\\/g, "/").toLowerCase();
    const found = products.find(item => normalized.includes(item.match));
    if (!found) continue;
    candidates.push(path.join(localAppData, "Programs", found.product, found.exe));
  }
  return [...new Set(candidates)];
}

/**
 * Opens the editor that hosts the Roo Code extension. This is a view action: no prompt,
 * no task and no delivery claim crosses this boundary, and the extension's task tree is
 * not the CLI's task store.
 */
export function openRooCodeIde(
  request: Readonly<{ executable?: string; workspace?: string; editorDirs?: readonly string[]; platform?: NodeJS.Platform }> = {}
): Record<string, unknown> {
  const platform = request.platform ?? process.platform;
  const executable = request.executable?.trim() ?? "";
  const workspace = request.workspace?.trim() ?? "";
  if (workspace) {
    let directory = false;
    try { directory = fs.statSync(workspace).isDirectory(); } catch { directory = false; }
    if (!directory) {
      return {
        ok: false,
        mode: "invalid-workspace",
        target: workspace,
        message: `工作目录不存在：${workspace}。改成已存在的项目目录，或留空让编辑器打开上次的工作区。`
      };
    }
  }
  const candidates = [executable, ...editorExecutableCandidates(request.editorDirs ?? [])].filter(Boolean);
  const resolved = candidates.find(candidate => fs.existsSync(candidate)) ?? "";
  if (resolved) {
    spawnDetached(resolved, workspace ? [workspace] : []);
    return {
      ok: true,
      mode: "desktop",
      target: resolved,
      message: `已尝试打开 ${path.basename(resolved)}。它只是查看入口：扩展任务与 CLI 的任务存储不是同一份，消息不会进入 IDE。`
    };
  }
  if (platform === "win32") {
    spawnDetached("cmd", ["/d", "/s", "/c", "start", "", "code", ...(workspace ? [workspace] : [])]);
    return {
      ok: true,
      mode: "shell",
      target: "code",
      message: "未找到可用的编辑器可执行文件，已尝试通过 `code` 命令打开。如果系统没有该命令，请手动启动编辑器。IDE 只是查看入口。"
    };
  }
  if (platform === "darwin") {
    spawnDetached("open", workspace ? ["-a", "Visual Studio Code", workspace] : ["-a", "Visual Studio Code"]);
    return {
      ok: true,
      mode: "desktop",
      target: "Visual Studio Code",
      message: "已尝试用 open -a 打开 Visual Studio Code。IDE 只是查看入口。"
    };
  }
  spawnDetached("code", workspace ? [workspace] : []);
  return {
    ok: true,
    mode: "shell",
    target: "code",
    message: "已尝试通过 `code` 命令打开编辑器。IDE 只是查看入口。"
  };
}
