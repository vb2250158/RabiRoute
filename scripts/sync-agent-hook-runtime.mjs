import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Plugins can be installed without the repository. Keep one reviewed source
// and verify all standalone copies before publishing any package.
const source = new URL("./lib/agent-hook-runtime.mjs", import.meta.url);
const adapters = ["codex", "workbuddy", "antigravity", "dsh"];
export async function syncHookRuntime(check = false) {
  const policy = new URL("../apps/rabi-agent/lib/agent-hook-policy.mjs", import.meta.url);
  const read = async file => (await fs.readFile(file, "utf8")).replaceAll("\r\n", "\n");
  const [runtime, sdk] = await Promise.all([read(source), read(policy)]);
  const bundled = runtime.replace(/^import .* from ".*\/agent-hook-policy\.mjs";$/m, () => sdk);
  const tracker = await read(new URL("../apps/rabi-agent/lib/dsh-turn-tracker.mjs", import.meta.url));
  const output = new URL("../src/plugins/rabi-dsh-context/dsh-turn-tracker.mjs", import.meta.url);
  if (!check) await fs.writeFile(output, tracker);
  else if (await read(output) !== tracker) throw new Error("Stale DSH turn tracker. Run node scripts/sync-agent-hook-runtime.mjs.");
  for (const name of adapters) {
    const code = name === "dsh" ? sdk : bundled;
    const folder = name === "dsh" ? "" : "scripts/lib/";
    const target = new URL(`../src/plugins/rabi-${name}-context/${folder}agent-hook-runtime.mjs`, import.meta.url);
    if (!check) await fs.writeFile(target, code);
    else if ((await fs.readFile(target, "utf8")).replaceAll("\r\n", "\n") !== code) {
      throw new Error(`Stale Hook runtime for ${name}. Run node scripts/sync-agent-hook-runtime.mjs.`);
    }
  }
}
if (fileURLToPath(import.meta.url) === process.argv[1]) await syncHookRuntime(process.argv.includes("--check"));
