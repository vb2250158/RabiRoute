import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * Codex 从 `~/.codex/skills` 读取用户级技能。
 *
 * 只做真实文件复制：Codex 对 junction / 符号链接的扫描并不可靠，
 * 因此这里显式拒绝链接并在真实目录中写入。
 */
export function codexSkillDirectory(): string {
  const configured = process.env.RABI_CODEX_HOME?.trim() || process.env.CODEX_HOME?.trim();
  const home = configured ? path.resolve(configured) : path.join(os.homedir(), ".codex");
  return path.join(home, "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "codex", packageRoot, targetRoot: codexSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: codexSkillDirectory() });
}
