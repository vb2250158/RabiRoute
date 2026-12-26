import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import { parse } from "@vue/compiler-sfc";
import { createRoleChatDraft, useRoleChatDrafts } from "../../src/plugins/io.rabiroute.manager.core/web/components/roleChatDraft";

const local = JSON.stringify(["", "same-role"]);
const peer = JSON.stringify(["remote", "same-role"]);
const file = (name: string, type = "text/plain") => new File([name], name, { type });

function workspace(t: test.TestContext) {
  const roles = shallowRef([{ key: local }, { key: peer }]);
  const selected = ref<string | undefined>(local);
  const account = ref<string | null | undefined>();
  const scope = effectScope();
  t.after(() => scope.stop());
  const current = scope.run(() => useRoleChatDrafts(() => roles.value, () => selected.value, () => account.value))!;
  async function open(key: string) {
    selected.value = key;
    await nextTick();
    return current.value!;
  }
  return { roles, current, account, open, close: () => scope.stop() };
}

function api(respond: (suffix: string, init: RequestInit) => unknown) {
  return async <T>(suffix: string, init: RequestInit) => await respond(suffix, init) as T;
}

test("role chat keeps keystrokes outside the history render and refreshes from the current draft's receipt", () => {
  const components = new URL("../../src/plugins/io.rabiroute.manager.core/web/components/", import.meta.url);
  const view = parse(fs.readFileSync(new URL("RoleChatConversation.vue", components), "utf8")).descriptor;
  assert.match(view.template!.content, /<RoleChatComposer :draft="draft"/);
  assert.doesNotMatch(view.template!.content, /v-textarea|draft\.state\.(text|files)/);
  assert.match(view.scriptSetup!.content, /watch\(\(\) => draft\.state\.receipt/);
  const composer = parse(fs.readFileSync(new URL("RoleChatComposer.vue", components), "utf8")).descriptor;
  // Vuetify hides closed, uncontrolled chips even when the next file reuses the same index.
  assert.match(composer.template!.content, /<v-chip\b[^>]*:model-value="true" @update:model-value=/);
});

test("removing a long filename from a full tray preserves the other attachment names and upload order", async () => {
  const draft = createRoleChatDraft();
  const files = Array.from({ length: 8 }, (_, i) => file("长文件名".repeat(20) + i + ".txt"));
  draft.addFiles(files);
  draft.removeFile(1);
  const expected = files.filter((_, i) => i !== 1);
  let uploaded = 0;
  await draft.send(api((suffix, init) => {
    if (suffix) {
      assert.equal(init.body, expected[uploaded]);
      return { id: String(++uploaded) };
    }
    const message = JSON.parse(String(init.body));
    assert.deepEqual(message.attachments.map((item: { name: string }) => item.name), expected.map(f => f.name));
    return { delivery: "delivered" };
  }));
  assert.equal(uploaded, expected.length);
  assert.equal(draft.state.error, "");
  assert.equal(draft.state.files.length, 0);
});

test("same role IDs on two devices retain separate in-memory drafts and files only in their own workspace", async t => {
  const { current, open } = workspace(t);
  const a = current.value!, image = file("one.png", "image/png");
  a.edit("unsent A");
  a.addFiles([image]);
  const b = await open(peer);
  assert.equal(b.state.text, "");
  assert.deepEqual(b.state.files, []);
  b.edit("unsent B");
  assert.equal(await open(local), a);
  assert.equal(a.state.text, "unsent A");
  assert.equal(a.state.files[0], image);
  assert.equal((await open(peer)).state.text, "unsent B");
  assert.equal(workspace(t).current.value!.state.text, "");
});

test("a returning role waits for its own POST and keeps edits and pasted files made during the send", async t => {
  const { current, open } = workspace(t);
  const a = current.value!, image = file("one.png", "image/png"), audio = file("new.wav", "audio/wav");
  a.edit("first");
  a.addFiles([image]);
  const post = Promise.withResolvers<{ delivery: string }>();
  const calls: string[] = [];
  let id = "";
  const request = api((suffix, init) => {
    calls.push(suffix);
    assert.equal(init.method, "POST");
    if (suffix) {
      assert.equal(init.body, image);
      return { id: "image-id" };
    }
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.attachments, [{ id: "image-id", kind: "image", name: "one.png" }]);
    assert.equal(body.text, "first");
    id = body.id;
    return post.promise;
  });
  const pending = a.send(request);
  const b = await open(peer);
  b.edit("B is still typing");
  const returned = await open(local);
  assert.equal(returned.state.sending, true);
  await returned.send(request);
  returned.edit("second");
  returned.addFiles([audio]);
  post.resolve({ delivery: "delivered" });
  await pending;
  assert.deepEqual(calls, ["/attachments", ""]);
  assert.equal(returned.state.receipt, id);
  assert.equal(returned.state.text, "second");
  assert.deepEqual(returned.state.files, [audio]);
  assert.equal(returned.state.sending, false);
  assert.equal(b.state.text, "B is still typing");
  assert.equal(b.state.receipt, "");
});

test("a late failure stays with its role and retrying the same payload retains its idempotency key", async t => {
  const { current, open } = workspace(t);
  const a = current.value!;
  const post = Promise.withResolvers<never>();
  const ids: string[] = [];
  const request = api((_, init) => {
    ids.push(JSON.parse(String(init.body)).id);
    return ids.length === 1 ? post.promise : { delivery: "recorded" };
  });
  a.edit("retry me");
  const pending = a.send(request);
  const b = await open(peer);
  b.edit("other");
  post.reject(new Error("temporary failure"));
  await pending;
  assert.equal(b.state.error, "");
  assert.equal(b.state.text, "other");
  const returned = await open(local);
  assert.equal(returned.state.error, "temporary failure");
  assert.equal(returned.state.text, "retry me");
  returned.edit("temporary edit");
  returned.edit("retry me ");
  await returned.send(request);
  assert.match(ids[0], /^web-/);
  assert.deepEqual(ids, [ids[0], ids[0]]);
  assert.equal(returned.state.error, "");
  assert.equal(returned.state.text, "");
});

test("edited text and removed files invalidate retries, while a saved unconfirmed message is not resent", async () => {
  const draft = createRoleChatDraft(), ids: string[] = [];
  draft.edit("first");
  draft.addFiles([file("first.txt"), file("second.txt")]);
  const request = api((suffix, init) => {
    if (suffix) return { id: (init.body as File).name };
    const body = JSON.parse(String(init.body));
    ids.push(body.id);
    if (ids.length < 3) throw new Error("offline");
    assert.deepEqual(body.attachments, [{ id: "second.txt", kind: "file", name: "second.txt" }]);
    return { delivery: "unconfirmed" };
  });
  await draft.send(request);
  draft.edit("second");
  await draft.send(request);
  draft.removeFile(0);
  await draft.send(request);
  await draft.send(request);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  assert.equal(draft.state.unconfirmed, true);
  assert.equal(draft.state.receipt, ids[2]);
  assert.deepEqual(draft.state.files, []);
});

test("catalog removal aborts an old upload even when the deleted role is re-created under the same ID", async t => {
  const { roles, current, open } = workspace(t);
  const a = current.value!;
  a.addFiles([file("private.txt")]);
  const upload = Promise.withResolvers<{ id: string }>();
  const calls: string[] = [];
  let signal: AbortSignal | undefined;
  const pending = a.send(api((suffix, init) => {
    signal = init.signal!;
    calls.push(suffix);
    return upload.promise;
  }));
  await open(peer);
  roles.value = [{ key: peer }];
  await nextTick();
  assert.equal(signal?.aborted, true);
  assert.deepEqual(a.state.files, []);
  roles.value = [{ key: local }, { key: peer }];
  const fresh = await open(local);
  fresh.edit("replacement");
  upload.resolve({ id: "old" });
  await pending;
  assert.deepEqual(calls, ["/attachments"]);
  assert.notEqual(fresh.key, a.key);
  assert.equal(fresh.state.text, "replacement");
  assert.equal(fresh.state.error, "");
});

test("first account discovery preserves typing, logout and account changes retire active and background drafts", async t => {
  const { account, current, open } = workspace(t);
  const a = current.value!;
  a.edit("before initial account load");
  account.value = "one";
  assert.equal(current.value, a);
  const b = await open(peer);
  b.addFiles([file("private.txt")]);
  const result = Promise.withResolvers<{ delivery: string }>();
  const pending = a.send(api(() => result.promise));
  account.value = "two";
  assert.notEqual(current.value, b);
  assert.deepEqual(b.state.files, []);
  assert.equal(a.state.text, "");
  const replacement = await open(local);
  replacement.edit("different account");
  result.resolve({ delivery: "unconfirmed" });
  await pending;
  assert.equal(a.state.receipt, "");
  assert.equal(replacement.state.text, "different account");
  assert.equal(replacement.state.unconfirmed, false);
  account.value = null;
  assert.equal(current.value!.state.text, "");
  assert.notEqual(current.value, replacement);
});

test("closing the workspace drops background attachments and stops old uploads from posting", async t => {
  const { current, open, close } = workspace(t);
  const a = current.value!;
  a.addFiles([file("old.txt")]);
  const upload = Promise.withResolvers<{ id: string }>();
  const calls: string[] = [];
  const pending = a.send(api(suffix => { calls.push(suffix); return upload.promise; }));
  const b = await open(peer);
  b.edit("not persisted");
  close();
  assert.equal(current.value, undefined);
  assert.equal(b.state.text, "");
  assert.deepEqual(a.state.files, []);
  upload.resolve({ id: "retired" });
  await pending;
  assert.deepEqual(calls, ["/attachments"]);
  assert.equal(a.state.receipt, "");
});

test("editing while a POST fails preserves the new topic and sends it with a different ID", async () => {
  const draft = createRoleChatDraft();
  const post = Promise.withResolvers<never>();
  const bodies: Array<{ text: string; id: string }> = [];
  const request = api((_, init) => {
    bodies.push(JSON.parse(String(init.body)));
    return bodies.length === 1 ? post.promise : { delivery: "delivered" };
  });
  draft.edit("old topic");
  const pending = draft.send(request);
  draft.edit("new topic");
  post.reject(new Error("offline"));
  await pending;
  assert.equal(draft.state.text, "new topic");
  assert.equal(draft.state.error, "offline");
  await draft.send(request);
  assert.notEqual(bodies[0].id, bodies[1].id);
  assert.deepEqual(bodies.map(body => body.text), ["old topic", "new topic"]);
  assert.equal(draft.state.error, "");
});
