import path from "node:path";
import os from "node:os";

/**
 * Cursor 的用户级配置根。
 *
 * 解析顺序与端方一致：`CURSOR_CONFIG_DIR` → `XDG_CONFIG_HOME/cursor` → `~/.cursor`。
 * 会话、cli-config 与技能目录都挂在这个根下，所以只在这里定义一次，别处一律复用。
 */
export function resolveCursorConfigRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homedir = os.homedir()
): string {
  const configured = env.CURSOR_CONFIG_DIR?.trim();
  if (configured) return path.resolve(configured);
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return xdg ? path.join(path.resolve(xdg), "cursor") : path.join(homedir, ".cursor");
}
