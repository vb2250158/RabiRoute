import assert from "node:assert/strict";
import test from "node:test";
import {
  COLLECT_PLATFORM_IDS, collectUrlAllowed, readCollectTask, resolveCollectBaseUrl, submitCollectTask
} from "./socialCollect.mjs";

test("only Douyin and TikTok links are accepted", () => {
  assert.equal(collectUrlAllowed("https://www.douyin.com/video/7123456789012345678").ok, true);
  assert.equal(collectUrlAllowed("https://v.douyin.com/abc123").ok, true);
  assert.equal(collectUrlAllowed("https://www.tiktok.com/@user/video/1").ok, true);
  assert.equal(collectUrlAllowed("https://evil.example/video/1").ok, false);
  assert.equal(collectUrlAllowed("https://douyin.com.evil.example/video/1").ok, false);
  assert.equal(collectUrlAllowed("").ok, false);
  assert.equal(collectUrlAllowed("not a url").ok, false);
});

test("base url is configuration only and refuses embedded credentials", () => {
  assert.equal(resolveCollectBaseUrl("http://127.0.0.1:8000").url, "http://127.0.0.1:8000");
  assert.equal(resolveCollectBaseUrl("http://127.0.0.1:8000/").url, "http://127.0.0.1:8000");
  assert.match(resolveCollectBaseUrl("").error, /未配置/);
  assert.match(resolveCollectBaseUrl("ftp://host").error, /http/);
  assert.match(resolveCollectBaseUrl("http://user:pass@host").error, /凭据/);
});

test("submit sends one link and returns the queued task id", async () => {
  let captured;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return {
      ok: true, status: 202,
      json: async () => ({ success: true, data: { task_id: "t-1", state: "queued" }, meta: { request_id: "r-1" } })
    };
  };
  const result = await submitCollectTask(fetchImpl, { baseUrl: "http://127.0.0.1:8000", apiKey: "k", url: "https://www.douyin.com/video/1" });
  assert.equal(result.ok, true);
  assert.equal(result.taskId, "t-1");
  assert.equal(captured.url, "http://127.0.0.1:8000/api/v1/parse");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.headers["x-api-key"], "k");
  assert.deepEqual(JSON.parse(captured.init.body), { url: "https://www.douyin.com/video/1" });
});

test("a rejected link surfaces the stable error code, not only the message", async () => {
  const fetchImpl = async () => ({
    ok: false, status: 400,
    json: async () => ({ success: false, data: null, error: { code: "INVALID_URL", message: "bad" } })
  });
  const result = await submitCollectTask(fetchImpl, { baseUrl: "http://h", apiKey: "", url: "https://x" });
  assert.equal(result.ok, false);
  assert.match(result.error, /INVALID_URL/);
});

test("an unreachable service is reported without throwing", async () => {
  const fetchImpl = async () => { throw new Error("ECONNREFUSED"); };
  const result = await submitCollectTask(fetchImpl, { baseUrl: "http://h", apiKey: "", url: "https://x" });
  assert.equal(result.ok, false);
  assert.match(result.error, /不可达/);
});

test("task read distinguishes pending from finished", async () => {
  const pendingFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { state: "running" } }) });
  const pending = await readCollectTask(pendingFetch, { baseUrl: "http://h", apiKey: "", taskId: "t-1" });
  assert.equal(pending.ok, true);
  assert.equal(pending.pending, true);

  const doneFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { state: "succeeded", result: { title: "作品" } } }) });
  const done = await readCollectTask(doneFetch, { baseUrl: "http://h", apiKey: "", taskId: "t-1" });
  assert.equal(done.pending, false);
  assert.equal(done.data.title, "作品");
});

test("missing task read is reported as expired, not as malformed", async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({ success: false }) });
  const result = await readCollectTask(fetchImpl, { baseUrl: "http://h", apiKey: "", taskId: "gone" });
  assert.equal(result.ok, false);
  assert.match(result.error, /不存在或已过期/);
});

test("both collection platforms are declared", () => {
  assert.deepEqual([...COLLECT_PLATFORM_IDS], ["douyin", "tiktok"]);
});
