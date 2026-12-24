import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as Vue from "vue";
import { formatRoleChatTime, readRoleChatPreview } from "../../src/plugins/io.rabiroute.manager.core/web/components/roleChatPreview";

test("role previews keep the readable Markdown text from both conversation sources", async t => {
  const text = [
    "## 状态", "已**完成**[检查](https://example.test/report)。", "", "- [x] `a_b.md`", "- ![示例图](file:///private.png)",
    "", "| 项目 | 结果 |", "| --- | --- |", "| A & B | ~~延迟~~ 正常 |", "", "> [详情](javascript:alert(1))",
    "", "```txt", "**literal**", "```"
  ].join("\n");
  const target = { source: "", roleId: "Fixture" };
  const signal = new AbortController().signal;
  const row = { time: 1, text, attachments: [], receivedAt: new Date(1).toISOString() };
  const responses = [{ messages: [row] }, { messages: [] }, { entries: [row] }];
  const read = t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: responses.shift() }));
  const expected = "状态 已完成检查。 a_b.md 示例图 项目 结果 A & B 延迟 正常 详情 **literal**";
  assert.equal((await readRoleChatPreview(target, signal))?.text, expected);
  assert.equal((await readRoleChatPreview(target, signal))?.text, expected);
  assert.equal(read.mock.callCount(), 3);
});

test("empty Markdown labels fall back to exact attachment names without exposing the destination", async t => {
  const row = { time: 1, text: "![](https://example.test/private)", attachments: [{ name: "a_b_c.md" }, { name: "report [1].csv" }] };
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: { messages: [row] } }));
  const preview = await readRoleChatPreview({ source: "", roleId: "Fixture" }, new AbortController().signal);
  assert.equal(preview?.text, "a_b_c.md · report [1].csv");
});

test("role card timestamps match the mobile inbox across midnight and New Year", () => {
  const source = readFileSync(new URL("../../apps/rabi-mobile/shared/resources/web/mobile-chat-time.js", import.meta.url), "utf8");
  const now = new Date(2027, 0, 1, 1, 0);
  const mobile: (date: Date) => string = runInNewContext(source + "\nmobileChatTimeFormatter(now)", { now, Date });
  const messages = [
    new Date(2027, 0, 1, 0, 5),
    new Date(2026, 11, 31, 23, 58),
    new Date(2026, 11, 30, 9, 7),
    new Date(2027, 0, 3, 1, 3)
  ];
  for (const date of messages) assert.equal(formatRoleChatTime(date.toISOString(), now, "昨天"), mobile(date));
  assert.equal(formatRoleChatTime("invalid", now, "昨天"), "");
});

test("role previews follow matching visible local events and release the shared subscription when idle", async () => {
  const input = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/components/useRoleChatPreviews.ts", import.meta.url), "utf8");
  assert.doesNotMatch(input, /setInterval|new EventSource/);
  const { outputText } = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} as { useRoleChatPreviews: (targets: ReturnType<typeof Vue.shallowRef<Map<string, { source: string; roleId: string }>>>) => { setVisible(key: string, shown: boolean): void } } };
  let focused = true;
  const document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  const window = Object.assign(new EventTarget(), { setTimeout: () => 1, clearTimeout() {} });
  const streams: Array<EventTarget & { closed: boolean }> = [];
  const reads: string[] = [];
  let mount!: () => void, unmount!: () => void;
  runInNewContext(outputText, {
    exports: module.exports, document, window, AbortController,
    require(name: string) {
      if (name === "vue") return { ...Vue, onMounted: (fn: () => void) => { mount = fn; }, onBeforeUnmount: (fn: () => void) => { unmount = fn; } };
      if (name.endsWith("readPreviewCache")) return { previewAccessDenied: () => false };
      if (name.endsWith("/managerApi")) return { managerEventSource(path: string) {
        assert.equal(path, "/api/events");
        const stream = Object.assign(new EventTarget(), { closed: false, close() { this.closed = true; } });
        streams.push(stream);
        return stream;
      } };
      if (name === "./roleChatPreview") return { readRoleChatPreview: async (target: { source: string; roleId: string }) => {
        reads.push(`${target.source}:${target.roleId}`);
        return target.roleId === "other" ? { source: "ledger" } : null;
      } };
      throw new Error(`Unhandled dependency ${name}`);
    }
  });
  const targets = Vue.shallowRef(new Map([["local", { source: "", roleId: "same" }],
    ["remote", { source: "peer", roleId: "same" }], ["another", { source: "", roleId: "other" }]]));
  const preview = module.exports.useRoleChatPreviews(targets);
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    mount();
    preview.setVisible("local", true);
    preview.setVisible("local", true);
    await flush();
    assert.deepEqual(reads.splice(0), [":same"]);
    focused = false;
    window.dispatchEvent(new Event("blur"));
    assert.equal(streams[0]?.closed, true);
    preview.setVisible("remote", true);
    await flush();
    assert.deepEqual(reads.splice(0), []);
    focused = true;
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    assert.deepEqual(reads.splice(0), ["peer:same", ":same"]);
    const stream = streams.at(-1)!;
    preview.setVisible("another", true);
    await flush();
    assert.deepEqual(reads.splice(0), [":other"]);
    assert.equal(streams.length, 2, "the two visible local cards share the subscription");
    stream.dispatchEvent(new MessageEvent("persona_chat_history_changed", { data: JSON.stringify({ roleId: "other" }) }));
    stream.dispatchEvent(new MessageEvent("role_chat_changed", { data: JSON.stringify({ roleId: "unknown" }) }));
    stream.dispatchEvent(new MessageEvent("role_chat_changed", { data: JSON.stringify({ roleId: "same", cursor: 1 }) }));
    await flush();
    assert.deepEqual(reads.splice(0), [":same"]);
    stream.dispatchEvent(new MessageEvent("persona_chat_history_changed", { data: JSON.stringify({ roleId: "same" }) }));
    await flush();
    assert.deepEqual(reads.splice(0), [":same"], "archive changes still refresh a role without a ledger preview");
    stream.dispatchEvent(new Event("ready"));
    await flush();
    assert.deepEqual(reads.splice(0), []);
    stream.dispatchEvent(new Event("ready"));
    await flush();
    assert.deepEqual(reads.splice(0), [":same", ":other"]);
    preview.setVisible("remote", false);
    preview.setVisible("another", false);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(stream.closed, true);
    stream.dispatchEvent(new MessageEvent("role_chat_changed", { data: JSON.stringify({ roleId: "same", cursor: 2 }) }));
    await flush();
    assert.deepEqual(reads.splice(0), []);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    assert.deepEqual(reads.splice(0), [":same"]);
    targets.value = new Map([["local", { source: "other-peer", roleId: "same" }]]);
    await flush();
    assert.equal(streams.at(-1)?.closed, true);
    assert.deepEqual(reads.splice(0), ["other-peer:same"]);
  } finally { unmount(); }
});
