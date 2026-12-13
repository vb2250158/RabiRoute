import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * Kiro 的全局技能根是 `~/.kiro/skills`（官方 docs/skills 的 Skill scope 表：
 * Workspace 为 `.kiro/skills/`，Global 为 `~/.kiro/skills/`）。
 *
 * Kiro CLI 3.7.1+ 也会读 `~/.agents/skills/`，但同一作用域内 `.kiro/skills` **优先**于
 * `.agents/skills`，所以原生根单独投影，不依赖共享根。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function kiroSkillDirectory(): string {
  const override = process.env.KIRO_HOME?.trim();
  return path.join(override ? path.resolve(override) : path.join(os.homedir(), ".kiro"), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "kiro", packageRoot, targetRoot: kiroSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: kiroSkillDirectory() });
}
