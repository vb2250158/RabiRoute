import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AgentAdapterSetupSnapshot } from "./agentAdapterSetup.js";

// Store a display-only snapshot. No commands, paths, session data or installation authority.
export class AgentSetupCache {
  private readonly file: string;
  private revision = 0;
  private pending = Promise.resolve();

  constructor(root: string) {
    this.file = path.join(root, "data", "cache", "agent-end-setup.json");
  }

  begin() { return ++this.revision; }

  async save(snapshot: AgentAdapterSetupSnapshot, revision: number) {
    if (revision < this.revision || !Object.keys(snapshot.agents).length) return;
    const text = JSON.stringify(snapshot, (key, value) => key === "canInstall" ? undefined : value);
    this.pending = this.pending.then(async () => {
      if (revision < this.revision) return;
      await mkdir(path.dirname(this.file), { recursive: true });
      const temp = this.file + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temp, text, { flag: "wx", mode: 0o600 });
        await rename(temp, this.file);
      } finally { await unlink(temp).catch(() => {}); }
    }).catch(() => { /* A read-only cache directory must not break live reads. */ });
    return this.pending;
  }

  async read(types: ReadonlySet<string>): Promise<AgentAdapterSetupSnapshot> {
    const result: AgentAdapterSetupSnapshot = { presenceVersion: 1, agents: {} };
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8"));
      if (raw.presenceVersion !== 1) return result;
      for (const type of types) {
        const item = raw.agents?.[type];
        if (item?.installed !== true) continue;
        const status = (key: string) => {
          const state = item[key]?.state;
          return { state: ["ready", "missing", "unsupported", "unchecked", "approval_required", "restart_required", "failed"].includes(state) ? state : "unchecked" };
        };
        result.agents[type] = { installed: true, hooks: status("hooks"), mcp: status("mcp"), quota: status("quota") };
      }
    } catch { /* Absent or invalid cache. The live read is independent. */ }
    return result;
  }
}
