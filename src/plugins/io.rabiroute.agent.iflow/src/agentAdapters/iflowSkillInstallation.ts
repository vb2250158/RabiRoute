import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveIflowHome } from "../iflowCliContract.js";

/**
 * iFlow CLI 从 `<iflow home>/skills` 读取用户级技能（见 `IFLOW_OWNED_ENTRIES` 的 skills 条目）。
 *
 * home 复用 `resolveIflowHome()`：route 配置 → `IFLOW_HOME` → `~/.iflow`，与扫描器同一套推断，
 * 不在这里另写一遍路径逻辑。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领自己写过的文件。
 */
export function iflowSkillDirectory(): string {
  return path.join(resolveIflowHome().home, "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "iflow", packageRoot, targetRoot: iflowSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: iflowSkillDirectory() });
}
