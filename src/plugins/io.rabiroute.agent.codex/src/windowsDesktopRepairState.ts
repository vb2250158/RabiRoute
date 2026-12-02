import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

export function desktopRepairStateDirectory(): string {
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "RabiRoute", "codex-desktop-repair");
}

export async function activeDesktopRepairDirectory(stateDirectory = desktopRepairStateDirectory()): Promise<string | undefined> {
  try {
    const { revision } = JSON.parse(await readFile(path.join(stateDirectory, "active.json"), "utf8"));
    return typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) ? path.join(stateDirectory, `repair-${revision}`) : undefined;
  } catch { return undefined; }
}

export async function publishDesktopRepairRevision(stateDirectory: string, revision: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(revision)) throw new Error("Invalid Codex Desktop repair revision.");
  const candidate = path.join(stateDirectory, `active-${randomUUID()}.tmp`);
  try {
    await writeFile(candidate, JSON.stringify({ revision }), { flag: "wx", mode: 0o600 });
    await rename(candidate, path.join(stateDirectory, "active.json"));
  } finally {
    await unlink(candidate).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}
