import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * OpenClaw 的全局技能根是 `~/.openclaw/skills`（官方 docs/tools/skills：`--global` 安装的
 * 目标位置；`~/.agents/skills` 作为跨端来源也会被读到）。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function openclawSkillDirectory(): string {
  const override = process.env.OPENCLAW_HOME?.trim();
  return path.join(override ? path.resolve(override) : path.join(os.homedir(), ".openclaw"), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "openclaw", packageRoot, targetRoot: openclawSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: openclawSkillDirectory() });
}
