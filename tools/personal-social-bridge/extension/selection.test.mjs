import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { BRIDGE, SOURCE_PATTERNS, readSelection, validHandoff } from "./selection.mjs";

test("explicit selection accepts the two official hosts and keeps only chosen text and hostname", () => {
  for (const [pageUrl, platform, hostname] of [
    ["https://www.douyin.com/some-conversation?entry=opaque", "douyin-personal", "www.douyin.com"],
    ["https://www.xiaohongshu.com/explore#some-conversation", "xiaohongshu-personal", "www.xiaohongshu.com"]
  ]) {
    assert.deepEqual(readSelection({ pageUrl, selectionText: "手动选中" }, "capture-id", 1760000000123),
      { platform, hostname, id: "capture-id", time: 1760000000123, text: "手动选中" });
  }
  for (const pageUrl of [
    "http://www.douyin.com/x", "https://www.douyin.com.fake.test/x", "https://fake.douyin.com/x",
    "https://someone@www.douyin.com/x", "https://www.douyin.com:9999/x"
  ]) assert.equal(readSelection({ pageUrl, selectionText: "x" }, "id", 1), undefined);
  assert.equal(readSelection({ pageUrl: "https://www.douyin.com/", frameUrl: "https://www.xiaohongshu.com/", selectionText: "x" }, "id", 1), undefined);
  assert.equal(readSelection({ pageUrl: "https://www.douyin.com/", selectionText: "x".repeat(8001) }, "id", 1), undefined);
  assert.equal(validHandoff(BRIDGE + "/"), true);
  assert.equal(validHandoff(BRIDGE + "/unrelated"), false);
  assert.equal(validHandoff("http://127.0.0.1:43284/"), false);
});

test("manifest grants no official webpage injection permissions", async () => {
  const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.permissions, ["contextMenus", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.content_scripts.map(entry => entry.matches), [["http://127.0.0.1/*"]]);
  assert.equal(SOURCE_PATTERNS.length, 4);
});

test("the loopback content script fills the draft without importing or accessing other tabs", async () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const source = await readFile(new URL("./handoff.js", import.meta.url), "utf8");
  const calls = [];
  const text = { value: "", dataset: {}, dispatchEvent: event => calls.push(event.type), focus: () => calls.push("focus") };
  const platform = { value: "douyin-personal", dispatchEvent: event => calls.push(event.type) };
  const note = { hidden: true };
  const document = {
    querySelector: selector => selector.startsWith("meta") ? {} : text,
    getElementById: element => element === "platform" ? platform : note
  };
  const location = new URL(BRIDGE + "/#capture=" + id);
  runInNewContext(source, {
    document, location, Event, history: { replaceState: (...args) => calls.push(args[2]) },
    chrome: { runtime: { async sendMessage(value) {
      calls.push(value.type);
      return { platform: "xiaohongshu-personal", hostname: "www.xiaohongshu.com",
        id, time: 1760000000123, text: "<原消息正文>" };
    } } }
  });
  await Promise.resolve();
  assert.equal(text.value, "<原消息正文>");
  assert.equal(text.dataset.captureId, id);
  assert.equal(platform.value, "xiaohongshu-personal");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /www\.xiaohongshu\.com/);
  assert.deepEqual(calls, ["rabi-selected-text", "/", "change", "input", "focus"]);
});
