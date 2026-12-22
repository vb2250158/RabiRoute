import assert from "node:assert/strict";
import test from "node:test";
import { accountStatus, groupQuotaAccounts, type QuotaAccount } from "../src/components/modelQuotaPresentation";
import { apiModelLibraryRows } from "../src/components/modelLibraryPresentation";

const sample = (number: number, ...percentages: number[]): QuotaAccount => ({
  number, buckets: [{ id: "plan", name: null, windows: percentages.map(remainingPercent => ({
    remainingPercent, durationMinutes: 300, resetsAt: null
  })) }]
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

test("service search includes capabilities and preserves the provider for quota reads", () => {
  const entries = ["workbuddy-http", "codex-subscription"].map(provider => ({
    id: provider, provider, modelId: "model", name: "Example", runtime: "API", runtimeIcon: "mdi-api", size: "",
    abilities: [{ id: "text", label: "文字对话", description: "文字" }],
  }));
  assert.deepEqual(apiModelLibraryRows(entries, "对话", false).map(row => row.quotaSource), ["workbuddy-http", "codex-subscription"]);
  assert.equal(apiModelLibraryRows(entries, "workBuddy", false)[0]?.name, "WorkBuddy API");
  assert.equal(apiModelLibraryRows(entries, "图片", false).length, 0);
});
