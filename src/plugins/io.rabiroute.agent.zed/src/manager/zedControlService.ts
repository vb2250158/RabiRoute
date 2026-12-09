import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverZedEnvironment, isZedCliExecutable } from "../zedDiscovery.js";

/**
 * Manager-side view of the Zed adapter: a read-only status report and a
 * "bring my editor to the front" action. Neither call creates a thread, starts an Agent
 * Panel turn, or writes user-level Zed configuration.
 */

export async function getZedStatus(rootDir: string): Promise<Record<string, unknown>> {
  const environment = await discoverZedEnvironment({ stateRoot: rootDir });
  return {
    installed: environment.editor.detected,
    cliDetected: environment.cli.detected,
    cliExecutables: [...environment.cli.executables],
    cliVersion: environment.cli.version,
    pathLauncher: environment.cli.pathLauncher,
    appExecutables: [...environment.editor.appExecutables],
    installDirs: [...environment.editor.installDirs],
    userDataDirs: [...environment.editor.userDataDirs],
    // Deliberately no `loggedIn`: there is no local sign-in probe for Zed.
    authMessage: environment.editor.detected
      ? "Zed 没有公开的本地登录状态查询接口；请在编辑器里确认账号、API key 或本地模型配置。"
      : "未检测到 Zed，无法判断登录状态。",
    configDir: environment.layout.configDir,
    settingsFile: environment.layout.settingsFile,
    settingsFileExists: environment.layout.settingsFileExists,
    dataDir: environment.layout.dataDir,
    databaseDir: environment.layout.databaseDir,
    databaseFiles: environment.layout.databaseFiles,
    databaseUpdatedAt: environment.layout.databaseUpdatedAt,
    externalAgentsDir: environment.layout.externalAgentsDir,
    externalAgentEntries: environment.layout.externalAgentEntries,
    logsDir: environment.layout.logsDir,
    logFile: environment.layout.logFile,
    agentServers: environment.agentServers,
    // The direction is the whole point of this adapter: Zed calls agents, not the reverse.
    acp: {
      role: "client",
      direction: "zed-to-agent",
      acceptsExternalInjection: false,
      docsUrl: "https://zed.dev/docs/ai/external-agents"
    },
    capabilities: environment.capabilities,
    blocker: environment.blocker,
    warnings: [...environment.warnings],
    nextStep: "在 Zed 里打开 Agent Panel，粘贴剪贴板内容后自行确认发送。"
  };
}

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

/**
 * Opens the Zed editor with no prompt. Success means a launch attempt only: editor
 * readiness, account state and any Agent Panel thread stay outside this boundary. A CLI
 * target gets the documented `zed <workspace>` argument; the GUI binary does not.
 */
export function openZedEditor(request: Readonly<{ executable?: string; workspace?: string }> = {}): Record<string, unknown> {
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
        message: `工作目录不存在：${workspace}。改成已存在的项目目录，或留空让编辑器使用上次打开的工作区。`
      };
    }
  }
  if (executable && fs.existsSync(executable)) {
    const cli = isZedCliExecutable(executable);
    spawnDetached(executable, cli && workspace ? [workspace] : []);
    return {
      ok: true,
      mode: cli ? "cli" : "desktop",
      target: executable,
      message: cli
        ? `已尝试打开 Zed（${path.basename(executable)}${workspace ? `，工作区 ${path.basename(workspace)}` : ""}）。编辑器只是人工粘贴的目标，消息不会自动进入 Agent Panel。`
        : `已尝试启动 Zed 主程序（${path.basename(executable)}）。它不是 zed CLI，没有文档化的目录参数；编辑器只是人工粘贴的目标。`
    };
  }
  if (process.platform === "win32") {
    spawnDetached("explorer.exe", ["shell:AppsFolder\\Zed"]);
    return {
      ok: true,
      mode: "desktop",
      target: "Zed",
      message: "未找到 Zed 主程序路径，已尝试通过 shell:AppsFolder 打开；如果系统没有该应用，请手动启动 Zed。"
    };
  }
  if (process.platform === "darwin") {
    spawnDetached("open", workspace ? ["-a", "Zed", workspace] : ["-a", "Zed"]);
    return { ok: true, mode: "desktop", target: "Zed", message: "已尝试用 open -a Zed 打开编辑器。编辑器只是人工粘贴的目标。" };
  }
  return {
    ok: false,
    mode: "unsupported",
    target: "",
    message: "打开 Zed 的动作目前只在 Windows 与 macOS 上实现；请手动打开编辑器。"
  };
}
