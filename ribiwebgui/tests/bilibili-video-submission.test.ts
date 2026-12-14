import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

const component = new URL("../../src/plugins/io.rabiroute.endpoint.bilibili/web/BilibiliVideoSubmission.vue", import.meta.url);
const { descriptor } = parse(readFileSync(component, "utf8"));
const id = "video-submission";
const js = transformSync(compileScript(descriptor, { id }).content, { loader: "ts", format: "cjs" }).code;

function setup(t: TestContext) {
  const vue = createRequire(component)("vue");
  const props = vue.reactive({ routeId: "fixture", accountRef: "CREATOR", inboxUid: "11" });
  const requests: Array<{ endpoint: string; body: any }> = [];
  const profile = { name: "creator", openId: "fixture-app-id" };
  const result = {
    profile, "video-categories": { items: [{ id: 12, parentName: "parent", name: "child" }] },
    "video-inspection": { bytes: 123, sha256: "a".repeat(64) },
    "video-uploads": { uploadRef: "fixture-upload", expiresAt: new Date(Date.now() + 60_000).toISOString() },
    videos: { resourceId: "draft", requestId: "original" } as Record<string, unknown>
  };
  const module = { exports: {} as any };
  vm.runInNewContext(js, {
    module, require: (name: string) => name === "vue" ? vue : { useI18n: () => ({ t: (text: string) => text }) },
    async fetch(url: string, options: RequestInit) {
      const endpoint = url.split("/").pop() as keyof typeof result;
      assert.equal(url, "/api/bilibili/accounts/CREATOR/" + endpoint);
      requests.push({ endpoint, body: options.body && JSON.parse(String(options.body)) });
      return Response.json({ code: 0, ...result[endpoint] });
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const model = scope.run(() => module.exports.default.setup(props, { expose() {} }));
  return { model, requests, props, result };
}

test("Bilibili inspects only relative paths and requires a separate confirmation before submitting a video", async t => {
  assert.deepEqual(compileTemplate({ filename: component.pathname, source: descriptor.template!.content, id }).errors, []);
  const { model, requests } = setup(t);
  const d = model.draft.value;
  await model.execute("verify");
  assert.equal(model.choices.value[0].title, "parent / child");
  d.file = "../bad.mp4";
  await model.execute("inspect");
  assert.equal(requests.length, 2);
  d.file = "first.mp4";
  await model.execute("inspect");
  d.file = "allowed/final.flv";
  await model.execute("upload");
  assert.equal(requests.length, 3);
  await model.execute("inspect");
  await Promise.all([model.execute("upload"), model.execute("upload")]);
  assert.deepEqual(requests.filter(r => r.endpoint === "video-uploads").map(r => r.body),
    [{ relativePath: d.file, sha256: "a".repeat(64) }]);
  Object.assign(d, { title: "First", tags: "A，B", category: 12, copyright: 2 });
  assert.equal(model.submission.value, undefined);
  d.source = "source";
  d.confirmed = true;
  d.title = "Updated";
  await model.execute("submit");
  assert.ok(!requests.some(r => r.endpoint === "videos"));
  d.confirmed = true;
  await Promise.all([model.execute("submit"), model.execute("submit")]);
  assert.deepEqual(requests.filter(r => r.endpoint === "videos").map(r => r.body),
    [{ uploadRef: "fixture-upload", title: "Updated", description: "", category: 12,
      tags: ["A", "B"], copyright: 2, allowReprint: false, repostSource: "source" }]);
  assert.equal(d.resourceId, "draft");
});

test("Bilibili checks account changes before writing and discards stale actions on route switches", async t => {
  const { model, requests, props, result } = setup(t);
  await model.execute("verify");
  model.draft.value.file = "first.mp4";
  await model.execute("inspect");
  result.profile.openId = "different-account";
  await model.execute("upload");
  assert.equal(model.draft.value.profile, undefined);
  await model.execute("verify");
  model.draft.value.file = "second.mp4";
  await model.execute("inspect");
  const action = model.execute("upload");
  props.routeId = "replacement";
  await action;
  assert.equal(model.draft.value.file, "");
  assert.ok(!requests.some(r => r.endpoint === "video-uploads"));
});

test("an uncertain Bilibili submission preserves the original request and blocks replay", async t => {
  const { model, requests, result } = setup(t);
  const d = model.draft.value;
  await model.execute("verify");
  d.file = "first.mp4";
  await model.execute("inspect");
  await model.execute("upload");
  Object.assign(d, { title: "Test", tags: "A", category: 12, copyright: 1, confirmed: true });
  result.videos = { code: -1, uncertain: true, requestId: "check-original" };
  await model.execute("submit");
  assert.equal(d.uncertain, true);
  assert.equal(d.requestId, "check-original");
  d.confirmed = true;
  await model.execute("submit");
  assert.equal(requests.filter(r => r.endpoint === "videos").length, 1);
});
