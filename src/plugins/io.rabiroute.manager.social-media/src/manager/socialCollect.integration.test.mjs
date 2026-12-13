import assert from "node:assert/strict";
import test from "node:test";
import { startCollectStub } from "./collectStub.test-support.mjs";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";

const find = (operations, id) => operations.find(item => item.contract.operationId === `manager.social-media.${id}`);

test("collection round trip: submit then poll to a finished task", async () => {
  const stub = await startCollectStub({ apiKey: "secret" });
  try {
    const operations = createSocialMediaOperations({
      config: { collectBaseUrl: `http://127.0.0.1:${stub.port}`, collectApiKey: "secret" }
    });
    const status = await find(operations, "collect.status.read").handler({});
    assert.equal(status.status, 200);
    assert.equal(status.body.configured, true);
    assert.equal(status.body.reachable, true);

    const submitted = await find(operations, "collect.submit").handler({
      body: { url: "https://www.douyin.com/video/7123456789012345678" }
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.body.code, 0);
    assert.match(submitted.body.taskId, /^task-/);

    // Poll until the stub flips the task to succeeded, as a caller must.
    let read;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      read = await find(operations, "collect.task.read").handler({ path: { taskId: submitted.body.taskId } });
      if (!read.body.pending) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(read.status, 200);
    assert.equal(read.body.pending, false);
    assert.equal(read.body.data.title, "示例作品");
  } finally {
    await stub.close();
  }
});

test("an unconfigured service refuses before any request", async () => {
  const operations = createSocialMediaOperations({ config: {} });
  const submitted = await find(operations, "collect.submit").handler({ body: { url: "https://www.douyin.com/video/1" } });
  assert.equal(submitted.status, 400);
  assert.match(submitted.body.error, /未配置/);
});

test("an unsupported link is named even when the service is unconfigured", async () => {
  const operations = createSocialMediaOperations({ config: {} });
  const submitted = await find(operations, "collect.submit").handler({ body: { url: "https://evil.example/video/1" } });
  assert.equal(submitted.status, 400);
  assert.match(submitted.body.error, /只支持抖音与 TikTok/);
});

test("a wrong api key is surfaced instead of silently accepted", async () => {
  const stub = await startCollectStub({ apiKey: "secret" });
  try {
    const operations = createSocialMediaOperations({
      config: { collectBaseUrl: `http://127.0.0.1:${stub.port}`, collectApiKey: "wrong" }
    });
    const submitted = await find(operations, "collect.submit").handler({ body: { url: "https://www.douyin.com/video/1" } });
    assert.equal(submitted.status, 400);
    assert.match(submitted.body.error, /UNAUTHORIZED/);
  } finally {
    await stub.close();
  }
});

test("a missing task read reports expired rather than malformed", async () => {
  const stub = await startCollectStub();
  try {
    const operations = createSocialMediaOperations({ config: { collectBaseUrl: `http://127.0.0.1:${stub.port}` } });
    const read = await find(operations, "collect.task.read").handler({ path: { taskId: "does-not-exist" } });
    assert.equal(read.status, 400);
    assert.match(read.body.error, /不存在或已过期/);
  } finally {
    await stub.close();
  }
});
