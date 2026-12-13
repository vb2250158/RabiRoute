import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveClaudeHome } from "../claudeCodeSessions.js";

/**
 * Claude Code 从 `<claude home>/skills` 读取用户级技能，home 受 `CLAUDE_CONFIG_DIR` 覆盖，
 * 默认 `~/.claude`。复用 `resolveClaudeHome()`，与扫描器同一套推断。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领自己写过的文件。
 */
export function claudeCodeSkillDirectory(): string {
  return path.join(resolveClaudeHome(process.env).root, "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "claudeCode", packageRoot, targetRoot: claudeCodeSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: claudeCodeSkillDirectory() });
}
