import assert from "node:assert/strict";
import test from "node:test";
import { filterGooseSessions, paginateGooseSessions, toGooseScanAuth, toGooseScanProject, toGooseScanSession } from "./gooseManagerApi.js";
import type { GooseAuthState, GooseSessionRow } from "../gooseContract.js";

function row(id: string, overrides: Partial<GooseSessionRow> = {}): GooseSessionRow {
  return { id, name: id, source: "cli", userNamed: false, ...overrides };
}

test("扫描会话映射保留完整 ID、名称、目录与时间", () => {
  const mapped = toGooseScanSession(row("20251201_1", {
    name: "my-project",
    workingDir: "C:\\work\\repo-a",
    updatedAt: "2025-12-01T09:00:00.000Z",
    userNamed: true
  }));
  assert.deepEqual(mapped, {
    id: "20251201_1",
    name: "my-project",
    projectPath: "C:\\work\\repo-a",
    updatedAt: "2025-12-01T09:00:00.000Z",
    userNamed: true
  });
});

test("扫描项目映射保留是否存在标记", () => {
  assert.deepEqual(toGooseScanProject({ label: "repo-a", path: "C:\\work\\repo-a", exists: false }), {
    label: "repo-a",
    path: "C:\\work\\repo-a",
    exists: false
  });
});

test("共享 auth 形状把 configured 映射为 loggedIn，不携带凭据细节", () => {
  const auth: GooseAuthState = {
    required: true,
    configured: true,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    method: "config",
    loginCommand: "goose configure",
    loginUrl: "https://goose-docs.ai/docs/getting-started/providers",
    message: "已配置 provider anthropic。",
    details: ["provider 来自 config.yaml 的 active_provider：anthropic。"]
  };
  assert.deepEqual(toGooseScanAuth(auth), {
    required: true,
    loggedIn: true,
    loginUrl: "https://goose-docs.ai/docs/getting-started/providers",
    message: "已配置 provider anthropic。"
  });
  const unconfigured = toGooseScanAuth({ ...auth, configured: false, provider: undefined, model: undefined });
  assert.equal(unconfigured.loggedIn, false);
});

test("会话查询按名称、目录与 ID 过滤", () => {
  const sessions = [
    row("a", { name: "my-project", workingDir: "C:\\work\\repo-a" }),
    row("b", { name: "other", workingDir: "C:\\work\\repo-b" })
  ];
  assert.deepEqual(filterGooseSessions(sessions, "MY-PRO").map(item => item.id), ["a"]);
  assert.deepEqual(filterGooseSessions(sessions, "repo-b").map(item => item.id), ["b"]);
  assert.deepEqual(filterGooseSessions(sessions, "b").map(item => item.id), ["b"]);
  assert.equal(filterGooseSessions(sessions, "").length, 2);
});

test("会话分页报告 hasMore 与 nextOffset", () => {
  const sessions = Array.from({ length: 5 }, (_value, index) => row(`s${index}`));
  const first = paginateGooseSessions(sessions, 0, 2);
  assert.equal(first.page.length, 2);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextOffset, 2);
  const last = paginateGooseSessions(sessions, 4, 2);
  assert.equal(last.page.length, 1);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextOffset, undefined);
});
