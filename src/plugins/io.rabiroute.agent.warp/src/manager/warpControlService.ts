import { discoverWarpEnvironment } from "../warpDiscovery.js";
import { planWarpLaunch, spawnWarpLaunch } from "../warpLaunch.js";

/**
 * Manager-side view of the Warp adapter: a read-only status report and a "bring my Warp
 * window to the front" action. Neither call creates a conversation, starts an agent turn
 * or writes user-level Warp configuration.
 */

export async function getWarpStatus(rootDir: string): Promise<Record<string, unknown>> {
  const environment = await discoverWarpEnvironment({ stateRoot: rootDir });
  return {
    installed: environment.app.detected,
    appExecutables: [...environment.app.executables],
    dataDirs: [...environment.app.dataDirs],
    configDirs: [...environment.app.configDirs],
    stateDirs: [...environment.app.stateDirs],
    settingsPath: environment.app.settingsPath,
    keybindingsPath: environment.app.keybindingsPath,
    tabConfigsDir: environment.app.tabConfigsDir,
    workflowsDir: environment.app.workflowsDir,
    launchConfigurationsDir: environment.app.launchConfigurationsDir,
    dotWarpDir: environment.app.dotWarpDir,
    mcpConfigPath: environment.app.mcpConfigPath,
    mcpConfigured: environment.app.mcpConfigured,
    skillsDir: environment.app.skillsDir,
    agentConfigDir: environment.app.agentConfigDir,
    previewDetected: environment.app.previewDetected,
    agentCli: {
      detected: environment.cli.detected,
      installRoot: environment.cli.installRoot,
      launcherPath: environment.cli.launcherPath,
      pathLauncher: environment.cli.pathLauncher,
      interactiveOnly: environment.cli.interactiveOnly,
      legacyOzLauncher: environment.cli.legacyOzLauncher
    },
    surfaces: environment.surfaces,
    // Deliberately no `loggedIn`: there is no local login probe for Warp.
    authMessage: environment.app.detected
      ? "Warp 没有公开的本地登录状态查询接口；请在 Warp 里确认账号状态。"
      : "未检测到 Warp，无法判断登录状态。",
    capabilities: environment.capabilities,
    blocker: environment.blocker,
    warnings: [...environment.warnings],
    nextStep: "在 Warp 的新窗格里粘贴剪贴板内容并按 Enter 自行确认；本端不发起回合，也不收回结果。"
  };
}

/**
 * Opens the Warp window with no prompt. Success means a launch attempt only: app
 * readiness, account state and any agent turn stay outside this boundary. The branch
 * decision is the same planner the Gateway handoff uses.
 */
export function openWarpApp(request: Readonly<{ executable?: string; workspace?: string }> = {}): Record<string, unknown> {
  const plan = planWarpLaunch(request);
  if (plan.kind === "invalid-workspace") {
    return { ok: false, mode: "invalid-workspace", target: plan.workspace, uri: plan.uri, message: plan.message };
  }
  if (plan.kind === "unsupported") {
    return { ok: false, mode: "unsupported", target: "", uri: plan.uri, message: plan.message };
  }
  spawnWarpLaunch(plan);
  return {
    ok: true,
    mode: plan.kind,
    target: plan.kind === "executable" ? plan.executable : plan.uri,
    uri: plan.uri,
    message: plan.message
  };
}
