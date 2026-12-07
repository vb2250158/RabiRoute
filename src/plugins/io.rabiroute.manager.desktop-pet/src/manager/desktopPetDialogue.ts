import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";

const groups = ["openers", "fallbacks", "work"] as const;
const maximumBytes = 64 * 1024;
type Line = string | string[];

export type DesktopPetDialogue = {
  openers: Record<string, Line>;
  fallbacks: Record<string, Line>;
  work?: Record<string, Line>;
  idle?: string[];
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function lines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap(item =>
    typeof item === "string" && item.trim() ? [item.trim().slice(0, 1000)] : []))].slice(0, 20);
}

function normalize(value: unknown): DesktopPetDialogue {
  const config = object(value);
  const dialogue: DesktopPetDialogue = { openers: {}, fallbacks: {} };
  for (const group of groups) {
    if (config[group] === undefined) continue;
    dialogue[group] = Object.fromEntries(Object.entries(object(config[group])).flatMap<readonly [string, Line]>(([key, value]) => {
      if (typeof value === "string" && value.trim()) return [[key, value.trim().slice(0, 1000)] as const];
      const pool = lines(value);
      return pool.length ? [[key, pool] as const] : [];
    }));
  }
  if (Array.isArray(config.idle)) dialogue.idle = lines(config.idle);
  return dialogue;
}

function decode(roleId: string, raw: string | null) {
  if (raw === null || Buffer.byteLength(raw) > maximumBytes) {
    return { revision: null, config: {}, dialogue: normalize({}) };
  }
  let config = {};
  try {
    const candidate = object(JSON.parse(raw.replace(/^\uFEFF/u, "")));
    if (candidate.schemaVersion === 1 && candidate.personaId === roleId) config = candidate;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { revision: digest(raw), config, dialogue: normalize(config) };
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function dialoguePath(roleDir: string): string {
  return path.join(roleDir, "desktop-pet", "dialogue.json");
}

export async function readDesktopPetDialogue(roleId: string, roleDir: string): Promise<DesktopPetDialogue> {
  return (await desktopPetDialogueSnapshot(roleId, roleDir)).dialogue;
}

export async function desktopPetDialogueSnapshot(roleId: string, roleDir: string) {
  const file = dialoguePath(roleDir);
  let raw: string | null = "";
  try {
    raw = (await fs.promises.stat(file)).size > maximumBytes ? null : await fs.promises.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const { dialogue, revision } = decode(roleId, raw);
  return { personaId: roleId, dialogue, revision };
}

export function saveDesktopPetDialogue(roleId: string, roleDir: string, body: unknown) {
  const { revision, dialogue: value } = object(body);
  if (typeof revision !== "string" || value !== object(value)) throw new Error("台词或版本无效。");
  const file = dialoguePath(roleDir);
  const dialogue = normalize(value);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    let raw: string | null = "";
    try {
      raw = fs.statSync(file).size > maximumBytes ? null : fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const current = decode(roleId, raw);
    if (revision !== current.revision) {
      throw Object.assign(new Error("台词已在别处修改。请重新读取后再保存。"), { status: 409 });
    }
    // Preserve data written by a newer client that this editor does not know about.
    const serialized = JSON.stringify({ ...current.config, ...dialogue, schemaVersion: 1, personaId: roleId }, null, 2) + "\n";
    if (Buffer.byteLength(serialized) > maximumBytes) throw new Error("台词设置超过 64 KB。");
    atomicWriteFileSync(file, serialized);
    return { personaId: roleId, dialogue, revision: digest(serialized) };
  });
}
