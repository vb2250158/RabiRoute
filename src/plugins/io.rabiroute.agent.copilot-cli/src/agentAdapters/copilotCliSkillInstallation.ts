import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { copilotSessionHome } from "../copilotSessions.js";

/**
 * GitHub Copilot CLI 的个人技能根是 `<copilot home>/skills`，默认 `~/.copilot/skills`
 * （GitHub 文档：Personal skills 存放于 `~/.copilot/skills` 或 `~/.agents/skills`）。
 *
 * home 复用 `copilotSessionHome()`，尊重 `COPILOT_HOME`。
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function copilotCliSkillDirectory(): string {
  return path.join(copilotSessionHome(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "copilotCli", packageRoot, targetRoot: copilotCliSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: copilotCliSkillDirectory() });
}
