import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountRefresh } from "../src/messageServices/model/accountRefresh";
import { accountConnectionState, messageInstanceKey, readAccountStates, reconcileMessageDirectory, validMessageDirectory } from "../src/messageServices/model/messageServiceSelection";
import { accountHistoryResource, messageServiceHistoryUrl } from "../src/messageServices/model/messageServiceHistoryClient";
import { messageServiceTranslations } from "../src/messageServices/translations";
import { pluginTranslations as adapter } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/translations";
import { pluginTranslations as persona } from "../../src/plugins/io.rabiroute.manager.persona/web/translations";

function heldDirectory() {
  const reads: Array<{ release: () => void; signal: AbortSignal; stale: () => boolean }> = [];
  const published: number[] = [];
  const service = createAccountRefresh(async (signal, stale) => {
    const index = reads.length;
    await new Promise<void>(release => reads.push({ release, signal, stale }));
    if (stale()) return false;
    published.push(index);
    return true;
  });
  return { service, published, reads };
}

test("notification bursts share one trailing read and only the newest result is visible", async () => {
  const { service, reads, published } = heldDirectory();
  const first = service.refresh();
  await Promise.resolve();
  for (let n = 0; n < 25; ++n) assert.equal(service.refresh(), first);
  assert.equal(reads.length, 1);
  assert.equal(reads[0]!.stale(), true);
  reads[0]!.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 2);
  reads[1]!.release();
  assert.equal(await first, true);
  assert.deepEqual(published, [1]);
});

test("continuous runtime hints do not starve publication or hold an account save behind the next sample", async () => {
  const { service, reads, published } = heldDirectory();
  const save = service.refresh();
  await Promise.resolve();
  for (let i = 0; i < 3; i++) {
    for (let n = 0; n < 25; n++) service.sampleStatus();
    assert.equal(reads.length, i + 1);
    assert.equal(reads[i]!.stale(), false);
    reads[i]!.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads.length, i + 2);
    assert.equal(published[i], i);
    if (!i) assert.equal(await save, true);
  }
  service.sampleStatus();
  service.invalidate();
  reads[3]!.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(published, [0, 1, 2]);
  assert.equal(reads.length, 4);
});

test("a directory change supersedes a status read and also consumes its pending sample", async () => {
  const { service, reads, published } = heldDirectory();
  service.sampleStatus();
  await Promise.resolve();
  service.sampleStatus();
  const change = service.refresh();
  service.sampleStatus();
  assert.equal(reads[0]!.stale(), true);
  reads[0]!.release();
  await new Promise(resolve => setImmediate(resolve));
  reads[1]!.release();
  assert.equal(await change, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(published, [1]);
  assert.equal(reads.length, 2);
});

test("an old response to the same URL cannot revive a revoked account or cancel a fresh retry", async () => {
  const { service, reads, published } = heldDirectory();
  const old = service.refresh();
  await Promise.resolve();
  assert.equal(service.refresh(), old);
  service.invalidate();
  const fresh = service.refresh();
  await Promise.resolve();
  assert.equal(reads[0]!.signal.aborted, true);
  reads[0]!.release();
  assert.equal(await old, false);
  assert.equal(reads.length, 2);
  assert.equal(reads[1]!.stale(), false);
  reads[1]!.release();
  assert.equal(await fresh, true);
  assert.deepEqual(published, [1]);
  const later = service.refresh();
  await Promise.resolve();
  void service.refresh();
  service.dispose();
  reads[2]!.release();
  assert.equal(await later, false);
  assert.equal(await service.refresh(), false);
  assert.deepEqual(published, [1]);
  assert.equal(reads.length, 3);
});

test("an unmounted account directory suppresses a queued read before dispatch", async () => {
  const { service, reads } = heldDirectory();
  const job = service.refresh();
  service.dispose();
  assert.equal(await job, false);
  assert.equal(reads.length, 0);
});

test("an ambiguous or malformed account directory never falls through to a different account", () => {
  const one = { gatewayId: "g", name: "name", adapter: "napcat", instanceId: "one" };
  const unnamed = { gatewayId: "x", name: "single", adapter: "other" };
  assert.equal(validMessageDirectory([one, { ...one, instanceId: "two" }, unnamed]), true);
  assert.equal(validMessageDirectory([]), true);
  for (const other of [null, true, {}, { ...one, instanceId: " " }, { ...one, instanceId: undefined },
    { ...one, name: "other" }, { ...one, adapter: 3 }, { ...unnamed, instanceId: 4 }, { ...unnamed, acceptsLegacyInstance: "false" }]) {
    assert.equal(validMessageDirectory([one, other]), false);
  }
});

test("history parameters carry the selected connection and never a prior account or route", () => {
  const query = new URLSearchParams("gatewayId=old&routeId=stale&adapter=napcat&instanceId=one&instanceId=two&conversationKey=chat");
  const legacy = new URL(messageServiceHistoryUrl({ gatewayId: "g", adapter: "endpoint" }, "messages", query), "http://localhost/");
  assert.equal(legacy.pathname, "/api/message-services/messages");
  assert.deepEqual(Object.fromEntries(legacy.searchParams), { gatewayId: "g", adapter: "endpoint", conversationKey: "chat" });
  const next = new URL(messageServiceHistoryUrl({ directory: "message-accounts", gatewayId: "g", adapter: "napcat", instanceId: "new" }, "messages", query), "http://localhost/");
  assert.equal(next.pathname, "/api/message-accounts/messages");
  assert.deepEqual(next.searchParams.getAll("instanceId"), ["new"]);
  assert.equal(next.searchParams.has("routeId"), false);
  assert.equal(query.getAll("instanceId").length, 2);
});

test("either supported owner supplies its own message page text", () => {
  for (const lang of ["en", "ja"] as const) {
    const labels = Object.entries(messageServiceTranslations[lang]);
    assert.ok(labels.length > 18);
    for (const [key, expected] of labels) {
      for (const dictionary of [adapter[lang], persona[lang]]) {
        assert.equal((dictionary as Record<string, string>)[key], expected, key);
      }
    }
  }
});

test("only the active source owns a history failure, including QQ route and instance identity", () => {
  const a = { directory: "message-accounts" as const, gatewayId: "one", adapter: "napcat", instanceId: "user1" };
  const path = (url: string) => new URL(url, "http://localhost/");
  const stored = path(messageServiceHistoryUrl(a, "messages", new URLSearchParams({ conversationKey: "same" })));
  assert.equal(accountHistoryResource(stored, a), "account");
  assert.equal(accountHistoryResource(stored, { ...a, gatewayId: "two" }), "inactive");
  assert.equal(accountHistoryResource(stored, { ...a, instanceId: "user2" }), "inactive");
  assert.equal(accountHistoryResource(stored, { ...a, directory: "message-services" }), "inactive");
  assert.equal(accountHistoryResource(stored), "inactive");
  stored.searchParams.append("instanceId", "user1");
  assert.equal(accountHistoryResource(stored, a), "inactive");
  const native = path("/api/agent/qq/history?routeId=one&instanceId=user1");
  assert.equal(accountHistoryResource(native, a), "native");
  assert.equal(accountHistoryResource(native, { ...a, gatewayId: "two" }), "inactive");
  assert.equal(accountHistoryResource(native, { ...a, instanceId: undefined }), "inactive");
  assert.equal(accountHistoryResource(native, { ...a, adapter: "wecom" }), "inactive");
  assert.equal(accountHistoryResource(path("/api/message-accounts/instances"), a), undefined);
  assert.equal(accountHistoryResource(path("/api/social-media/capabilities")), undefined);
});

test("compact account state matches each exact account independently of list order", () => {
  const first = { gatewayId: "a", adapter: "napcat", instanceId: "one", name: "Account" };
  const second = { ...first, gatewayId: "b" };
  const entries = [first, second];
  const online = { ...first, enabled: true, loggedIn: true };
  const pending = { ...second, enabled: true, authenticated: false };
  const states = readAccountStates(entries, [pending, online]);
  assert.ok(states);
  const own = states.get(messageInstanceKey(first));
  const other = states.get(messageInstanceKey(second));
  assert.equal(accountConnectionState(own, own?.running), "已登录");
  assert.equal(accountConnectionState(other, other?.running), "尚未登录");
  assert.equal(accountConnectionState({ ...online, enabled: false }, true), "已停用");
  assert.equal(accountConnectionState(online, false), "未连接");
  assert.equal(accountConnectionState({ enabled: true }, true), "状态未知");
  assert.equal(readAccountStates(entries, undefined), undefined);
  for (const invalid of [null, {}, [], [online, online], [online], [online, { ...pending, gatewayId: "c" }],
    [online, { ...pending, instanceId: "unknown" }], [online, { ...pending, connected: "true" }],
    [online, { ...pending, remoteRole: 1 }], [online, { ...pending, roleTitle: [] }]]) {
    assert.equal(readAccountStates(entries, invalid), null);
  }
});

test("renaming or moving a different account retains the active conversation, changing its scope retires it", () => {
  const a = { gatewayId: "a", adapter: "napcat", instanceId: "one", name: "Account", acceptsLegacyInstance: true };
  const b = { ...a, gatewayId: "b" };
  const list = [a, b];
  const revoked: string[] = [];
  const retire = (item: { gatewayId: string }) => { revoked.push(item.gatewayId); };
  assert.equal(reconcileMessageDirectory(list, [{ ...a }, { ...b }], retire), list);
  const moved = reconcileMessageDirectory(list, [{ ...b, name: "Renamed" }, { ...a }], retire);
  assert.equal(moved[1], a);
  assert.equal(moved[0].name, "Renamed");
  assert.deepEqual(revoked, []);
  const scoped = reconcileMessageDirectory(moved, [{ ...a, acceptsLegacyInstance: false }], retire);
  assert.notEqual(scoped[0], a);
  assert.deepEqual(revoked.sort(), ["a", "b"]);
});
