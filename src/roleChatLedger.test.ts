import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { appendRoleChat, findRoleChatMessage, readRoleChat, roleChatAttachmentPath, storeRoleChatAttachment, type RoleChatMessage } from "./roleChatLedger.js";

test("one role archive deduplicates concurrent client retries and pages in commit order", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-role-chat-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const role = path.join(root, "First");
  const other = path.join(root, "Second");
  assert.deepEqual(readRoleChat(role), { messages: [], hasMore: false });
  const row = (id: string, time: number, direction: RoleChatMessage["direction"] = "user") =>
    ({ id, time, direction, text: id, attachments: [] });
  const first = appendRoleChat(role, row("phone-1", 500)).row;
  appendRoleChat(role, row("web-1", 400));
  const third = appendRoleChat(role, row("reply-1", 800, "assistant")).row;
  assert.deepEqual(appendRoleChat(role, row("phone-1", 900)), { row: first, inserted: false });
  assert.deepEqual(readRoleChat(role, { limit: 1 }), { messages: [third], hasMore: true });
  assert.deepEqual(readRoleChat(role, { before: third.cursor }).messages.map(item => item.id), ["phone-1", "web-1"]);
  assert.deepEqual(readRoleChat(role, { after: first.cursor, limit: 1 }),
    { messages: [findRoleChatMessage(role, "web-1")], hasMore: true });
  assert.deepEqual(readRoleChat(other).messages, []);
});

test("chat attachments are content-addressed within a role and support attachment-only messages", async t => {
  const role = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-role-chat-file-"));
  t.after(() => fs.rm(role, { recursive: true, force: true }));
  const data = Buffer.from("role chat fixture");
  const [id, retry] = await Promise.all([
    storeRoleChatAttachment(role, Readable.from([data])),
    storeRoleChatAttachment(role, Readable.from([data]))
  ]);
  assert.equal(id, retry);
  assert.deepEqual(await fs.readFile(roleChatAttachmentPath(role, id)), data);
  const attachment = { kind: "file" as const, name: "fixture.txt", url: `/api/roles/test/role-chat/attachments/${id}` };
  appendRoleChat(role, { id: "web-attachment", direction: "user", time: 1, text: "", attachments: [attachment] });
  assert.deepEqual(readRoleChat(role).messages[0]?.attachments, [attachment]);
});
