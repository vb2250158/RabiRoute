import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * Warp 从 `~/.warp/skills` 读取用户级技能（见 `warpDiscovery.ts` 的 `skillsDir`：
 * `path.join(dotWarpDir, "skills")`，而 `dotWarpDir` 恒为 `~/.warp`，无环境变量覆盖）。
 *
 * Preview 与 Stable 共用 `~/.warp`，所以本端不区分通道。
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function warpSkillDirectory(): string {
  return path.join(os.homedir(), ".warp", "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "warp", packageRoot, targetRoot: warpSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: warpSkillDirectory() });
}
