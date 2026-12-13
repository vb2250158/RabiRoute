import os from "node:os";
import path from "node:path";
import { workbuddyHomeDir } from "../workbuddyHome.js";

const WORKBUDDY_HOOK_PACKAGE = "rabi-workbuddy-context";
const WORKBUDDY_HOOK_MARKER = "rabi-workbuddy-hook.mjs";

export type HookCommand = { type?: string; command?: string; timeout?: number };
export type HookGroup = { matcher?: string; hooks?: HookCommand[] };
export type HookDeclaration = Record<string, HookGroup[]>;

export function workbuddyHookPackageRoot(rootDir: string): string {
  return path.join(rootDir, "dist", "agent-hooks", "plugins", WORKBUDDY_HOOK_PACKAGE);
}

export function workbuddyHookDeclarationPath(packageRoot: string): string {
  return path.join(packageRoot, "hooks", "hooks.json");
}

export function workbuddyHookEntryPath(installRoot: string): string {
  return path.join(installRoot, "scripts", WORKBUDDY_HOOK_MARKER);
}

export function workbuddyHookPaths(): { installRoot: string; settingsPath: string } {
  const configuredRoot = process.env.RABI_WORKBUDDY_HOOK_ROOT?.trim();
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  // Settings contain absolute script paths, so the install root is not versioned.
  const installRoot = path.join(configuredRoot || path.join(base, "RabiRoute", "agent-hooks"), WORKBUDDY_HOOK_PACKAGE);
  const settingsPath = process.env.RABI_WORKBUDDY_SETTINGS_FILE?.trim() || path.join(workbuddyHomeDir(), "settings.json");
  return { installRoot, settingsPath };
}

/** The installer's replacement marker; a marker alone does not prove installed ownership. */
export function hasWorkbuddyHookMarker(group: HookGroup): boolean {
  return (group?.hooks || []).some(hook => String(hook?.command || "").includes(WORKBUDDY_HOOK_MARKER));
}

/** A user-level command has no CODEBUDDY_PLUGIN_ROOT; use the stable install path. */
export function materializeHookDeclaration(declaration: HookDeclaration, installRoot: string): HookDeclaration {
  const materialized: HookDeclaration = {};
  for (const [event, groups] of Object.entries(declaration || {})) {
    materialized[event] = (groups || []).map(group => ({
      ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
      hooks: (group.hooks || []).map(hook => ({
        ...hook,
        command: String(hook.command || "").split("process.env.CODEBUDDY_PLUGIN_ROOT").join(JSON.stringify(installRoot))
      }))
    }));
  }
  return materialized;
}

/** Explicit native plugin registration may provide another Hook source we cannot inspect. */
export function hasNativeWorkbuddyHookPlugin(enabledPlugins: Record<string, unknown>): boolean {
  return Object.entries(enabledPlugins).some(([id, enabled]) =>
    (id === WORKBUDDY_HOOK_PACKAGE || id.startsWith(`${WORKBUDDY_HOOK_PACKAGE}@`)) && enabled !== false);
}
