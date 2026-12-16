import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  hasNativeWorkbuddyHookPlugin, hasWorkbuddyHookMarker, partitionWorkbuddyHooks, materializeHookDeclaration, workbuddyHookDeclarationPath,
  workbuddyHookEntryPath, workbuddyHookPackageRoot, workbuddyHookPaths, type HookDeclaration, type HookGroup
} from "./workbuddyHookLayout.js";

export type WorkbuddyHookState = "ready" | "missing" | "failed" | "unsupported";
const MAX_INSPECTION_FILE_BYTES = 1024 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Read only bounded regular files. Only ENOENT before opening proves absence. */
async function readInspectionFile(filePath: string, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted();
  const entry = await fs.lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!entry) return undefined;
  if (!entry.isFile() || entry.size > MAX_INSPECTION_FILE_BYTES) throw new Error("Not a bounded regular file.");
  const file = await fs.open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino || opened.size > MAX_INSPECTION_FILE_BYTES) {
      throw new Error("File changed during inspection.");
    }
    const data = Buffer.allocUnsafe(opened.size + 1);
    let offset = 0;
    while (offset < data.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat();
    if (offset !== opened.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
      throw new Error("File changed during inspection.");
    }
    signal?.throwIfAborted();
    if (filePath.endsWith(".exe")) return data.subarray(0, offset).toString("base64");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data.subarray(0, offset));
  } finally {
    await file.close();
  }
}

function parseSettings(source: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source.trim());
  if (!isObject(value)) throw new Error("Invalid WorkBuddy settings object.");
  return value;
}

function readHookDeclaration(value: unknown): HookDeclaration {
  if (!isObject(value) || !Object.values(value).every(groups => Array.isArray(groups) && groups.every(group =>
    isObject(group) && (group.matcher === undefined || typeof group.matcher === "string")
    && Array.isArray(group.hooks) && group.hooks.every(hook => isObject(hook) && typeof hook.type === "string"
      && (hook.command === undefined ? hook.type !== "command" : typeof hook.command === "string"))))) {
    throw new Error("Invalid WorkBuddy Hook declaration.");
  }
  return value as HookDeclaration;
}

function sameHookGroup(actual: HookGroup, expected: HookGroup): boolean {
  // The previous installer used 10s. A longer positive timeout still runs the exact same command.
  if (actual.matcher !== expected.matcher || !actual.hooks || !expected.hooks || actual.hooks.length !== expected.hooks.length) return false;
  if (Object.keys(actual).some(key => key !== "matcher" && key !== "hooks")) return false;
  return actual.hooks.every((hook, index) => {
    const actualFields = Object.entries(hook);
    const expectedHook = expected.hooks![index] as Record<string, unknown>;
    return actualFields.length === Object.keys(expectedHook).length && actualFields.every(([key, value]) =>
      expectedHook[key] === value || (key === "timeout" && typeof value === "number" && Number.isSafeInteger(value)
        && typeof expectedHook.timeout === "number" && value > expectedHook.timeout));
  });
}

function compareManagedHooks(actual: HookDeclaration, expected: HookDeclaration): "ready" | "missing" | "failed" {
  let remaining = Object.values(expected).reduce((count, groups) => count + groups.length, 0);
  for (const [event, groups] of Object.entries(actual)) {
    const unmatched = Object.hasOwn(expected, event) ? [...expected[event]] : [];
    for (const group of groups) {
      const { managed } = partitionWorkbuddyHooks(group);
      if (!managed.length) continue;
      const index = unmatched.findIndex(candidate => sameHookGroup({ ...group, hooks: managed }, candidate));
      // A marker alone does not prove ownership. Check the full command and reject duplicates.
      if (index < 0) return "failed";
      unmatched.splice(index, 1);
      remaining--;
    }
  }
  return remaining ? "missing" : "ready";
}

/** Inspect user-level configuration at the installer's own paths, without executing it. */
export async function inspectWorkbuddyHooks(
  rootDir: string, options: { signal?: AbortSignal; paths?: ReturnType<typeof workbuddyHookPaths> } = {}
): Promise<{ hooks: { state: WorkbuddyHookState; reason?: "script_mismatch" } }> {
  const result = (state: WorkbuddyHookState) => ({ hooks: { state } });
  const { signal } = options;
  try {
    const { installRoot, settingsPath } = options.paths ?? workbuddyHookPaths();
    const source = await readInspectionFile(settingsPath, signal);
    if (source === undefined) return result("missing");
    const settings = parseSettings(source);
    if (settings.disableAllHooks === true || (settings.disableAllHooks !== undefined && settings.disableAllHooks !== false)) return result("failed");
    if (settings.enabledPlugins !== undefined && (!isObject(settings.enabledPlugins) || hasNativeWorkbuddyHookPlugin(settings.enabledPlugins))) {
      return result("failed");
    }
    const installedHooks = readHookDeclaration(settings.hooks === undefined ? {} : settings.hooks);
    if (!Object.values(installedHooks).some(groups => groups.some(hasWorkbuddyHookMarker))) return result("missing");
    const packageRoot = workbuddyHookPackageRoot(rootDir);
    const bundledDeclaration = await readInspectionFile(workbuddyHookDeclarationPath(packageRoot), signal);
    if (bundledDeclaration === undefined) return result("failed");
    const launcher = path.join("scripts", "rabi-hook.exe");
    const native = await readInspectionFile(path.join(packageRoot, launcher), signal) !== undefined;
    const expected = materializeHookDeclaration(readHookDeclaration(parseSettings(bundledDeclaration).hooks), installRoot, native);
    if (!Object.values(expected).some(groups => groups.length) || !Object.values(expected).every(groups => groups.every(hasWorkbuddyHookMarker))) {
      return result("failed");
    }
    const hookState = compareManagedHooks(installedHooks, expected);
    if (hookState === "failed") return result("failed");
    const entry = path.relative(installRoot, workbuddyHookEntryPath(installRoot));
    // These companions are imported unconditionally by the current Hook entry and client.
    const scripts = [entry, ...(native ? [launcher, path.join("scripts", "windows-hook-worker.mjs")] : []), ...["rabi-manager-client.mjs", "agent-hook-runtime.mjs", "timeout-settings.mjs", "windows-host-discovery.mjs"]
      .map(name => path.join(path.dirname(entry), "lib", name))];
    const contents: string[] = [];
    const scriptStates = await Promise.allSettled(scripts.map(async (script, index) => {
      const bundled = await readInspectionFile(path.join(packageRoot, script), signal);
      if (!bundled?.trim()) return "failed";
      const installed = await readInspectionFile(path.join(installRoot, script), signal);
      if (installed === undefined) return "missing";
      contents[index] = installed;
      return installed === bundled ? "ready" : "different";
    }));
    signal?.throwIfAborted();
    if (scriptStates.some(item => item.status === "rejected" || item.value === "failed")) return result("failed");
    if (scriptStates.some(item => item.status === "fulfilled" && item.value === "different")) {
      // The separately shipped 0.4.5 Windows bridge predates its inclusion in
      // the Host bundle. Match the complete reviewed runtime, never just a version.
      if (native && hookState === "ready" && createHash("sha256").update(JSON.stringify(contents)).digest("hex")
          === "56dcb30e99e6254104c6949bfc654a85492cbfecf5c5101bace0a525337fc8ab") return result("ready");
      return { hooks: { state: "failed", reason: "script_mismatch" } };
    }
    if (hookState === "missing" || scriptStates.some(item => item.status === "fulfilled" && item.value === "missing")) return result("missing");
    return result("ready");
  } catch {
    // A parse, permissions, or I/O error is not evidence of a missing configuration.
    // Do not return paths, process details, settings contents, or user hook commands.
    return result("failed");
  }
}
