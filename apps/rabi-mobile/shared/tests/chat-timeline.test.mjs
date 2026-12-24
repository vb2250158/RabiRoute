import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

process.env.TZ = "Asia/Hong_Kong";
const html = readFileSync(new URL("../resources/web/mobile-thread.html", import.meta.url), "utf8");
const renderer = html.match(/<script>([\s\S]+)<\/script>/)[1];
const markdown = readFileSync(new URL("../resources/web/chat-markdown.js", import.meta.url), "utf8");
const timeScript = readFileSync(new URL("../resources/web/mobile-chat-time.js", import.meta.url), "utf8");
function createThread() {
  const elements = new Map();
  const events = [];
  const styles = new Map();
  const classList = () => {
    const names = new Set();
    return {
      add: (...values) => values.forEach(value => names.add(value)),
      remove: (...values) => values.forEach(value => names.delete(value)),
      toggle: (value, force) => {
        const on = force === undefined ? !names.has(value) : force;
        if (on) names.add(value); else names.delete(value);
        return on;
      },
      contains: value => names.has(value),
    };
  };
  const get = id => {
    if (!elements.has(id)) {
      const listeners = new Map();
      elements.set(id, {
        value: "", hidden: true, style: {}, maxLength: 16_000, scrollTop: 0, scrollHeight: 0, clientHeight: 0,
        attributes: new Map(), classList: classList(),
        setAttribute(name, value) { this.attributes.set(name, value); },
        blur() {},
        focus() { this.fire("focus"); },
        addEventListener: (event, callback) => listeners.set(event, callback),
        fire: event => listeners.get(event)?.({ preventDefault() {} }),
      });
    }
    return elements.get(id);
  };
  const window = { mobileThread: { postMessage: event => events.push(JSON.parse(event)) } };
  const documentElement = { style: { setProperty: (name, value) => styles.set(name, value) } };
  const context = vm.createContext({ document: { getElementById: get, documentElement }, window });
  vm.runInContext("delete Array.prototype.at; delete String.prototype.at", context);
  vm.runInContext(markdown, context);
  vm.runInContext(timeScript, context);
  vm.runInContext(renderer, context);
  return { context, get, events, styles, render: window.renderMobileThread };
}

test("the Android 12 WebView renders Markdown including inline GIFs", () => {
  const parser = createThread().context.RabiChat;
  const html = parser.chatMarkdown("**检查图片** ![示例](data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAAAICTAEAOw==)");
  assert.match(html, /<strong>检查图片<\/strong>/);
  assert.match(html, /<img [^>]*src="data:image\/gif/);
});

test("applies the selected chat text size on a live thread and can fall back to the default", () => {
  const { render, styles } = createThread();
  render({ messages: [], chatFontSize: 14 });
  assert.equal(styles.get("--chat-font-size"), "0.875rem");
  render({ messages: [], chatFontSize: 24 });
  assert.equal(styles.get("--chat-font-size"), "1.5rem");
  render({ messages: [] });
  assert.equal(styles.get("--chat-font-size"), "");
});
const { context } = createThread();
const placements = vm.runInContext("placements", context);
const now = new Date("2026-11-29T04:00:00Z");
const at = (time, role = "assistant", delivery = "") => ({ time: time ? Date.parse(time) : 0, role, delivery });
const rowValues = rows => Array.from(rows, row => [row.joinsPrevious, row.joinsNext, row.separator]);

test("groups same-sender messages under five minutes and marks a thirty-minute pause", () => {
  const rows = placements([
    at("2026-11-29T01:00:00Z"), at("2026-11-29T01:01:00Z"), at("2026-11-29T01:02:00Z"),
    at("2026-11-29T01:03:00Z", "user"), at("2026-11-29T01:08:00Z", "user"), at("2026-11-29T01:38:00Z", "user"),
  ], now);
  assert.deepEqual(rowValues(rows), [
    [false, true, "09:00"], [true, true, ""], [true, false, ""],
    [false, false, ""], [false, false, ""], [false, false, "09:38"],
  ]);
});

test("formats local dates and 24-hour times on both sides of midnight", () => {
  const rows = placements([
    at("2025-12-31T07:00:00Z"), at("2026-11-27T07:00:00Z"), at("2026-11-28T15:00:00Z"),
    at("2026-11-28T15:59:00Z"), at("2026-11-28T16:00:00Z"),
  ], now);
  assert.deepEqual(Array.from(rows, row => row.separator), [
    "2025/12/31 15:00", "11/27 15:00", "昨天 23:00", "昨天 23:59", "00:00",
  ]);
});

test("keeps yesterday relative across New Year at device midnight", () => {
  const rows = placements([
    at("2026-12-30T15:59:00Z"), at("2026-12-31T15:59:00Z"), at("2026-12-31T16:00:00Z"),
  ], new Date("2027-01-01T04:00:00Z"));
  assert.deepEqual(Array.from(rows, row => row.separator), ["2026/12/30 23:59", "昨天 23:59", "00:00"]);
});

test("keeps historical dates on repeated separators for the same day", () => {
  const rows = placements([
    at("2026-11-27T01:00:01Z"), at("2026-11-27T01:00:20Z"), at("2026-11-27T01:02:00Z", "user"),
    at("2026-11-27T01:03:00Z", "user"), at("2026-11-27T01:33:00Z"),
  ], now);
  assert.deepEqual(Array.from(rows, row => row.separator), ["11/27 09:00", "", "", "", "11/27 09:33"]);
});

test("keeps a pending or failed outgoing message apart", () => {
  const messages = ["sent", "sent", "queued", "sending", "failed", "sent", "sent", ""]
    .map((status, i) => at("2026-11-29T01:0" + i + ":00Z", "user", status));
  const rows = placements(messages, now);
  assert.deepEqual(rowValues(rows), [
    [false, true, "09:00"], [true, false, ""], [false, false, ""], [false, false, ""],
    [false, false, ""], [false, true, ""], [true, false, ""], [false, false, ""],
  ]);
});

test("connection recovery, receipt checks and actionable failures keep their own avatars", () => {
  for (const delivery of ["waiting_connection", "confirming_delivery", "desktop_unavailable", "agent_unavailable", "route_unavailable"]) {
    const rows = placements(["host_received", delivery, "host_received"].map((status, index) =>
      at("2026-11-29T01:0" + index + ":00Z", "user", status)), now);
    assert.ok(rows.every(row => !row.joinsPrevious && !row.joinsNext), delivery);
  }
});

test("preserves ledger order around missing or older timestamps", () => {
  const rows = placements([
    at("2026-11-29T01:02:00Z"), at(null), at("2026-11-29T01:03:00Z"), at("2026-11-29T01:01:00Z"),
  ], now);
  assert.deepEqual(rowValues(rows), [[false, false, "09:02"], [false, false, ""], [false, false, ""], [false, false, ""]]);
});

test("file-enabled composer sends a selected attachment only on submit and can retry staging", () => {
  const { get, events, render } = createThread();
  const state = { messages: [], canSend: true, canAttach: true, sentRevision: 0 };
  render(state);
  assert.equal(get("choose-file").hidden, false);
  assert.equal(get("send").disabled, true);
  get("tools-toggle").fire("click");
  get("choose-file").fire("click");
  assert.deepEqual(events, [{ action: "chooseAttachment" }]);
  const selected = { ...state, selectedAttachment: "附件.pdf" };
  render(selected);
  assert.equal(get("file-draft").hidden, false);
  assert.equal(get("send").disabled, false);
  get("compose").fire("submit");
  render({ ...selected, preparingAttachment: true });
  get("compose").fire("submit");
  get("file-draft").fire("click");
  assert.deepEqual(events.slice(1), [{ action: "send", value: "" }]);
  render({ ...selected, allowSubmitAgain: true });
  assert.equal(get("send").disabled, false);
  get("file-draft").fire("click");
  assert.deepEqual(events.at(-1), { action: "removeAttachment" });
  render({ ...state, sentRevision: 1, draft: "下一条草稿" });
  assert.equal(get("file-draft").hidden, true);
  assert.equal(get("draft").value, "下一条草稿");
});

test("a host without a file picker keeps the text composer contract", () => {
  const { get, events, render } = createThread();
  render({ messages: [], canSend: true, draft: "消息", sentRevision: 0 });
  assert.equal(get("choose-file").hidden, true);
  assert.equal(get("voice-memos").hidden, true);
  assert.equal(get("tools-toggle").hidden, true);
  assert.equal(get("compose-actions").hidden, true);
  get("choose-file").fire("click");
  get("compose").fire("submit");
  assert.deepEqual(events, [{ action: "send", value: "消息" }]);
});

test("recording-capable hosts open the native recorder and queue a recording only on send", () => {
  const { get, events, render } = createThread();
  const state = { messages: [], canSend: true, canAttach: true, canRecordVoice: true, sentRevision: 0 };
  render(state);
  assert.equal(get("compose-actions").hidden, true);
  get("tools-toggle").fire("click");
  assert.equal(get("compose-actions").hidden, false);
  get("voice-memos").fire("click");
  const audio = { ...state, selectedAttachment: "会话录音.m4a" };
  render(audio);
  assert.deepEqual(events, [{ action: "voiceMemos" }]);
  get("compose").fire("submit");
  render({ ...audio, preparingAttachment: true });
  get("tools-toggle").fire("click");
  get("voice-memos").fire("click");
  assert.deepEqual(events, [{ action: "voiceMemos" }, { action: "send", value: "" }]);
});

test("the toolbox starts closed, preserves the draft, and only opens available native actions", () => {
  const { get, events, render } = createThread();
  const state = { messages: [], canSend: true, canPickImage: true, canAttach: true, draft: "继续输入", sentRevision: 0 };
  render(state);
  const toggle = get("tools-toggle");
  const tools = get("compose-actions");
  const image = get("choose-image");
  assert.equal(toggle.hidden, false);
  assert.equal(tools.hidden, true);
  image.fire("click");
  assert.deepEqual(events, []);
  toggle.fire("click");
  assert.equal(toggle.attributes.get("aria-expanded"), "true");
  render(state);
  assert.equal(tools.hidden, false);
  get("draft").fire("focus");
  assert.equal(toggle.attributes.get("aria-expanded"), "false");
  assert.equal(get("draft").value, state.draft);
  toggle.fire("click");
  image.fire("click");
  assert.equal(tools.hidden, true);
  assert.deepEqual(events, [{ action: "chooseImage" }]);
  toggle.fire("click");
  render({ ...state, canSend: false });
  assert.equal(tools.hidden, true);
  assert.equal(toggle.hidden, true);
});

test("failed question answers retry the original question and pending answers show status only", () => {
  const { context, events } = createThread();
  const classes = new Set();
  context.document.createElement = () => {
    const listeners = new Map();
    return {
      children: [],
      classList: { add: value => classes.add(value) },
      append(child) { this.children.push(child); },
      addEventListener(event, listener) { listeners.set(event, listener); },
      click() { if (!this.disabled) listeners.get("click")?.(); },
    };
  };
  const renderQuestion = vm.runInContext("question", context);
  const failed = renderQuestion({ id: "original-question", question: { mode: "retry", status: "发送失败", canRetry: true } });
  assert.equal(failed.children.length, 2);
  failed.children[1].click();
  const pending = renderQuestion({ id: "original-question", question: { mode: "status", status: "送达待确认" } });
  assert.equal(pending.children.length, 1);
  assert.equal(pending.children[0].textContent, "送达待确认");
  assert.ok(classes.has("is-settled"), "a settled question card marks itself for the entrance transition");
  assert.deepEqual(events, [{ action: "questionRetry", id: "original-question" }]);
});

test("a delivery step that already had a footer animates the label instead of replacing it silently", () => {
  const { context } = createThread();
  const created = [];
  context.document.createTextNode = text => ({ textContent: text });
  context.document.createElement = tag => {
    const node = { tag, children: [], className: "", textContent: "", dataset: {}, style: {}, content: { querySelectorAll: () => [] }, addEventListener() {}, classList: { add() {} }, append(child) { this.children.push(child); } };
    created.push(node);
    return node;
  };
  const draw = vm.runInContext("draw", context);
  const placement = { joinsPrevious: false, joinsNext: false, separator: "" };
  const message = { id: "m1", role: "user", text: "你好", time: 1, delivery: "host_received" };
  draw(message, placement, {}, true, false);
  const first = created.filter(node => node.className === "status-label");
  assert.equal(first.length, 1);
  assert.equal(first[0].className, "status-label");
  assert.equal(first[0].textContent, "主机已接收");
  created.length = 0;
  draw({ ...message, delivery: "confirming_delivery" }, placement, {}, false, true);
  const changed = created.filter(node => node.className === "status-label is-changed");
  assert.equal(changed.length, 1, "a delivery change keeps the label and plays its transition");
  assert.equal(changed[0].textContent, "正在核对送达");
});
