import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * OpenCode 的用户级技能根是 `~/.config/opencode/skills`（官方 docs/skills 的 Discovery 表：
 * Global 来源为 `~/.config/opencode/skills`，另有 `.claude/skills` 与 `~/.agents/skills` 两个
 * 兼容来源）。注意它**不是** `~/.local/share/opencode`——后者是数据目录，见 `opencodeCli.ts`。
 *
 * 尊重 `XDG_CONFIG_HOME`，与端方的 XDG 约定一致。
 * 只做真实文件复制：端方对 junction / 符号链接的扫描不可靠，写入真实目录并靠
 * `.rabi-skill-lock.json` 认领。
 */
export function opencodeSkillDirectory(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const configRoot = xdg ? path.resolve(xdg) : path.join(os.homedir(), ".config");
  return path.join(configRoot, "opencode", "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "opencode", packageRoot, targetRoot: opencodeSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: opencodeSkillDirectory() });
}
