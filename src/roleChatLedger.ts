import fs from "node:fs";
import files from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export type RoleChatAttachment = {
  kind: "image" | "voice" | "file";
  name: string;
  url?: string;
  size?: number;
};

export type RoleChatMessage = {
  id: string;
  time: number;
  direction: "user" | "assistant";
  text: string;
  attachments: RoleChatAttachment[];
  replyToMessageId?: string;
  clientMessageId?: string;
};

export type RoleChatRow = RoleChatMessage & { cursor: number };
export type RoleChatPageOptions = { before?: number; after?: number; limit?: number };
export type RoleChatPage = { messages: RoleChatRow[]; hasMore: boolean };

export function roleChatPath(roleDir: string): string {
  return path.join(roleDir, "chat-history", "role-chat.sqlite");
}

export function roleChatAttachmentPath(roleDir: string, id: string): string {
  return path.join(path.dirname(roleChatPath(roleDir)), "attachments", id);
}

export const ROLE_CHAT_ATTACHMENT_LIMIT = 64 * 1024 * 1024;

export async function storeRoleChatAttachment(roleDir: string, input: Readable, assertCurrent: () => void = () => {}): Promise<string> {
  const directory = path.join(path.dirname(roleChatPath(roleDir)), "attachments");
  await files.mkdir(directory, { recursive: true });
  const workspace = await files.mkdtemp(path.join(directory, ".upload-"));
  const staged = path.join(workspace, "data");
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    await pipeline(input, new Transform({
      transform(chunk: Buffer, _encoding, complete) {
        bytes += chunk.length;
        if (bytes > ROLE_CHAT_ATTACHMENT_LIMIT) {
          complete(Object.assign(new Error("The attachment exceeds 64 MiB."), { statusCode: 413 }));
          return;
        }
        hash.update(chunk);
        complete(null, chunk);
      }
    }), fs.createWriteStream(staged, { flags: "wx", flush: true }));
    if (!bytes) throw Object.assign(new Error("The attachment is empty."), { statusCode: 400 });
    const id = hash.digest("hex");
    assertCurrent();
    try {
      await files.link(staged, roleChatAttachmentPath(roleDir, id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    return id;
  } finally {
    await files.unlink(staged).catch(() => undefined);
    await files.rmdir(workspace);
  }
}

/** Copies accepted client files into the role archive so Relay retention cannot expire history. */
export async function archiveRoleChatAttachment(roleDir: string, roleId: string, source: string,
  attachment: Omit<RoleChatAttachment, "url">): Promise<RoleChatAttachment> {
  const id = await storeRoleChatAttachment(roleDir, fs.createReadStream(source));
  return { ...attachment, url: `/api/roles/${encodeURIComponent(roleId)}/role-chat/attachments/${id}` };
}

/** Gateway children retain their standard source IDs, including existing Agent replies. */
export async function wakeRoleChatOwner(roleId: string, messageId: string, base = process.env.GATEWAY_MANAGER_URL): Promise<void> {
  if (!base) return;
  const manager = new URL(base);
  if (!["127.0.0.1", "[::1]", "localhost"].includes(manager.hostname)) return;
  const response = await fetch(new URL(`/api/roles/${encodeURIComponent(roleId)}/role-chat/changed`, manager), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: messageId }),
    redirect: "error", signal: AbortSignal.timeout(2500)
  });
  if (!response.ok) throw new Error(`Role chat wake-up failed (HTTP ${response.status}).`);
}

function readRow(value: Record<string, unknown>): RoleChatRow {
  return { ...(JSON.parse(String(value.message)) as RoleChatMessage), cursor: Number(value.cursor) };
}

export function readRoleChat(
  roleDir: string,
  { before, after, limit = 40 }: RoleChatPageOptions = {}
): RoleChatPage {
  const file = roleChatPath(roleDir);
  if (!fs.existsSync(file)) return { messages: [], hasMore: false };
  const take = Math.max(1, Math.min(100, Math.trunc(limit) || 40));
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    // A newly created database can be opened by readers before its first write.
    if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'messages'").get()) {
      return { messages: [], hasMore: false };
    }
    const rows = after !== undefined
      ? database.prepare("SELECT cursor, message FROM messages WHERE cursor > ? ORDER BY cursor LIMIT ?").all(after, take + 1)
      : before !== undefined
        ? database.prepare("SELECT cursor, message FROM messages WHERE cursor < ? ORDER BY cursor DESC LIMIT ?").all(before, take + 1)
        : database.prepare("SELECT cursor, message FROM messages ORDER BY cursor DESC LIMIT ?").all(take + 1);
    const messages = rows.slice(0, take).map(readRow);
    if (after === undefined) messages.reverse();
    return { messages, hasMore: rows.length > take };
  } finally {
    database.close();
  }
}

export function findRoleChatMessage(roleDir: string, id: string): RoleChatRow | undefined {
  const file = roleChatPath(roleDir);
  if (!fs.existsSync(file)) return undefined;
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'messages'").get()) return undefined;
    const row = database.prepare("SELECT cursor, message FROM messages WHERE id = ?").get(id);
    return row && readRow(row);
  } finally {
    database.close();
  }
}

export function appendRoleChat(roleDir: string, message: RoleChatMessage): { row: RoleChatRow; inserted: boolean } {
  const file = roleChatPath(roleDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  try {
    database.exec(`
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS messages (
        cursor INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        message TEXT NOT NULL
      );
    `);
    const result = database.prepare("INSERT OR IGNORE INTO messages (id, message) VALUES (?, ?)")
      .run(message.id, JSON.stringify(message));
    const stored = database.prepare("SELECT cursor, message FROM messages WHERE id = ?").get(message.id);
    if (!stored) throw new Error("Role chat message was not recorded.");
    return { row: readRow(stored), inserted: result.changes !== 0 };
  } finally {
    database.close();
  }
}
