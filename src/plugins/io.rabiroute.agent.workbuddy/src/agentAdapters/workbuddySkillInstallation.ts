import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { workbuddyHomeDir } from "../workbuddyHome.js";

/** WorkBuddy 从它的 home 目录下的 `skills/` 读取用户级技能。 */
export function workbuddySkillDirectory(): string {
  return path.join(workbuddyHomeDir(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "workbuddy", packageRoot, targetRoot: workbuddySkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: workbuddySkillDirectory() });
}
