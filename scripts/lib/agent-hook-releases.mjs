import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// An Agent trusts the whole plugin, including support files. Keep the exact
// shipped bytes independent of Manager releases, working-tree EOL and mtimes.
const lock = new URL("../agent-hook-releases.json", import.meta.url);
export const hookPackages = ["codex", "workbuddy", "antigravity", "dsh"].map(name => "rabi-" + name + "-context");

export async function hookRelease(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
  const files = entries.filter(e => e.isFile()).map(e =>
    path.relative(directory, path.join(e.parentPath, e.name)).replaceAll("\\", "/")).sort();
  if (entries.some(e => !e.isDirectory() && !e.isFile())) throw new Error("Hook packages cannot contain links.");
  const digest = createHash("sha256");
  for (const file of files) {
    const bytes = await fs.readFile(path.join(directory, file));
    digest.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return digest.digest("hex");
}

// Reproduce the reviewed text on both autocrlf and LF checkouts. Only the
// private build output is normalized. Never touch an Agent's plugin cache.
export async function materializeHookText(output, native) {
  const releases = JSON.parse(await fs.readFile(lock, "utf8"));
  for (const name of hookPackages) {
    const crlf = new Set(releases[name].crlf);
    if (native && name !== "rabi-workbuddy-context") {
      // Native declarations are emitted by JSON.stringify with LF.
      crlf.delete("hooks/hooks.json");
      crlf.delete("hooks.json");
    }
    const directory = path.join(output, "plugins", name);
    for (const entry of await fs.readdir(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name.endsWith(".exe")) continue;
      const file = path.join(entry.parentPath, entry.name);
      const relative = path.relative(directory, file).replaceAll("\\", "/");
      const source = await fs.readFile(file, "utf8");
      const normalized = source.replace(/\r?\n/g, crlf.has(relative) ? "\r\n" : "\n");
      if (source !== normalized) await fs.writeFile(file, normalized);
    }
  }
}

export async function checkHookReleases(output, native, releases = null) {
  const expected = releases ?? JSON.parse(await fs.readFile(lock, "utf8"));
  for (const name of hookPackages) {
    const variant = native && name !== "rabi-dsh-context" ? "windows" : "portable";
    if (await hookRelease(path.join(output, "plugins", name)) !== expected[name]?.[variant]) {
      throw new Error(name + " (" + variant + ") differs from the reviewed Hook release. Keep business changes in Manager. Review and version a bridge change separately.");
    }
  }
}

export async function checkIndependentHook(directory, name) {
  const expected = JSON.parse(await fs.readFile(lock, "utf8"));
  if (await hookRelease(directory) !== expected[name]?.portable) {
    throw new Error(name + " differs from the reviewed Hook release.");
  }
}
