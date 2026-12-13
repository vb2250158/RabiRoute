import path from "node:path";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { resolveCursorConfigRoot } from "../cursorConfigRoot.js";

/**
 * Cursor 的用户级技能根是 `<cursor config root>/skills`，默认 `~/.cursor/skills`。
 *
 * 端方同时读 `~/.agents/skills`（官方文档称它是「两个界面都读的唯一目录」）与
 * `~/.claude/skills` / `~/.codex/skills` 作为兼容来源，但原生根仍是 `~/.cursor`，
 * 因此本端单独投影，不依赖共享根。
 *
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function cursorCliSkillDirectory(): string {
  return path.join(resolveCursorConfigRoot(), "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "cursorCli", packageRoot, targetRoot: cursorCliSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: cursorCliSkillDirectory() });
}
