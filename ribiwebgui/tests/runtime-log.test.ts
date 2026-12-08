import assert from "node:assert/strict";
import test from "node:test";
import { parseRuntimeLog } from "../../src/plugins/io.rabiroute.manager.diagnostics/web/runtimeLog";

test("runtime log modules group adapter instances and preserve error output", () => {
  const log = parseRuntimeLog("[2026/12/8 01:57:01] ERR [QQ 2] Connection failed");
  assert.equal(log.time, "2026/12/8 01:57:01");
  assert.equal(log.module, "QQ");
  assert.equal(log.message, "ERR [QQ 2] Connection failed");
  assert.equal(log.isError, true);
  assert.equal(parseRuntimeLog("[QQ 1] Connected").module, "QQ");
  assert.equal(parseRuntimeLog("[RabiLink] Connected").module, "RabiLink");
});

test("Gateway events and multiline logs can be read without losing the payload", () => {
  const message = `RABIROUTE_GATEWAY_LISTENERS {"sample":"${"x".repeat(200)}"}\nnext line`;
  const log = parseRuntimeLog(`[2026-12-08T01:57:01.000Z] ${message}`);
  assert.equal(log.time, "2026-12-08T01:57:01.000Z");
  assert.equal(log.module, "Gateway");
  assert.equal(log.message, message);
  assert.equal(log.expandable, true);
  assert.equal(log.preview, message.slice(0, 180) + "…");
  assert.equal(parseRuntimeLog("first\nsecond").expandable, true);
});

test("unattributed logs remain visible under Other", () => {
  const text = "Connection restored [QQ 1]";
  const log = parseRuntimeLog(text);
  assert.equal(log.module, "其他");
  assert.equal(log.message, text);
  assert.equal(log.preview, text);
  assert.equal(log.expandable, false);
});
