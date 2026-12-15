import assert from "node:assert/strict";
import test from "node:test";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";

const video = {
  expectedUid: "12345", title: "One clip", desc: "Summary", tags: ["Tutorial"], tid: 1,
  file: "video.bin", fileName: "clip.mp4", cover: "wide.jpg", cover43: "mobile.jpg",
  original: true, noReprint: true, neutralMark: "作者声明：该视频使用人工智能合成技术"
};
const inventory = { available: true, accountId: video.expectedUid, exhaustive: true,
  scanned: 2, total: 2, matches: 0, duplicate: false };
const receipt = { submitted: true, uncertain: false, bvid: "BV1234567890" };

function fixture(t, read, upload) {
  const operations = createSocialMediaOperations({ bilibiliInventory: read, bilibiliSubmission: upload,
    run: () => assert.fail("No CLI fallback") });
  t.after(() => operations.shutdown());
  return operations;
}

test("endpoint queries the same UID and all statuses before one SDK submission", async t => {
  const calls = [];
  const api = fixture(t, async query => { calls.push(query); return inventory; },
    async input => { calls.push(input); return receipt; });
  assert.deepEqual(await api.submitBilibiliVideo(video), receipt);
  assert.deepEqual(calls, [
    { expectedUid: video.expectedUid, status: "all", page: 1, keyword: video.title, exhaustive: true }, video
  ]);
});

test("no upload on unverified identity, incomplete scan or an existing title", async t => {
  let current;
  const api = fixture(t, async () => current, () => assert.fail("must not submit"));
  for (const change of [{ available: false }, { accountId: "54321" }, { exhaustive: false },
    { total: undefined }, { scanned: 1 }, { duplicate: true }, { matches: 1 }]) {
    current = { ...inventory, ...change };
    const result = await api.submitBilibiliVideo(video);
    assert.equal(result.submitted, false);
    assert.equal(result.uncertain, false);
  }
  current = inventory;
  assert.equal((await api.submitBilibiliVideo({ ...video, expectedUid: undefined })).submitted, false);
});

test("the same title is claimed across callers for both check and upload; other titles stay available", async t => {
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const titles = [];
  const api = fixture(t, async query => query.keyword === video.title ? wait.promise : inventory, async input => {
    titles.push(input.title);
    if (input.title !== video.title) return receipt;
    started.resolve();
    return finish.promise;
  });
  const original = api.submitBilibiliVideo(video);
  assert.equal((await api.submitBilibiliVideo({ ...video, title: " ONE CLIP " })).submitted, false);
  const other = { ...video, title: "A separate clip" };
  assert.deepEqual(await api.submitBilibiliVideo(other), receipt);
  wait.resolve(inventory);
  await started.promise;
  const direct = api.find(op => op.contract.operationId === "manager.social-media.bilibili.video.submit");
  assert.equal((await direct.handler({ body: video })).body.submitted, false);
  const unknown = { submitted: false, uncertain: true };
  finish.resolve(unknown);
  assert.deepEqual(await original, unknown);
  assert.deepEqual(titles, [other.title, video.title]);
});
