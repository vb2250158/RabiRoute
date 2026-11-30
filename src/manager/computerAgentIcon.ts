import fs from "node:fs/promises";
import path from "node:path";
import { resolvePluginPackageFile } from "../plugin-kernel/packageLoader.js";

const assetDirectory = "web/assets";
const typeByExtension = new Map([
  [".png", "png"], [".jpg", "jpeg"], [".jpeg", "jpeg"], [".svg", "svg+xml"], [".ico", "x-icon"]
]);
const cache = new Map<string, Promise<string | undefined>>();

async function readPackageIcon(runtimeRoot: string): Promise<string | undefined> {
  try {
    const assets = await fs.readdir(path.join(runtimeRoot, assetDirectory), { withFileTypes: true });
    const icons = assets.filter(item => item.isFile() && typeByExtension.has(path.extname(item.name).toLowerCase()));
    if (icons.length !== 1) return undefined;
    const filename = icons[0]!.name;
    const file = await resolvePluginPackageFile(runtimeRoot, assetDirectory + "/" + filename);
    if ((await fs.stat(file)).size > 512 * 1024) return undefined;
    const bytes = await fs.readFile(file);
    return `data:image/${typeByExtension.get(path.extname(filename).toLowerCase())};base64,${bytes.toString("base64")}`;
  } catch {
    // An unavailable presentation asset must not prevent input.
    return undefined;
  }
}

/** Reuse the adapter card's packaged icon. The cache key is its immutable package root. */
export function readComputerAgentIcon(runtimeRoot: string): Promise<string | undefined> {
  const cached = cache.get(runtimeRoot);
  if (cached) return cached;
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const icon = readPackageIcon(runtimeRoot);
  cache.set(runtimeRoot, icon);
  return icon;
}
