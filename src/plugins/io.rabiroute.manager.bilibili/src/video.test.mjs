import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { once } from "node:events";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ManagerPluginRouteRegistry } from "../../../manager/managerPluginRouteRegistry.ts";
import { createBilibiliOperations } from "./platform.mjs";
import { PART_BYTES, SMALL_VIDEO_BYTES } from "./videoFile.mjs";

const accountRef = "FIRST_ACCOUNT";
const otherRef = "SECOND_ACCOUNT";
const nativeToken = "fixture-upload-token-alpha";
const nativeId = "fixture-resource-id-alpha";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const apiReply = (data = {}, request_id = "platform-request") => Response.json({ code: 0, data, request_id });
const title = "Fixture draft";
const submission = { title, category: 21, tags: ["测试"], copyright: 1 };

async function rootFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "rabi-bilibili-source-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {};
  for (const ref of [accountRef, otherRef]) {
    Object.assign(env, {
      [`RABIROUTE_BILIBILI_${ref}_CLIENT_ID`]: `fixture-client-${ref}`,
      [`RABIROUTE_BILIBILI_${ref}_APP_SECRET`]: "fixture-secret",
      [`RABIROUTE_BILIBILI_${ref}_ACCESS_TOKEN`]: `fixture-auth-${ref}`,
      [`RABIROUTE_BILIBILI_${ref}_VIDEO_DIR`]: root
    });
  }
  return { root, env };
}

function videoRequest(id, operations, body, ref = accountRef) {
  return operations.find(entry => entry.contract.operationId === `manager.bilibili.video.${id}`)
    .handler({ path: { accountRef: ref, resourceId: nativeId }, body });
}

test("isolated HTTP registers upload, submission, draft and statistics and uses only the selected upload account", async t => {
  const { root, env } = await rootFixture(t);
  const clip = Buffer.from("fixture-media-bytes");
  await writeFile(path.join(root, "accepted.mp4"), clip);
  let submitted = 0;
  const operations = createBilibiliOperations({ env, async request(url, init) {
    assert.equal(init.redirect, "error");
    if (url.hostname === "openupos.bilivideo.com") {
      assert.equal(url.pathname, "/video/v2/upload");
      assert.equal(url.searchParams.get("upload_token"), nativeToken);
      assert.equal(init.headers["access-token"], undefined);
      assert.equal(init.headers.authorization, undefined);
      assert.equal(init.headers["content-type"], "application/octet-stream");
      const collected = [];
      for await (const chunk of init.body) collected.push(chunk);
      assert.deepEqual(Buffer.concat(collected), clip);
      return apiReply();
    }
    assert.equal(url.hostname, "member.bilibili.com");
    assert.equal(init.headers["access-token"], env[`RABIROUTE_BILIBILI_${accountRef}_ACCESS_TOKEN`]);
    if (init.method === "POST") assert.equal(init.headers["x-bili-content-md5"],
      createHash("md5").update(init.body).digest("hex"));
    if (url.pathname.endsWith("/video/init")) {
      assert.deepEqual(JSON.parse(init.body), { name: "accepted.mp4", utype: "1" });
      return apiReply({ upload_token: nativeToken });
    }
    if (url.pathname.endsWith("/add-by-utoken")) {
      submitted += 1;
      assert.equal(url.searchParams.get("upload_token"), nativeToken);
      assert.deepEqual(JSON.parse(init.body), { title, tid: 21, tag: "测试", desc: "", copyright: 1, no_reprint: 0 });
      return apiReply({ resource_id: nativeId }, "draft-submitted");
    }
    if (url.pathname.endsWith("/archive/type/list")) {
      return apiReply([{ id: 160, name: "生活", children: [{ id: 21, name: "日常" }] }]);
    }
    if (url.pathname.endsWith("/archive/viewlist")) {
      assert.deepEqual(Object.fromEntries(url.searchParams), { pn: "1", ps: "20", status: "is_pubing" });
      return apiReply({ list: [{ resource_id: nativeId, title, addit_info: { state: -30 } }], page: { pn: 1, ps: 20, total: 1 } });
    }
    assert.equal(url.searchParams.get("resource_id"), nativeId);
    if (url.pathname.endsWith("/archive/view")) return apiReply({ resource_id: nativeId,
      title, addit_info: { state: -30, state_desc: "待审核" }, ctime: 1797228000 });
    assert.ok(url.pathname.endsWith("/data/arc/stat"));
    return apiReply({ title, ptime: 1797228000, view: 10, danmaku: 0, reply: 2, favorite: 3, coin: 1, share: 4, like: 5 });
  } });
  const registry = new ManagerPluginRouteRegistry();
  const resource = registry.registerOperations("manager:bilibili", operations);
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url, "http://127.0.0.1"), response)) response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/bilibili/accounts/`;
    const scope = base + accountRef;
    const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const inspection = await post(scope + "/video-inspection", { relativePath: "accepted.mp4" });
    assert.deepEqual(await inspection.json(), { code: 0, bytes: clip.length, sha256: digest(clip) });
    assert.equal((await post(scope + "/video-inspection", { relativePath: "../accepted.mp4" })).status, 400);
    assert.equal((await post(scope + "/video-uploads", { relativePath: "accepted.mp4", sha256: "0".repeat(64) })).status, 400);
    const upload = await post(scope + "/video-uploads", { relativePath: "accepted.mp4", sha256: digest(clip) });
    assert.equal(upload.status, 200);
    const uploaded = await upload.json();
    assert.equal(uploaded.bytes, clip.length);
    assert.doesNotMatch(JSON.stringify(uploaded), new RegExp(nativeToken));
    const job = { ...submission, uploadRef: uploaded.uploadRef };
    assert.equal((await post(base + otherRef + "/videos", job)).status, 409);
    const sent = await post(scope + "/videos", job);
    assert.deepEqual(await sent.json(), { code: 0, resourceId: nativeId, requestId: "draft-submitted" });
    assert.equal((await post(scope + "/videos", job)).status, 200);
    assert.equal((await post(scope + "/videos", { ...job, title: "different" })).status, 409);
    assert.equal(submitted, 1);
    assert.deepEqual((await (await fetch(scope + "/video-categories")).json()).items,
      [{ id: 21, name: "日常", parentId: 160, parentName: "生活" }]);
    assert.deepEqual((await (await fetch(scope + "/videos?page=1&pageSize=20&status=is_pubing")).json()).items,
      [{ resourceId: nativeId, title, state: -30 }]);
    assert.equal((await (await fetch(scope + "/videos/" + nativeId)).json()).stateDescription, "待审核");
    assert.deepEqual(await (await fetch(scope + "/videos/" + nativeId + "/statistics")).json(), {
      code: 0, resourceId: nativeId, title, publishedAt: 1797228000,
      views: 10, danmaku: 0, comments: 2, favorites: 3, coins: 1, shares: 4, likes: 5, requestId: "platform-request"
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await resource.dispose();
  }
});

test("rejects an unverified file and does not repeat a submission with an unknown outcome", async t => {
  const { root, env } = await rootFixture(t);
  const contents = Buffer.from("fixture video");
  await writeFile(path.join(root, "verified.mp4"), contents);
  let calls = 0;
  const operations = createBilibiliOperations({ env, async request(url, init) {
    calls += 1;
    if (url.pathname.endsWith("/video/init")) return apiReply({ upload_token: nativeToken });
    if (url.pathname.endsWith("/video/v2/upload")) {
      for await (const _ of init.body) { /* consume uploaded bytes */ }
      return apiReply();
    }
    throw new Error("original submission transport disconnected");
  } });
  for (const relativePath of ["../../secret.mp4", path.join(root, "verified.mp4"), "verified.mp4"]) {
    const response = await videoRequest("upload", operations, { relativePath, sha256: "0".repeat(64) });
    assert.equal(response.status, 400);
    assert.equal(response.mutationOutcome, "not_started");
  }
  assert.equal(calls, 0);
  const linked = path.join(root, "hard-linked.mp4");
  await link(path.join(root, "verified.mp4"), linked);
  const hardLink = await videoRequest("upload", operations, { relativePath: "hard-linked.mp4", sha256: digest(contents) });
  assert.equal(hardLink.status, 400);
  assert.equal(calls, 0);
  await rm(linked);
  const { body: uploaded } = await videoRequest("upload", operations, { relativePath: "verified.mp4", sha256: digest(contents) });
  const job = { ...submission, uploadRef: uploaded.uploadRef };
  const uncertain = await videoRequest("submit", operations, job);
  assert.equal(uncertain.mutationOutcome, "unknown");
  assert.equal((await videoRequest("submit", operations, job)).mutationOutcome, "unknown");
  assert.equal(calls, 3);
});

test("large video sends fixed consecutive parts of the verified file before completing", async t => {
  const { root, env } = await rootFixture(t);
  const local = path.join(root, "multi.mp4");
  const bytes = SMALL_VIDEO_BYTES + 13;
  await writeFile(local, "fixture-start");
  await truncate(local, bytes);
  const verified = createHash("sha256");
  for await (const chunk of createReadStream(local)) verified.update(chunk);
  const sent = createHash("sha256");
  const parts = [];
  let completed = false;
  const operations = createBilibiliOperations({ env, async request(url, init) {
    if (url.pathname.endsWith("/video/init")) {
      assert.equal(JSON.parse(init.body).utype, "0");
      return apiReply({ upload_token: nativeToken });
    }
    if (url.pathname === "/video/v2/part/upload") {
      let size = 0;
      assert.equal(Number(url.searchParams.get("part_number")), parts.length + 1);
      for await (const chunk of init.body) { size += chunk.length; sent.update(chunk); }
      assert.equal(Number(init.headers["content-length"]), size);
      parts.push(size);
      return apiReply();
    }
    assert.ok(url.pathname.endsWith("/video/complete"));
    assert.equal(init.headers["x-bili-content-md5"], createHash("md5").digest("hex"));
    assert.equal(parts.length, Math.ceil(bytes / PART_BYTES));
    completed = true;
    return apiReply();
  } });
  const sha256 = verified.digest("hex");
  const received = await videoRequest("upload", operations, { relativePath: "multi.mp4", sha256 });
  assert.equal(received.status, 200);
  assert.equal(completed, true);
  assert.ok(parts.slice(0, -1).every(size => size === PART_BYTES));
  assert.equal(parts.at(-1), bytes % PART_BYTES);
  assert.equal(sent.digest("hex"), sha256);
});
