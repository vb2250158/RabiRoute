import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parse } from "@vue/compiler-sfc";
import { h } from "vue";
import { renderToString } from "vue/server-renderer";
import { accountStatus, codexProxyMessage, codexQuotaMessage, codexQuotaWindows, groupQuotaAccounts, quotaTone, quotaWindowName, type QuotaAccount } from "../src/components/modelQuotaPresentation";
import { apiModelLibraryRows } from "../src/components/modelLibraryPresentation";

test("Codex switch stays visible but disabled during a failed status check, then restores account-specific actions", async () => {
  const file = new URL("../src/components/CodexDesktopAction.vue", import.meta.url);
  const action = {
    template: parse(await readFile(file, "utf8")).descriptor.template!.content,
    props: ["desktop", "account", "login"],
    setup: () => ({ accountStatus, label: (zh: string) => zh }),
    components: {
      RrStatusBadge: { props: ["label"], template: "<span>{{ label }}</span>" },
      VBtn: { template: "<button><slot /></button>" },
    },
  };
  const account = { id: "a", number: 1, buckets: [] };
  const pending = { supported: false, busy: false, message: "正在读取" };
  const available = { supported: true, busy: false, currentId: "b" };
  const reading = await renderToString(h(action, { desktop: pending, account }));
  assert.match(reading, /<button[^>]*disabled[^>]*>.*>切换</);
  const error = await renderToString(h(action, { desktop: { ...pending, message: "读取超时" }, account, login: true }));
  assert.match(error, /<button[^>]*disabled[^>]*>.*>登录此账号</);
  const ready = await renderToString(h(action, { desktop: available, account }));
  assert.match(ready, />切换</);
  assert.doesNotMatch(ready, /disabled/);
  const auth = await renderToString(h(action, { desktop: available, account: { ...account, desktopLoginRequired: true } }));
  assert.match(auth, /授权并切换/);
  const active = await renderToString(h(action, { desktop: { ...available, currentId: "a" }, account }));
  assert.match(active, /当前登录/);
  assert.doesNotMatch(active, /<button/);
  assert.doesNotMatch(await renderToString(h(action, { account })), /<button/);
});

test("a saved Codex note appears inline without a reveal action and an empty note takes no space", async () => {
  const file = new URL("../src/components/QuotaAccountNote.vue", import.meta.url);
  const template = parse(await readFile(file, "utf8")).descriptor.template!.content;
  const row = {
    template,
    props: ["note", "readonly", "denied", "readStatus"],
    setup: () => ({
      name: "demo", account: {}, busy: false, editing: false, editRequested: false, saveFailed: false,
      localOnly: "Use localhost", edit() {}, retryRead() {}, label: (zh: string) => zh,
    }),
    components: {
      CodexPlan: () => null, VDialog: () => null, VCard: () => null, VCardText: () => null,
      VTextarea: () => null, VCardActions: () => null, VSpacer: () => null,
      VBtn: { template: "<button><slot /></button>" },
      ChatContent: { props: ["text"], template: "<div>{{ text }}</div>" },
    },
  };
  const saved = await renderToString(h(row, { note: "Project A" }));
  assert.match(saved, /Project A/);
  assert.doesNotMatch(saved, /查看备注|收起备注/);
  const renewal = await renderToString(h(row, { note: "Project A", readonly: true }));
  assert.match(renewal, /demo[\s\S]*Project A/);
  assert.doesNotMatch(renewal, /编辑|button/);
  assert.doesNotMatch(await renderToString(h(row, { note: "" })), /quota-note/);
  const loading = await renderToString(h(row, { readStatus: "loading" }));
  assert.match(loading, /正在读取备注/);
  assert.doesNotMatch(loading, /重新读取/);
  const slow = await renderToString(h(row, { readStatus: "slow", readonly: true }));
  assert.match(slow, /正在读取备注.*重新读取备注/);
  const failure = await renderToString(h(row, { readStatus: "failed", note: "Project A" }));
  assert.match(failure, /Project A.*无法读取备注.*重新读取备注/);
  const restricted = await renderToString(h(row, { denied: true }, {
    actions: ({ busy }: { busy: boolean }) => h("button", { disabled: busy }, "Remove account")
  }));
  assert.match(restricted, /Use localhost/);
  assert.match(restricted, /<button(?=[^>]*disabled)(?=[^>]*aria-label="编辑备注)[^>]*>/);
  assert.match(restricted, /<button>Remove account<\/button>/);
  assert.doesNotMatch(restricted, /model-quota-account-name|重新读取/);
});

const sample = (number: number, ...percentages: number[]): QuotaAccount => ({
  number, buckets: [{ id: "plan", name: null, windows: percentages.map(remainingPercent => ({
    remainingPercent, durationMinutes: 300, resetsAt: null
  })) }]
});

test("Codex result summaries keep both allowance windows, excluding feature-only and missing readings", () => {
  const account = sample(1, 78.5, 0);
  const main = account.buckets[0]!;
  main.id = "codex";
  main.windows[1]!.durationMinutes = 10080;
  account.buckets.unshift(...sample(2, 41).buckets);
  assert.deepEqual(codexQuotaWindows(account).map(w => w.remainingPercent), [78.5, 0]);
  assert.deepEqual(codexQuotaWindows({ ...account, stale: true }).map(w => quotaWindowName(w.durationMinutes, zh => zh)), ["5 小时", "7 天"]);
  assert.deepEqual([0, 15, 16].map(quotaTone), ["empty", "low", "normal"]);
  assert.deepEqual(codexQuotaWindows(sample(3, 100)), []);
  assert.deepEqual(codexQuotaWindows({ ...account, unavailable: true }), []);
  assert.deepEqual(codexQuotaWindows({ ...account, authorizationRequired: true }), []);
  assert.deepEqual(codexQuotaWindows(), []);
});

test("a failed or cached read never changes another account's live quota", () => {
  const accounts = [
    sample(1, 75, 0), { ...sample(2, 0), stale: true }, { ...sample(3), unavailable: true },
    sample(4, 50, 20), sample(5), { ...sample(6), authorizationRequired: true, unavailable: true },
    sample(7, 100), { ...sample(8, 60), stale: true }
  ];
  const groups = groupQuotaAccounts(accounts);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, group.map(account => account.number)])),
    { remaining: [4, 7], empty: [1], stale: [2, 8], auth: [6], failed: [3], unknown: [5] });
  assert.equal(accountStatus({ ...sample(1), credits: [{ remaining: 0, resetsAt: null }] }), "empty");
  assert.equal(accountStatus({ ...sample(1), credits: [{ remaining: 0, resetsAt: null }, { remaining: 10, resetsAt: null }] }), "remaining");
});

test("Codex grouping follows the main allowance, not exhausted add-ons or outdated readings", () => {
  const account = sample(1, 99);
  const main = account.buckets[0]!;
  main.id = "codex";
  account.buckets.unshift(...sample(2, 0).buckets);
  assert.equal(accountStatus(account), "remaining");
  assert.deepEqual(groupQuotaAccounts([account, sample(3, 75)], true).unknown.map(item => item.number), [3]);
  main.windows[0]!.remainingPercent = 0;
  assert.equal(accountStatus(account), "empty");
  main.windows[0]!.resetsAt = new Date(0).toISOString();
  assert.equal(accountStatus(account), "stale");
});

test("only rejected refresh grants prompt for sign-in, including on mixed-version hosts", () => {
  const zh = (value: string) => value;
  const en = (_: string, value: string) => value;
  assert.equal(accountStatus({ ...sample(1), authorizationRequired: true, quotaIssue: "refresh_reused" }), "auth");
  assert.equal(accountStatus({ ...sample(2), unavailable: true, quotaIssue: "region_restricted" }), "failed");
  assert.equal(accountStatus({ ...sample(3, 100), stale: true, quotaIssue: "refresh_unavailable" }), "stale");
  assert.match(codexQuotaMessage("region_restricted", zh), /地区/);
  assert.match(codexQuotaMessage("refresh_unavailable", en), /Try again/);
  assert.match(codexQuotaMessage("refresh_revoked", en), /revoked/);
  assert.equal(codexQuotaMessage(undefined, en), "");
  assert.equal(codexQuotaMessage("unknown" as QuotaAccount["quotaIssue"], zh), "");
});

test("proxy failures have the same local guidance for calls and quota without prompting sign-in", () => {
  const zh = (value: string) => value;
  const en = (_: string, value: string) => value;
  for (const [issue, code, guidance, english] of [
    ["proxy_required", "MODEL_SERVICE_CODEX_PROXY_REQUIRED", /代理和绕过设置/, /bypass settings/],
    ["proxy_unavailable", "MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE", /检查代理服务/, /proxy service/],
  ] as const) {
    assert.equal(accountStatus({ ...sample(1), unavailable: true, quotaIssue: issue }), "failed");
    assert.equal(accountStatus({ ...sample(2, 70), stale: true, quotaIssue: issue }), "stale");
    assert.equal(codexQuotaMessage(issue, zh), codexProxyMessage(code, zh));
    assert.match(codexQuotaMessage(issue, zh), guidance);
    assert.match(codexProxyMessage(code, en), english);
    assert.doesNotMatch(codexQuotaMessage(issue, zh), /登录/);
  }
  assert.equal(codexProxyMessage("MODEL_SERVICE_CODEX_PROXY_UNKNOWN", zh), "");
});

test("service search includes capabilities and preserves the provider for quota reads", () => {
  const entries = ["workbuddy-http", "codex-subscription"].map(provider => ({
    id: provider, provider, modelId: "model", name: "Example", runtime: "API", runtimeIcon: "mdi-api", size: "",
    abilities: [{ id: "text", label: "文字对话", description: "文字" }],
  }));
  assert.deepEqual(apiModelLibraryRows(entries, "对话", false).map(row => row.quotaSource), ["workbuddy-http", "codex-subscription"]);
  assert.equal(apiModelLibraryRows(entries, "workBuddy", false)[0]?.name, "WorkBuddy API");
  assert.equal(apiModelLibraryRows(entries, "图片", false).length, 0);
});
