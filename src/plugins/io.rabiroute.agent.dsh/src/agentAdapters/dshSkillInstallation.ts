import path from "node:path";
import os from "node:os";
import { installRabiSkills, inspectRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

/**
 * DSH 原生扫描的用户级技能根是 `~/.dsh/skills`（优先级 400）。
 *
 * 历史上这里用过指向 `~/.codex/skills` 的 junction，导致 DSH 的命中依赖链接
 * 且和 Codex 的目录相互绑定。改为向真实目录写入独立副本，两边互不影响。
 */
export function dshSkillDirectory(): string {
  const home = process.env.DSH_HOME?.trim();
  const resolved = home ? path.resolve(home) : path.join(os.homedir(), ".dsh");
  return path.join(resolved, "skills");
}

export function installSkills(packageRoot: string, names?: readonly string[]) {
  return installRabiSkills({ type: "dsh", packageRoot, targetRoot: dshSkillDirectory(), names });
}

export function inspectSkills(packageRoot: string) {
  return inspectRabiSkills({ packageRoot, targetRoot: dshSkillDirectory() });
}
