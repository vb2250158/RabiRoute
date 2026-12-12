import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { connectRepairedCodexOwner } from "./windowsDesktopRepairOwnerConnection.js";

type RepairActivation = { revision: string; launchId: string; packageId: string; previousRevision: string | null };
type VerifiedActivation = {
  owner: { desktop: { package: string }; launchId?: string };
  isCurrent(): Promise<boolean>;
  socket: { close(): void };
};
const validRevision = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function desktopRepairStateDirectory(): string {
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "RabiRoute", "codex-desktop-repair");
}

export async function activeDesktopRepairDirectory(stateDirectory = desktopRepairStateDirectory()): Promise<string | undefined> {
  try {
    const { revision } = JSON.parse(await readFile(path.join(stateDirectory, "active.json"), "utf8"));
    return validRevision(revision) ? path.join(stateDirectory, `repair-${revision}`) : undefined;
  } catch { return undefined; }
}

export async function publishDesktopRepairRevision(stateDirectory: string, revision: string): Promise<void> {
  if (!validRevision(revision)) throw new Error("Invalid Codex Desktop repair revision.");
  await writeState(stateDirectory, "active", { revision });
}

async function writeState(stateDirectory: string, name: "active" | "pending-activation", value: object): Promise<void> {
  const candidate = path.join(stateDirectory, `${name}-${randomUUID()}.tmp`);
  try {
    await writeFile(candidate, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(candidate, path.join(stateDirectory, `${name}.json`));
  } finally {
    await unlink(candidate).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

/** Preserve the approved launch identity across a Manager interruption. */
export async function stageDesktopRepairActivation(stateDirectory: string, activation: Omit<RepairActivation, "previousRevision">): Promise<void> {
  const previous = await activeDesktopRepairDirectory(stateDirectory);
  await writeState(stateDirectory, "pending-activation", {
    ...activation, previousRevision: previous ? path.basename(previous).slice("repair-".length) : null
  });
}

/** Finish the original approval only if its exact Windows owner already exists. */
export async function reconcileDesktopRepairActivation(stateDirectory: string, assertCurrent: () => void,
  connect: (directory: string, launchId: string) => Promise<VerifiedActivation | undefined> = connectRepairedCodexOwner): Promise<string | undefined> {
  const file = path.join(stateDirectory, "pending-activation.json");
  const read = () => readFile(file, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  const bytes = await read();
  if (!bytes) return undefined;
  let value: RepairActivation | null;
  try { value = JSON.parse(bytes); }
  catch { return undefined; }
  if (!value || !validRevision(value.revision) || value.previousRevision !== null && !validRevision(value.previousRevision)
    || typeof value.launchId !== "string" || !/^[a-f0-9-]{36}$/i.test(value.launchId)
    || typeof value.packageId !== "string" || !/^OpenAI\.Codex_.*__2p2nqsd0c76g0$/.test(value.packageId)) return undefined;
  const previous = value.previousRevision && path.join(stateDirectory, `repair-${value.previousRevision}`);
  if ((await activeDesktopRepairDirectory(stateDirectory) ?? null) !== previous) return undefined;
  const directory = path.join(stateDirectory, `repair-${value.revision}`);
  assertCurrent();
  const connection = await connect(directory, value.launchId);
  if (!connection) return undefined;
  try {
    if (connection.owner.launchId !== value.launchId || connection.owner.desktop.package !== value.packageId || !await connection.isCurrent()
      || (await activeDesktopRepairDirectory(stateDirectory) ?? null) !== previous || await read() !== bytes) return undefined;
    assertCurrent();
    if (directory !== previous) await publishDesktopRepairRevision(stateDirectory, value.revision);
    return value.revision;
  } finally {
    connection.socket.close();
  }
}
