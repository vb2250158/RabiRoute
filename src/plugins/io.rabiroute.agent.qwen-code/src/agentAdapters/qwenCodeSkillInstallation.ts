import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveQwenHome } from "../qwenCodeContract.js";

/**
 * Qwen Code 从 `<qwen home>/skills` 读取用户级技能（见 `QWEN_CODE_OWNED_ENTRIES` 的 skills 条目）。
 *
 * home 复用 `resolveQwenHome()`，它已经按 `QWEN_HOME` → `~/.qwen` 的顺序解析。只做真实文件
 * 复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠 `.rabi-skill-lock.json` 认领。
 */
export function qwenCodeSkillDirectory(): string {
  return path.join(resolveQwenHome(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "qwenCode", packageRoot, targetRoot: qwenCodeSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: qwenCodeSkillDirectory() });
}
