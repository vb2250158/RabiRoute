import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveGeminiHome } from "../geminiCliContract.js";

/**
 * Gemini CLI 从 `~/.gemini/skills` 读取用户级技能（见 `GEMINI_CLI_OWNED_ENTRIES`）。
 *
 * 与 Codex 同样只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，
 * 因此这里显式写入真实目录，并靠 `.rabi-skill-lock.json` 认领自己写过的文件。
 */
export function geminiCliSkillDirectory(): string {
  const override = process.env.GEMINI_CLI_HOME?.trim();
  return path.join(override ? path.resolve(override) : resolveGeminiHome(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "geminiCli", packageRoot, targetRoot: geminiCliSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: geminiCliSkillDirectory() });
}
