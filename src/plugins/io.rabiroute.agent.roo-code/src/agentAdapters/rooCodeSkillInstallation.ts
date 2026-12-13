import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * Roo Code 的全局技能根是 `~/.roo/skills`（官方 docs/features/skills：Global 层为
 * `~/.roo/skills/`，同层内 `.roo/` 路径**优先**于 `.agents/`）。
 *
 * 也就是说 `~/.agents/skills` 虽然也会被读到，但同名的 `.roo/skills` 会把共享根那份盖掉，
 * 所以原生根单独投影，才不会被别的客户端装的同名技能遮蔽。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function rooCodeSkillDirectory(): string {
  const override = process.env.ROO_HOME?.trim();
  return path.join(override ? path.resolve(override) : path.join(os.homedir(), ".roo"), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "rooCode", packageRoot, targetRoot: rooCodeSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: rooCodeSkillDirectory() });
}
