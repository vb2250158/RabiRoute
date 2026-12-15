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

/** Split at command granularity: WorkBuddy can put other plugins in the same event group. */
export function partitionWorkbuddyHooks(group: HookGroup) {
  const managed: HookCommand[] = [];
  const other: HookCommand[] = [];
  for (const hook of group.hooks ?? []) {
    (String(hook?.command || "").includes(WORKBUDDY_HOOK_MARKER) ? managed : other).push(hook);
  }
  return { managed, other };
}

export function preserveOtherHooks(groups: HookGroup[]) {
  return groups.flatMap(group => {
    const { managed, other } = partitionWorkbuddyHooks(group);
    if (!managed.length) return [group];
    return other.length ? [{ ...group, hooks: other }] : [];
  });
}

export function hasWorkbuddyHookMarker(group: HookGroup): boolean {
  return partitionWorkbuddyHooks(group).managed.length > 0;
}

/** A user-level command has no CODEBUDDY_PLUGIN_ROOT; use the stable install path. */
export function materializeHookDeclaration(declaration: HookDeclaration, installRoot: string, native = false): HookDeclaration {
  const materialized: HookDeclaration = {};
  // Keep shell quoting out of inline JavaScript. The outer fuse includes shell scheduling,
  // while the runner bounds the actual hook to 460ms, including Node startup.
  const quote = (file: string) => JSON.stringify(file.split(path.sep).join("/"));
  const launcher = native ? quote(path.join(installRoot, "scripts", "rabi-hook.exe")) : "node";
  const command = launcher + " " + quote(workbuddyHookEntryPath(installRoot));
  for (const [event, groups] of Object.entries(declaration || {})) {
    materialized[event] = (groups || []).map(group => ({
      ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
      hooks: (group.hooks || []).map(hook => ({
        ...hook,
        ...(hook.command?.includes(WORKBUDDY_HOOK_MARKER) ? { command, timeout: 3 } : {})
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
