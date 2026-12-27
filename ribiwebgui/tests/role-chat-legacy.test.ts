import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { parse } from "@vue/compiler-sfc";
import { readRoleChatPreview } from "../../src/plugins/io.rabiroute.manager.core/web/components/roleChatPreview";

const components = new URL("../../src/plugins/io.rabiroute.manager.core/web/components/", import.meta.url);
const target = { source: "", roleId: "Fixture" };
const nativePath = "/api/roles/Fixture/role-chat?summary=true";
const originalPath = "/api/roles/Fixture/chat-history?limit=1&summary=true&metadata=recorded";

test("a native preview performs one read and keeps a role-owned attachment-only summary", async t => {
  const read = t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: { messages: [{
    id: "web-1", text: "", time: 1, attachments: [{ name: "fixture.zip" }]
  }] } }));
  const result = await readRoleChatPreview(target, new AbortController().signal);
  assert.deepEqual(result, { text: "fixture.zip", receivedAt: new Date(1).toISOString(), source: "ledger" });
  assert.equal(read.mock.callCount(), 1);
  assert.equal(read.mock.calls[0]?.arguments[0], nativePath);
});

test("an empty or unavailable native API falls back to precisely one original read", async t => {
  for (const status of [200, 404]) {
    const response = status === 200 ? Response.json({ code: 0, data: { messages: [] } }) : new Response(null, { status });
    const read = t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
      assert.equal(init?.method, undefined);
      if (path === nativePath) return response;
      assert.equal(path, originalPath);
      return Response.json({ code: 0, data: { entries: [{ id: "legacy-1", text: "older\n history", receivedAt: "2026-12-09T12:00:00Z",
        taskUrl: "/fixture", kind: "user_delivery" }] } });
    });
    try {
      assert.deepEqual(await readRoleChatPreview(target, new AbortController().signal),
        { text: "older history", receivedAt: "2026-12-09T12:00:00Z", source: "archive" });
      assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [nativePath, originalPath]);
    } finally { read.mock.restore(); }
  }
});

test("permission and temporary native errors do not trigger a second source request", async t => {
  for (const status of [401, 403, 503]) {
    const read = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
    try {
      await assert.rejects(readRoleChatPreview(target, new AbortController().signal), { status });
      assert.equal(read.mock.callCount(), 1);
    } finally { read.mock.restore(); }
  }
});

test("an abort between the native and original source prevents a second request", async t => {
  const abort = new AbortController();
  const read = t.mock.method(globalThis, "fetch", async () => {
    abort.abort();
    return new Response(null, { status: 404 });
  });
  await assert.rejects(readRoleChatPreview(target, abort.signal), { name: "AbortError" });
  assert.equal(read.mock.callCount(), 1);
});

test("the role chat lazy-mounts the original read-only history with the same role and peer source", async () => {
  const file = await fs.readFile(new URL("RoleChatConversation.vue", components), "utf8");
  const { descriptor, errors } = parse(file);
  assert.deepEqual(errors, []);
  const template = descriptor.template!.content;
  assert.match(template, /<v-tab [^>]+value="archive"[^>]+>/);
  assert.match(template, /<PersonaChatHistory v-if="archiveVisited" :role-id="roleId" [^>]+:active="archiveActive"/);
  assert.match(template, /<v-btn :to="archiveLocation"/);
  const script = descriptor.scriptSetup!.content;
  assert.match(script, /providePersonaService\(props.source\)/);
  assert.match(script, /path: roleMessageHistoryPath\(props.roleId\), query: props.source \? \{ source: props.source \}/);
  assert.match(script, /syncArchiveSubscription\(active && tab.value === "archive"\)/);
  assert.match(script, /const chatting = active && tab.value === "chat"/);
  assert.match(script, /setClockActive\(chatting\)/);
  assert.match(script, /if \(!chatting\)/);
});
