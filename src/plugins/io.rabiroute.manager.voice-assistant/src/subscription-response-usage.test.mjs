import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createModelCallHistory } from "../../io.rabiroute.manager.video/modelCallStore.mjs";
import { environmentProxy, readSubscriptionText } from "./subscription-responses-http.mjs";

const event = obj => "data: " + JSON.stringify(obj) + "\n\n";

test("subscription text retains the final usage snapshot with cached input included only once", async () => {
  const samples = [];
  const reported = {
    type: "response.completed",
    response: { usage: { input_tokens: 400, input_tokens_details: { cached_tokens: 300 }, output_tokens: 50 } }
  };
  const answer = await readSubscriptionText(Readable.from([
    event({ type: "response.output_text.delta", delta: "Hello" }),
    event(reported), event(reported)
  ]), undefined, sample => samples.push(sample));
  assert.equal(answer, "Hello");
  assert.deepEqual(samples, [{ inputTokens: 400, outputTokens: 50, cachedTokens: 300, uncachedTokens: 100, measuredCacheInput: 400 }]);
});

test("records reported usage once on a failed call without changing the error", async t => {
  const parent = await realpath(tmpdir());
  const state = await mkdtemp(join(parent, "rabi-subscription-usage-test-"));
  const history = createModelCallHistory(state, error => { throw error; });
  t.after(async () => {
    history.close();
    assert.equal(dirname(await realpath(state)), parent);
    await rm(state, { recursive: true, force: true });
  });
  const fixture = event({ type: "response.incomplete", response: { usage: { output_tokens: 17 } } });
  let usage;
  await assert.rejects(history.track({ source: "workbench", kind: "llm", model: "example" },
    () => readSubscriptionText(Readable.from([fixture, fixture]), undefined, sample => { usage = sample; }),
    { usage: () => usage }), /MODEL_SERVICE_LLM_INCOMPLETE/);
  const [row, duplicate] = history.list({ limit: 2 });
  assert.equal(row.status, "failed");
  assert.deepEqual(row.usage, { outputTokens: 17 });
  assert.equal(duplicate, undefined);
});

test("an imported account without its own proxy still uses the machine proxy", () => {
  // Older runtimes ignore NODE_USE_ENV_PROXY, so the code reads the settings itself.
  assert.equal(environmentProxy({ HTTPS_PROXY: "http://127.0.0.1:7897" }), "http://127.0.0.1:7897");
  assert.equal(environmentProxy({ https_proxy: "http://127.0.0.1:7897" }), "http://127.0.0.1:7897");
  assert.equal(environmentProxy({ HTTP_PROXY: "http://127.0.0.1:7897" }), "http://127.0.0.1:7897");
  // A service-started Manager may see no proxy variables at all; the user registry
  // must still answer, otherwise quota reads silently fail as unavailable.
  assert.equal(environmentProxy({}), "http://127.0.0.1:7897");
  // An explicit bypass still wins over both sources.
  assert.equal(environmentProxy({ NO_PROXY: "*" }), undefined);
  assert.equal(environmentProxy({ NO_PROXY: "localhost,127.0.0.1" }), "http://127.0.0.1:7897");
  // Values that are not proxy URLs are never turned into an agent.
  assert.equal(environmentProxy({ HTTPS_PROXY: "   " }), "http://127.0.0.1:7897");
});
