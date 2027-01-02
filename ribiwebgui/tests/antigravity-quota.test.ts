import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { parse } from "@vue/compiler-sfc";
import { h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createAntigravityQuota, quotaWindows, quotaGroupName } from "../src/components/antigravityQuotaState";
import { quotaCountdown, quotaTone, quotaWindowName } from "../src/components/modelQuotaPresentation";

const path = "/api/agent-adapters/antigravityCli/quota";
const groups = [
  { name: "Gemini Models", buckets: [
    { windowMinutes: 300, remainingFraction: 0.98535, resetsAt: "2027-01-04T09:30:00Z" },
    { windowMinutes: 10080, remainingFraction: 1, resetsAt: null },
  ] },
  { name: "Claude and GPT models", buckets: [
    { windowMinutes: 300, remainingFraction: 0, resetsAt: "2027-01-04T10:00:00Z" },
    { windowMinutes: 10080, remainingFraction: 0.15, resetsAt: "2027-01-09T11:30:00Z" },
  ] },
];
const success = () => Response.json({ code: 0, data: { groups } });

test("Antigravity shares one local read across list and details and explicitly refreshes both", async t => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.cache, "no-store");
    assert.equal(init.method ?? "GET", "GET");
    paths.push(url);
    return success();
  });
  const state = createAntigravityQuota();
  const closeRow = state.subscribe();
  assert.equal(state.loading.value, true);
  const closeDetail = state.subscribe();
  await turn();
  assert.deepEqual(state.groups.value, groups);
  closeDetail();
  const reopen = state.subscribe();
  assert.deepEqual(paths, [path]);
  await Promise.all([state.refresh(), state.refresh()]);
  assert.deepEqual(paths, [path, path + "?refresh=1"]);
  closeRow();
  assert.deepEqual(state.groups.value, groups);
  reopen();
  assert.deepEqual(state.groups.value, []);
});

test("invalid and denied quota reads clear old values and allow a retry", async t => {
  const responses = [
    success(), new Response(null, { status: 403 }),
    Response.json({ code: 0, data: { groups: [{ name: "Unknown", buckets: [
      { windowMinutes: 300, remainingFraction: 103, resetsAt: null },
    ] }] } }),
    Response.json({ code: 0, data: { groups: [] } }), success(),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const state = createAntigravityQuota();
  const close = state.subscribe();
  await turn();
  for (const failed of [true, true, false]) {
    await state.refresh();
    assert.equal(state.failed.value, failed);
    assert.deepEqual(state.groups.value, []);
  }
  await state.refresh();
  assert.equal(state.failed.value, false);
  assert.deepEqual(state.groups.value, groups);
  close();
});

test("unmount cancels pending quota reads and late results cannot replace a new session", async t => {
  let finish!: (value: Response) => void;
  let first!: AbortSignal;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    if (first) return Promise.resolve(success());
    first = init.signal!;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  const state = createAntigravityQuota();
  const remove = state.subscribe();
  remove();
  assert.equal(first.aborted, true);
  const close = state.subscribe();
  finish(new Response(null, { status: 403 }));
  await turn();
  assert.deepEqual(state.groups.value, groups);
  assert.equal(state.failed.value, false);
  close();
});

test("the service row preserves official groups, consistent percentage precision and reset countdowns", async () => {
  const file = new URL("../src/components/AntigravityQuota.vue", import.meta.url);
  const template = parse(await readFile(file, "utf8")).descriptor.template!.content;
  const periods = parse(await readFile(new URL("../src/components/QuotaPeriods.vue", import.meta.url), "utf8")).descriptor.template!.content;
  for (const english of [false, true]) {
    const label = (zh: string, en: string) => english ? en : zh;
    const html = await renderToString(h({
      template,
      components: {
        VBtn: { template: "<button />" },
        QuotaPeriods: { props: ["windows", "now"], template: periods,
          setup: () => ({ label, quotaTone, quotaWindowName, quotaCountdown,
            percent: new Intl.NumberFormat(english ? "en" : "zh-CN", { style: "percent", maximumFractionDigits: 1 }) }) },
      },
      setup: () => ({ groups, loading: false, failed: false, quotaClock: Date.parse("2027-01-04T08:30:00Z"), quotaWindows, isEnglish: english, quotaGroupName,
        label, quotaWindowName, quotaTone, refreshLabel: "Refresh", refresh() {} }),
    }));
    assert.match(html, />Gemini<\/span>/);
    assert.ok(html.includes(label(">Claude 和 GPT</span>", ">Claude and GPT</span>")));
    assert.match(html, /98\.5%/);
    assert.ok(html.includes(label("1 小时 0 分钟 后重置", "1h 0m until reset")));
    assert.match(html, /data-tone="empty"/);
    assert.match(html, /data-tone="low"/);
    assert.equal(html.match(/<meter /g)?.length, 4);
    assert.equal(html.match(/<time /g)?.length, 3);
    assert.ok(html.includes(label("5 小时 剩余", "5h left")));
    assert.ok(html.includes(label("7 天 剩余", "7d left")));
    assert.ok(html.includes(label("重置时间未知", "Reset time unknown")));
  }
});
