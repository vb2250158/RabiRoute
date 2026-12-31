import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";

const file = new URL("../../src/plugins/io.rabiroute.manager.core/web/components/RoleChatConversation.vue", import.meta.url);
const { descriptor } = parse(readFileSync(file, "utf8"));
const script = ts.transpileModule(compileScript(descriptor, { id: "role-chat-pages" }).content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const page = (cursor: number, hasMore = false) =>
  Response.json({ code: 0, data: { messages: [{ id: String(cursor), cursor }], hasMore } });

function mount(t: TestContext, respond: (signal: AbortSignal) => Promise<Response>) {
  const requests: string[] = [], deadlines: AbortController[] = [];
  const service = {
    events: () => ({ addEventListener() {}, close() {} }),
    fetch(url: string, init: RequestInit) {
      assert.equal(init.method, undefined);
      requests.push(url);
      return respond(init.signal!);
    }
  };
  const callbacks: (() => void)[] = [], cleanup: (() => void)[] = [];
  const target = { addEventListener() {}, removeEventListener() {}, hidden: false, hasFocus: () => true };
  const exports: any = {};
  vm.runInNewContext(script, { exports, Error, AbortController, window: target, document: target,
    AbortSignal: {
      any: (signals: AbortSignal[]) => AbortSignal.any(signals),
      timeout(ms: number) {
        assert.ok(ms > 0 && Number.isFinite(ms));
        const deadline = new AbortController();
        deadlines.push(deadline);
        return deadline.signal;
      }
    },
    IntersectionObserver: class {
      constructor(readonly notify: (entries: object[]) => void) {}
      observe() { this.notify([{ isIntersecting: true }]); }
      disconnect() {}
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    require(id: string) {
      if (id === "vue") return { ...vue, onMounted: (cb: () => void) => callbacks.push(cb),
        onBeforeUnmount: (cb: () => void) => cleanup.push(cb) };
      if (id === "vue-router") return { useRoute: () => ({ query: {} }) };
      if (id.endsWith("/i18n/index")) return { useI18n: () => ({ t: String }) };
      if (id.endsWith("/roleScopedNavigation")) return { roleMessageHistoryPath: String };
      if (id.endsWith("/personaServiceClient")) return { providePersonaService: () => service };
      if (id.endsWith("/useRoleChatPreviews")) return { useRoleChatClock: () => ({ now: vue.ref(new Date()), setClockActive() {} }) };
      if (id.endsWith("/roleChatProgress")) return { useRoleChatProgress: (rows: unknown) => ({ rows, changed() {}, setActive() {} }) };
      if (id.endsWith(".vue") || id.endsWith("/historyConversationPresentation") || id.endsWith("/roleChatDraft")) return {};
      throw new Error(id);
    }
  });
  const scope = vue.effectScope();
  const view = scope.run(() => exports.default.setup({ roleId: "Fixture", source: "", title: "Fixture", draft: { state: {} } }, { expose() {} }));
  t.after(() => { cleanup.forEach(cb => cb()); scope.stop(); });
  view.panel.value = {};
  callbacks.forEach(cb => cb());
  return { view, requests, deadlines };
}

test("a hanging first page releases loading on timeout and can be retried", async t => {
  let stalled = true;
  const { view, deadlines, requests } = mount(t, signal => stalled
    ? new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
    : Promise.resolve(page(5)));
  deadlines[0]!.abort();
  await turn();
  assert.equal(view.loading.value, false);
  assert.match(view.loadError.value, /超时/);
  stalled = false;
  await view.sync();
  assert.equal(view.loadError.value, "");
  assert.equal(view.messages.value[0].cursor, 5);
  assert.deepEqual(requests, ["/api/roles/Fixture/role-chat", "/api/roles/Fixture/role-chat"]);
});

test("new messages do not erase an older failure and retry loads the original before cursor", async t => {
  const results = [page(5, true), Response.json({ code: 1, message: "Older failed" }, { status: 503 }), page(6), page(4)];
  const { view, requests } = mount(t, async () => results.shift()!);
  await turn();
  await view.loadOlder();
  assert.equal(view.olderError.value, "Older failed");
  await view.sync();
  assert.equal(view.olderError.value, "Older failed");
  assert.equal(view.loadError.value, "");
  assert.match(descriptor.template!.content, /<v-alert v-if="olderError"[^>]*>[^<]*<v-btn [^>]*@click="loadOlder"/);
  await view.loadOlder();
  assert.equal(view.olderError.value, "");
  assert.deepEqual(requests.map(path => path.split("?")[1]), [undefined, "before=5", "after=5", "before=5"]);
  assert.deepEqual(Array.from(view.messages.value, (row: any) => row.cursor), [4, 5, 6]);
});

test("a late older response cannot unlock or merge into a resumed chat", async t => {
  const pending: ((response: Response) => void)[] = [];
  let initial = true;
  const { view } = mount(t, () => {
    if (initial) { initial = false; return Promise.resolve(page(5, true)); }
    return new Promise<Response>(resolve => pending.push(resolve));
  });
  await turn();
  const prior = view.loadOlder();
  view.tab.value = "archive";
  await vue.nextTick();
  assert.equal(view.loadingOlder.value, false);
  view.tab.value = "chat";
  await vue.nextTick();
  const resumed = view.loadOlder();
  pending[0]!(page(1));
  await prior;
  assert.equal(view.messages.value[0].cursor, 5);
  assert.equal(view.loadingOlder.value, true);
  pending[1]!(page(6));
  pending[2]!(page(4));
  await resumed;
  await turn();
  assert.equal(view.loadingOlder.value, false);
  assert.deepEqual(Array.from(view.messages.value, (row: any) => row.cursor), [4, 5, 6]);
});
