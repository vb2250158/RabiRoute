import assert from "node:assert/strict";
import { test } from "node:test";
import { createWeiboOperations } from "./operations.mjs";
import { nativeWeiboPayload } from "./cli.mjs";

const launcher = { executable: "fixture-cli", prefix: [] };

test("uses fixed official CLI reads, retains opaque Weibo IDs and returns only projected records", async () => {
  const args = [];
  const [, posts, comments] = createWeiboOperations({
    locate: () => launcher,
    async run(actualLauncher, argv) {
      assert.equal(actualLauncher, launcher);
      args.push(argv);
      const items = argv[0] === "statuses"
        ? { statuses: [{ idstr: "18446744073709551615", text: "动态", comments_count: 2 }], total_number: 3 }
        : { comments: [{ id: Number.MAX_SAFE_INTEGER + 1, text: "评论", user: { screen_name: "访客", authToken: "private" },
          status: { idstr: "18446744073709551615" } }] };
      return { outcome: "completed", stdout: JSON.stringify({ data: items }) };
    }
  });
  assert.deepEqual((await posts.handler({ query: { count: 2 } })).body, {
    code: 0, source: "weibo-official-cli", total: 3,
    items: [{ id: "18446744073709551615", text: "动态", createdAt: "", commentCount: 2, repostCount: null, reactionCount: null }]
  });
  assert.deepEqual((await comments.handler({})).body.items, [
    { id: null, postId: "18446744073709551615", text: "评论", createdAt: "", authorName: "访客" }
  ]);
  assert.deepEqual(args, [
    ["statuses", "user_timeline/biz", "--count", "2", "--output", "json"],
    ["comments", "to_me/biz", "--count", "20", "--output", "json"]
  ]);
});

test("rejects malformed query, missing CLI and native unauthorized or unrecognized responses", async () => {
  const [status, posts] = createWeiboOperations({ locate: () => null, run: () => assert.fail("unexpected CLI execution") });
  assert.equal(status.handler().body.installed, false);
  assert.equal(status.handler().body.loginVerified, false);
  assert.equal((await posts.handler({ query: { count: "2 --danger" } })).status, 400);
  assert.equal((await posts.handler({})).status, 503);
  const [, rejected] = createWeiboOperations({ locate: () => launcher,
    run: () => ({ outcome: "completed", stdout: '{"code":0,"data":{"error_code":21301,"error":"redact"}}' }) });
  const result = await rejected.handler({});
  assert.equal(result.status, 502);
  assert.doesNotMatch(JSON.stringify(result), /redact/);
  assert.throws(() => nativeWeiboPayload('{"success":false,"data":{}}'));
  assert.throws(() => nativeWeiboPayload('{"outcome":"uncertain","result":{"statuses":[]}}'));
});
