import assert from "node:assert/strict";
import test from "node:test";
import { retryCanvasRevision, saveCanvasMediaDraft } from "../../src/plugins/io.rabiroute.manager.video/web/pages/videoDraftStorage";

const base = { revision: 3, title: "Canvas", value: { items: [{ id: "a", text: "before" }] } };
const edited = { items: [{ id: "a", text: "local edit" }] };

test("a media projection replay after a canvas event is not an edit, but a rename is", async t => {
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init?: RequestInit) => {
    writes.push(JSON.parse(String(init?.body)).title);
    return Response.json({ revision: base.revision + writes.length });
  });
  const saved = await saveCanvasMediaDraft("project", "canvas", base, structuredClone(base.value), base.title);
  assert.equal(saved.record.revision, base.revision);
  assert.deepEqual(writes, []);
  const renamed = await saveCanvasMediaDraft("project", "canvas", base, structuredClone(base.value), "Renamed");
  assert.equal(renamed.record.revision, base.revision + 1);
  assert.deepEqual(writes, ["Renamed"]);
});

test("a graph-only revision change retries media save against the current revision", async t => {
  const attempts: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ ...base, revision: 4 });
    const body = JSON.parse(String(init.body));
    attempts.push(body.revision);
    assert.deepEqual(body.value, edited);
    return body.revision === 3 ? Response.json({ message: "conflict" }, { status: 409 }) : Response.json({ revision: 5 });
  });
  const saved = await saveCanvasMediaDraft("project", "canvas", base, edited, base.title);
  assert.deepEqual(attempts, [3, 4]);
  assert.deepEqual(saved, { record: { ...base, revision: 5, value: edited }, recovered: true });
});

test("media conflicts preserve different remote edits and recognize an already saved draft", async t => {
  let puts = 0;
  let remote = { items: [{ id: "a", text: "remote edit" }] };
  t.mock.method(globalThis, "fetch", async (_url, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ ...base, value: remote, revision: 4 });
    puts++;
    return Response.json({ message: "conflict" }, { status: 409 });
  });
  await assert.rejects(saveCanvasMediaDraft("project", "canvas", base, edited, base.title), /当前编辑已留在此页/);
  assert.equal(puts, 1);
  remote = edited;
  const saved = await saveCanvasMediaDraft("project", "canvas", base, edited, base.title);
  assert.equal(puts, 2);
  assert.equal(saved.record.revision, 4);
});

test("a workflow edit reapplies its intent to the latest graph and retries only explicit conflicts", async () => {
  const conflict = Object.assign(new Error("conflict"), { status: 409 });
  const initial = { revision: 3, nodes: ["existing"] };
  const current = { revision: 4, nodes: ["existing", "remote"] };
  const result = await retryCanvasRevision(initial, async () => current, async record => {
    if (record === initial) throw conflict;
    return [...record.nodes, "local"];
  });
  assert.deepEqual(result, ["existing", "remote", "local"]);
  await assert.rejects(retryCanvasRevision(initial, async () => initial, async () => { throw conflict; }), conflict);
  await assert.rejects(retryCanvasRevision(initial, async () => assert.fail("unexpected read"), async () => {
    throw new Error("connection lost");
  }), /connection lost/);
});

test("a confirmed card deletion can change the media projection while other local edits save", async t => {
  const video = { id: "video", kind: "video", text: "deleted" };
  const audio = { id: "audio", kind: "audio", text: "before" };
  const before = {
    items: [video, audio], active: video.id, selected: [video.id],
    positions: { video: { x: 0, y: 0 }, audio: { x: 200, y: 0 } },
    drafts: [[video.id, { prompt: "Stored prompt" }]],
  };
  const projected = { ...before, items: [audio], active: "", selected: [], positions: { audio: before.positions.audio } };
  const remaining = { ...projected, items: [{ ...audio, text: "local" }], drafts: [] };
  let remote = projected;
  const writes: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ ...base, revision: 4, value: remote });
    const body = JSON.parse(String(init.body));
    writes.push(body.revision);
    assert.deepEqual(body.value, remaining);
    return body.revision === 3 ? Response.json({ message: "conflict" }, { status: 409 }) : Response.json({ revision: 5 });
  });
  const original = { ...base, value: before };
  const saved = await saveCanvasMediaDraft("project", "canvas", original, remaining, base.title);
  assert.equal(saved.record.revision, 5);
  assert.deepEqual(writes, [3, 4]);

  remote = { ...projected, items: [{ ...audio, text: "remote" }] };
  await assert.rejects(saveCanvasMediaDraft("project", "canvas", original, remaining, base.title), /当前编辑已留在此页/);
  assert.deepEqual(writes, [3, 4, 3]);
});
