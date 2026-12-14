import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as catalog from "../../src/plugins/io.rabiroute.manager.video/web/pages/workbenchAgentCatalog";

const page = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/WorkbenchAgentChat.vue", import.meta.url);
const plain = (value: unknown) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const session = { kind: "session" as const, provider: "dsh", threadId: "thread-1", agentName: "DSH 主会话" };

const historyPage = {
  code: 0,
  data: {
    action: "read", agentAdapter: "dsh", threadId: "thread-1",
    history: {
      hasMore: false,
      records: [
        { event: { seq: 1, time: "2026-11-25T10:00:00Z", type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "帮我改一下开场" }] } } },
        { event: { seq: 2, time: "2026-11-25T10:00:05Z", type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "好的，我先看一版。" }] } } } },
        { event: { seq: 3, time: "2026-11-25T10:00:06Z", type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } } },
      ],
    },
  },
};

const requests: { url: string; body: any }[] = [];
let reply: (url: string, body: any) => unknown = () => historyPage;
let responseStatus = 200;
globalThis.fetch = (async (input: any, init: any) => {
  const url = typeof input === "string" ? input : String(input);
  const body = init?.body ? JSON.parse(init.body) : undefined;
  requests.push({ url, body });
  return { ok: responseStatus < 400, status: responseStatus, json: async () => structuredClone(await reply(url, body)) };
}) as typeof fetch;

function fixture(t: TestContext, props: Record<string, unknown>) {
  const require = createRequire(page), vue = require("vue");
  const descriptor = parse(fs.readFileSync(page, "utf8")).descriptor;
  const script = compileScript(descriptor, { id: "WorkbenchAgentChat" });
  const template = compileTemplate({ source: descriptor.template!.content, filename: page.pathname, id: "WorkbenchAgentChat", compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const cleanup: (() => void)[] = [], mounted: (() => void)[] = [];
  const module = { exports: {} as any };
  vm.runInNewContext(transformSync(script.content, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, structuredClone, URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, Date, JSON,
    require: (dependency: string) => dependency === "vue"
      ? { ...vue, onMounted: (fn: () => void) => mounted.push(fn), onBeforeUnmount: (fn: () => void) => cleanup.push(fn) }
      : dependency.includes("workbenchAgentCatalog") ? catalog : dependency.endsWith(".vue") ? {} : require(dependency),
  });
  const scope = vue.effectScope();
  const reactiveProps = vue.reactive(props);
  const emits: unknown[][] = [];
  const model = scope.run(() => module.exports.default.setup(reactiveProps, { expose() {}, emit(...args: unknown[]) { emits.push(args); } }));
  mounted.forEach(fn => fn());
  t.after(() => { cleanup.forEach(fn => fn()); scope.stop(); });
  return { model, descriptor, props: reactiveProps, emits, flush: async () => { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); } };
}

test("an Agent session opens on its real conversation", async t => {
  const before = requests.length;
  const f = fixture(t, { selection: session });
  await f.flush();
  assert.deepEqual(plain(Array.from(f.model.messages.value, (row: any) => [row.role, row.text])), [["user", "帮我改一下开场"], ["assistant", "好的，我先看一版。"]]);
  const read = requests.slice(before).find(row => row.body?.action === "read");
  assert.equal(read?.body.threadId, "thread-1");
  assert.equal(read?.body.agentAdapter, "dsh");
});

test("reopened chat shows its cached page and applies the next run event without a polling loop", async t => {
  const records = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    __RABI_MANAGER_API_BASE__: "/manager/workbench-test",
    sessionStorage: {
      getItem: (key: string) => records.get(key),
      setItem: (key: string, value: string) => records.set(key, value),
      removeItem: (key: string) => records.delete(key),
    },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
    reply = () => historyPage;
    responseStatus = 200;
  });
  const first = fixture(t, { selection: session });
  await first.flush();
  assert.equal(first.model.messages.value.length, 2);

  let finishRead!: (value: unknown) => void;
  reply = () => new Promise(resolve => { finishRead = resolve; });
  const reopened = fixture(t, { selection: session, refreshKey: "run-1:succeeded", submitAsRun: true });
  assert.equal(reopened.model.messages.value.length, 2);
  await reopened.flush();
  finishRead({ code: -1, message: "暂时离线" });
  await reopened.flush();
  assert.equal(reopened.model.messages.value.length, 2);

  const newer = structuredClone(historyPage);
  newer.data.history.records[1]!.event.data.message!.content[0]!.text = "更新后的回复";
  reply = () => newer;
  reopened.props.refreshKey = "run-2:succeeded";
  await reopened.flush();
  assert.equal(reopened.model.messages.value.at(-1).text, "更新后的回复");

  responseStatus = 403;
  reply = () => ({ code: -1, message: "禁止访问" });
  reopened.props.refreshKey = "run-3:succeeded";
  await reopened.flush();
  assert.equal(reopened.model.messages.value.length, 0);
  assert.ok(![...records.values()].some(value => value.includes("更新后的回复")));
});

test("a Workbench session groups confirmed history without absorbing a local pending row", async t => {
  const f = fixture(t, { selection: session });
  await f.flush();
  f.model.messages.value = [
    { id: 'first', role: 'user', text: 'First', time: '2026-11-25T10:00:00Z' },
    { id: 'second', role: 'user', text: 'Second', time: '2026-11-25T10:02:00Z' },
    { id: 'pending', role: 'user', text: 'Pending' },
    { id: 'third', role: 'user', text: 'Third', time: '2026-11-25T10:03:00Z' },
  ];
  assert.deepEqual([...f.model.grouping.value.joinsNext], ['first']);
  assert.deepEqual([...f.model.grouping.value.joinsPrevious], ['second']);
});

test("a CLI node explains that it has no session conversation", async t => {
  const f = fixture(t, { selection: { kind: "cli", provider: "codex" } });
  await f.flush();
  assert.equal(f.model.messages.value.length, 0);
  assert.match(f.descriptor.template!.content, /选择一个已接入的 Agent 会话/);
});

test("sending writes to the bound session and keeps the message visible", async t => {
  reply = () => ({ code: 0, data: { statusCode: 202 } });
  const before = requests.length;
  const f = fixture(t, { selection: session });
  await f.flush();
  f.model.draft.value = "  再短一点  ";
  await f.model.send();
  const sent = requests.slice(before).find(row => row.body?.action === "send");
  assert.equal(sent?.body.prompt, "再短一点");
  assert.equal(sent?.body.threadId, "thread-1");
  assert.equal(f.model.draft.value, "");
  assert.equal(f.model.messages.value.at(-1).text, "再短一点");
  assert.equal(f.model.receipt.value, "已投递，等待对方回复。");
  assert.equal(f.model.sending.value, false);
  reply = () => historyPage;
});

test("a failed history read stays visible and does not fabricate messages", async t => {
  reply = () => ({ code: -1, message: "会话读取失败" });
  const f = fixture(t, { selection: session });
  await f.flush();
  assert.equal(f.model.messages.value.length, 0);
  assert.match(f.model.error.value, /会话读取失败/);
  reply = () => historyPage;
});

test("an empty draft cannot be sent", async t => {
  const before = requests.filter(row => row.body?.action === "send").length;
  const f = fixture(t, { selection: session });
  await f.flush();
  f.model.draft.value = "   ";
  assert.equal(f.model.canSend.value, false);
  await f.model.send();
  assert.equal(requests.filter(row => row.body?.action === "send").length, before);
});

test("a bound Agent follow-up uses the node runner so it receives its own receipt and artifacts", async t => {
  const before = requests.filter(row => row.body?.action === "send").length;
  const f = fixture(t, { selection: session, submitAsRun: true });
  await f.flush();
  const text = "继续这一轮" + "字".repeat(21000) + "保留结尾";
  f.model.draft.value = text;
  await f.model.send();
  assert.deepEqual(plain(f.emits), [["append", text]]);
  assert.equal(requests.filter(row => row.body?.action === "send").length, before);
  assert.equal(f.model.draft.value, "");
});
