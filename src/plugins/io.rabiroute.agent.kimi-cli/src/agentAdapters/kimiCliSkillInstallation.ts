import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveKimiHome } from "../kimiCliContract.js";

/**
 * Kimi Code CLI 从 `<kimi home>/skills` 读取用户级技能（见 `KIMI_CODE_DATA_ENTRIES` 的 skills 条目）。
 *
 * home 复用 `resolveKimiHome()`，与扫描器同一套推断。只做真实文件复制：端方对
 * junction / 符号链接的扫描不可靠，写入真实目录并靠 `.rabi-skill-lock.json` 认领。
 */
export function kimiCliSkillDirectory(): string {
  return path.join(resolveKimiHome(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "kimiCli", packageRoot, targetRoot: kimiCliSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: kimiCliSkillDirectory() });
}
