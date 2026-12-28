import path from "node:path";
import type { ManagerWatchSnapshotResult } from "./managerWatchBrokerWorker.js";

export type PluginWatchSelection = Readonly<{
  packageRoots: readonly string[];
  versions: readonly string[];
  profileFiles: readonly string[];
}>;

function canonical(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

export function pluginVersionKey(id: string, version: string): string {
  return canonical(encodeURIComponent(id) + "/" + version);
}

/** Only catalog-relative paths are compared. Never construct disk paths from profile entries. */
export function pluginWatchRule(selection: PluginWatchSelection, root: string) {
  const directory = canonical(path.resolve(root));
  const layer = selection.packageRoots.findIndex(value => canonical(path.resolve(value)) === directory);
  const catalog = layer >= 0;
  const versions = new Set(selection.versions);
  const ids = new Set(selection.versions.map(key => key.split("/")[0]));
  const profiles = new Set(selection.profileFiles
    .filter(file => canonical(path.dirname(path.resolve(file))) === directory)
    .map(file => canonical(path.basename(file))));
  return {
    hasProfiles: profiles.size > 0,
    signature: JSON.stringify([catalog ? selection.versions : [], [...profiles]]),
    // Keep override and bundled files separate. A temporarily unavailable
    // directory must not make the other copy look like a new revision.
    snapshotKey: (group: string) => group && layer > 0 ? group + "/" + layer : group,
    // Empty string is the profile group. Undefined excludes unrelated packages and backups.
    group(relative: string, eventType?: string): string | undefined {
      const name = canonical(relative.replace(/\\/g, "/"));
      if (profiles.has(name)) return "";
      if (!catalog) return undefined;
      const [id, version, file] = name.split("/", 3);
      if (!id || !ids.has(id)) return undefined;
      // On Windows a file write also emits "change" for its parent directories.
      if (eventType === "change" && !file) return undefined;
      if (!version) return id;
      const key = id + "/" + version;
      return versions.has(key) ? key : undefined;
    }
  };
}

/** Commit a baseline only after a successful publication. A partial scan cannot prove deletion. */
export function pluginSnapshotConsumer(
  reload: (reuse: (id: string, version: string) => boolean) => Promise<void>
) {
  let previous: Map<string, string> | undefined;
  return async (result: ManagerWatchSnapshotResult): Promise<void> => {
    const next = new Map(Object.entries(result.pluginGroups ?? {}));
    if (previous) {
      if (result.partial) {
        for (const [key, digest] of previous) if (!next.has(key)) next.set(key, digest);
      }
      const changed = new Set([...next.keys(), ...previous.keys()]
        .filter(key => previous!.get(key) !== next.get(key))
        .map(key => key.split("/", 2).join("/")));
      if (changed.size) await reload((id, version) => !changed.has(pluginVersionKey(id, version)));
    }
    previous = next;
  };
}
