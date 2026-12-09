import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { discoverTraeEnvironment, TRAE_IDE_APP_FOLDER_IDS } from "../traeDiscovery.js";

function spawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

/** Read-only status for the card's action bar; never installs, logs in or sends a prompt. */
export async function getTraeStatus(rootDir: string): Promise<Record<string, unknown>> {
  const environment = await discoverTraeEnvironment({ stateRoot: rootDir });
  return {
    installed: environment.cli.detected,
    bin: environment.cli.bin,
    binSource: environment.cli.binSource,
    version: environment.cli.version,
    versionSource: environment.cli.versionSource,
    installDir: environment.cli.installDir,
    loggedIn: environment.auth.loggedIn,
    authSource: environment.auth.source,
    authMessage: environment.auth.detail,
    patConfigured: Boolean(process.env.TRAECLI_PERSONAL_ACCESS_TOKEN?.trim()),
    ideInstalled: environment.ide.detected,
    ideExecutables: [...environment.ide.executables],
    traeHome: environment.traeHome,
    cliHome: environment.cliHome,
    stateDir: environment.stateDir,
    configPath: environment.configPath,
    configExists: environment.configExists,
    capabilities: environment.capabilities,
    warnings: [...environment.warnings]
  };
}

/**
 * Hands the user to the Trae IDE they already own. This is a view action: no prompt,
 * no session and no delivery claim crosses this boundary.
 */
export function openTraeIde(request: Readonly<{ executable?: string; appId?: string }> = {}): Record<string, unknown> {
  if (process.platform !== "win32") {
    return {
      ok: false,
      mode: "unsupported",
      target: "",
      message: "打开 Trae IDE 的动作目前只在 Windows 上实现；请手动打开 IDE 查看。"
    };
  }
  const executable = request.executable?.trim() ?? "";
  if (executable && fs.existsSync(executable)) {
    spawnDetached(executable, []);
    return {
      ok: true,
      mode: "desktop",
      target: executable,
      message: `已尝试打开 Trae IDE（${path.basename(executable)}）。IDE 只是查看入口，消息不会进入 IDE。`
    };
  }
  const appId = request.appId?.trim();
  const candidates = [...(appId ? [appId] : []), ...TRAE_IDE_APP_FOLDER_IDS];
  const candidate = candidates[0];
  spawnDetached("explorer.exe", [`shell:AppsFolder\\${candidate}`]);
  return {
    ok: true,
    mode: "desktop",
    target: candidate,
    message: `已尝试通过 shell:AppsFolder 打开 ${candidate}；如果系统没有该应用，请手动启动 Trae IDE。IDE 只是查看入口，消息不会进入 IDE。`
  };
}

/** The documented install and login commands, offered as copyable text rather than executed. */
export function traeManualCommands(): Record<string, string> {
  return {
    install: 'irm https://trae.cn/trae-cli/install_v2.ps1 | iex',
    login: "traecli login",
    loginStatus: "traecli login status",
    loginWithPat: "traecli login --with-trae-pat",
    doctor: "traecli doctor",
    version: "traecli -V"
  };
}
