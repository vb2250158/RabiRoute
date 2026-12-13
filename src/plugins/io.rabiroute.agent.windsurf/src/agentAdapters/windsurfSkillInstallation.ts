import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveWindsurfHome } from "../windsurfDiscovery.js";

/**
 * Windsurf 从 `<windsurf home>/skills` 读取用户级技能（见 `windsurfDiscovery.ts:314`）。
 *
 * home 复用 `resolveWindsurfHome()`：`WINDSURF_HOME` / `CODEIUM_HOME` → `~/.codeium/windsurf`，
 * 与扫描器同一套推断。注意技能根是 `.codeium/windsurf/skills`，不是 `~/.windsurf/skills`
 * ——后者只存 transcripts。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function windsurfSkillDirectory(): string {
  return path.join(resolveWindsurfHome(process.env), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "windsurf", packageRoot, targetRoot: windsurfSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: windsurfSkillDirectory() });
}
