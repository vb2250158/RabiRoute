import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CopilotSessionEntry } from "@rabiroute/host-api/agentAdapters/managerTypes";

export function copilotSessionHome(): string {
  return process.env.COPILOT_HOME?.trim() || path.join(os.homedir(), ".copilot");
}

const FULL_SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SESSION_READ_CONCURRENCY = 4;

function yamlValue(text: string, key: string): string | undefined {
  const value = text.match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"))?.[1].trim();
  if (!value) return undefined;
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) as string; } catch { return value.slice(1, -1); }
  }
  return value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : value;
}

type NativeCopilotSession = CopilotSessionEntry & { directory: string };
export type CopilotSessionCheck = (session: Pick<CopilotSessionEntry, "id" | "cwd">) => void;

async function readCopilotSessionDirectory(parent: string, directory: string, signal?: AbortSignal): Promise<NativeCopilotSession | undefined> {
  if (!FULL_SESSION_ID.test(directory)) return;
  try {
    const text = await fs.readFile(path.join(parent, directory, "workspace.yaml"), { encoding: "utf8", signal });
    const id = yamlValue(text, "id");
    if (!id || id.toLowerCase() !== directory.toLowerCase()) return;
    return {
      id,
      directory,
      name: yamlValue(text, "name") || id,
      cwd: yamlValue(text, "cwd"),
      updatedAt: yamlValue(text, "updated_at"),
      userNamed: yamlValue(text, "user_named") === "true"
    };
  } catch {
    return;
  }
}

export async function readCopilotSessions(home = copilotSessionHome(), signal?: AbortSignal, threadId?: string): Promise<NativeCopilotSession[]> {
  signal?.throwIfAborted();
  const target = threadId?.toLowerCase();
  const parent = path.join(home, "session-state");
  const entries = await fs.readdir(parent, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    signal?.throwIfAborted();
    // A failed refresh must leave the host's last known directory intact.
    if (error.code === "ENOENT") return [];
    throw error;
  });
  signal?.throwIfAborted();
  // Keep every case variant for the native duplicate-ID check, even on a targeted lookup.
  const directories = entries.filter(entry => entry.isDirectory() && FULL_SESSION_ID.test(entry.name)
    && (target === undefined || entry.name.toLowerCase() === target));
  const sessions: (NativeCopilotSession | undefined)[] = [];
  let next = 0;
  // Preserve directory order and drain started reads before reporting cancellation.
  await Promise.all(Array.from({ length: Math.min(SESSION_READ_CONCURRENCY, directories.length) }, async () => {
    while (!signal?.aborted && next < directories.length) {
      const index = next++;
      sessions[index] = await readCopilotSessionDirectory(parent, directories[index].name, signal);
    }
  }));
  signal?.throwIfAborted();
  return sessions.filter((session): session is NativeCopilotSession => session !== undefined);
}

function normalizeWorkspace(value: string | undefined): string {
  const normalized = value ? path.resolve(value).replace(/\\/g, "/").replace(/\/$/, "") : "";
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export async function resolveCopilotSessionId(
  input: { id?: string; name?: string; cwd?: string; home?: string },
  signal?: AbortSignal,
  assertResolved?: CopilotSessionCheck
): Promise<string> {
  signal?.throwIfAborted();
  const parent = path.join(input.home ?? copilotSessionHome(), "session-state");
  if (input.id) {
    const exact = await readCopilotSessionDirectory(parent, input.id, signal);
    signal?.throwIfAborted();
    if (exact?.id) {
      // Only a guarded native send binds the original workspace. Routes resume by ID.
      assertResolved?.(exact);
      return exact.id;
    }
    throw new Error("找不到原 GitHub Copilot CLI 会话。请在 Copilot CLI 打开该会话，刷新列表后重新选择。");
  }
  if (!input.name) return "";
  const workspace = normalizeWorkspace(input.cwd);
  const name = input.name.toLowerCase();
  const matches = (await readCopilotSessions(input.home, signal))
    .filter(session => session.name.toLowerCase() === name && (!workspace || normalizeWorkspace(session.cwd) === workspace));
  if (matches.length === 1 && matches[0].id) return matches[0].id;
  // Old Routes used this implicit label for a new session, so preserve that path
  // when the profile has no session under it.
  if (matches.length === 0 && name === "copilot cli") return "";
  if (matches.length > 1) {
    throw new Error("当前目录有多个同名 GitHub Copilot CLI 会话。请刷新列表并选择完整会话 ID。");
  }
  throw new Error("当前目录未找到旧配置指定的 GitHub Copilot CLI 会话。请刷新会话并选择现有目标，或清空绑定后新建。");
}
