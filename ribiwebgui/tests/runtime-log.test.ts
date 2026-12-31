import assert from "node:assert/strict";
import test from "node:test";
import { filterRuntimeLogs, napcatPlugin, parseRuntimeLog, runtimeLogPlaceholder, unmarkedPlugin } from "../../src/plugins/io.rabiroute.manager.diagnostics/web/runtimeLog";

test("diagnostic failures do not imply an empty log and refresh keeps a known filter result", () => {
  const empty = { total: 0, hasFilters: false, loading: false, error: "" };
  assert.equal(runtimeLogPlaceholder(empty), "empty");
  const failed = { ...empty, error: "unavailable" };
  assert.equal(runtimeLogPlaceholder(failed), "failed");
  assert.equal(runtimeLogPlaceholder({ ...failed, hasFilters: true }), "failed");
  assert.equal(runtimeLogPlaceholder({ ...failed, loading: true }), "loading");

  const logs = [parseRuntimeLog("[Gateway] Connected")];
  assert.equal(filterRuntimeLogs(logs, [], [], "attention").length, 0);
  const filtered = { ...empty, total: logs.length, hasFilters: true };
  assert.equal(runtimeLogPlaceholder({ ...filtered, loading: true }), "filtered");
  assert.equal(runtimeLogPlaceholder({ ...filtered, error: "timeout" }), "filtered");
  assert.equal(runtimeLogPlaceholder({ ...filtered, total: 0, error: "denied" }), "failed");
});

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

test("plugin selection uses exact NapCat instance names and explicit plugin headers", () => {
  const napcatNames = new Set(["QQ 1", "Group: Support"]);
  assert.equal(parseRuntimeLog("ERR [QQ 1] Connection failed", napcatNames).pluginId, napcatPlugin);
  assert.equal(parseRuntimeLog("[Group: Support] Connected", napcatNames).pluginId, napcatPlugin);
  assert.equal(parseRuntimeLog("[QQ 2] Connected", napcatNames).pluginId, unmarkedPlugin);
  assert.equal(parseRuntimeLog("Started io.rabiroute.endpoint.napcat", napcatNames).pluginId, unmarkedPlugin);
  assert.equal(parseRuntimeLog("[io.rabiroute.endpoint.rabilink] Connected").pluginId, "io.rabiroute.endpoint.rabilink");
  assert.equal(parseRuntimeLog("[example.custom.plugin] Ready", napcatNames, new Set(["example.custom.plugin"])).pluginId, "example.custom.plugin");
});

test("module and plugin filters each match any selection and combine by intersection", () => {
  const logs = [
    { module: "QQ", pluginId: napcatPlugin },
    { module: "QQ", pluginId: "io.rabiroute.endpoint.qqbot" },
    { module: "Gateway", pluginId: unmarkedPlugin }
  ];
  assert.deepEqual(filterRuntimeLogs(logs, [], []), logs);
  assert.deepEqual(filterRuntimeLogs(logs, ["QQ"], []), logs.slice(0, 2));
  assert.deepEqual(filterRuntimeLogs(logs, [], [napcatPlugin, unmarkedPlugin]), [logs[0], logs[2]]);
  assert.deepEqual(filterRuntimeLogs(logs, ["QQ"], [napcatPlugin, unmarkedPlugin]), [logs[0]]);
  assert.deepEqual(filterRuntimeLogs(logs, ["Gateway"], [napcatPlugin]), []);
});

test("runtime filters search hidden lines and reported source names without guessing failures from payload text", () => {
  const rows = [
    parseRuntimeLog("[2026/12/8 01:57:01] ERR [QQ 1] Delivery failed\nreceipt: R124", new Set(["QQ 1"])),
    parseRuntimeLog("WARN [Gateway] Waiting for a connection"),
    parseRuntimeLog("[Gateway] ERROR Cannot connect"),
    parseRuntimeLog("[Gateway] Recovered from ERROR"),
    parseRuntimeLog('RABIROUTE_GATEWAY_LISTENERS {"error":null}'),
  ];
  assert.equal(rows[0].summary, "Delivery failed…");
  assert.equal(rows[0].sourceName, "QQ 1");
  assert.equal(rows[0].message, "ERR [QQ 1] Delivery failed\nreceipt: R124");
  assert.equal(rows[2].summary, "Cannot connect");
  assert.equal(rows[1].isWarning, true);
  assert.equal(rows[1].module, "Gateway");
  assert.equal(rows[2].isError, true);
  assert.deepEqual(filterRuntimeLogs(rows, [], [], "attention"), rows.slice(0, 3));
  assert.deepEqual(filterRuntimeLogs(rows, [], [], "normal"), rows.slice(3));
  assert.deepEqual(filterRuntimeLogs(rows, [], [], "all", "  r124  "), [rows[0]]);
  assert.deepEqual(filterRuntimeLogs(rows, ["QQ"], [napcatPlugin], "attention", "OneBot", id =>
    id === napcatPlugin ? "NapCat / OneBot" : id), [rows[0]]);
  assert.deepEqual(filterRuntimeLogs(rows, ["Gateway"], [], "attention", "r124"), []);
  assert.deepEqual(filterRuntimeLogs(rows, [], [], "all", "01:57"), [rows[0]]);
});
