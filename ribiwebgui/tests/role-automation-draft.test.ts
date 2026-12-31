import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import type { RoleConfiguration } from "@shared/roleConfiguration";

test("editing a role setting never subscribes it to a message endpoint", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; setActivePinia(undefined); });
  const storage = new Map<string, string>();
  for (const [name, value] of Object.entries({
    window: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }),
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, data: string) => storage.set(key, data),
      removeItem: (key: string) => storage.delete(key)
    }
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); });
  }
  const { useRoleStore } = await import("../src/stores/roleStore");
  async function edit(initial: Record<string, unknown>) {
    setActivePinia(createPinia());
    const roles = useRoleStore();
    let config = initial;
    const writes: Array<{ expectedRevision: string; config: RoleConfiguration }> = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "/api/roles/Example/configuration");
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        config = body.config;
      }
      return Response.json({ code: 0, data: {
        roleId: "Example", revision: String(writes.length + 1), archivedAt: null, routes: [], config
      } });
    };
    try {
      await roles.select("Example");
      assert.equal(roles.ready, true, roles.error);
      assert.equal(roles.dirty, false);
      const originalIds = roles.draft!.automationRules?.map(rule => rule.id);
      roles.draft!.speechTriggerKeywords = ["edited"];
      await roles.flushConfig();
      assert.equal(writes.length, 1);
      assert.equal(writes[0].expectedRevision, "1");
      assert.deepEqual(writes[0].config.speechTriggerKeywords, ["edited"]);
      assert.deepEqual(writes[0].config.automationRules?.map(rule => rule.id), originalIds);
      await roles.load();
      assert.equal(roles.error, "");
      assert.equal(roles.dirty, false);
      assert.deepEqual(roles.draft!.automationRules?.map(rule => rule.id), originalIds);
      return writes[0].config;
    } finally {
      roles.$dispose();
    }
  }

  const target = { kind: "recipient", recipientId: "primary" };
  const privateRule = { id: "private-only", routeKinds: ["private"], enabled: false, targetUserId: "456",
    sourceRouteIds: ["inbox"], regex: "^allowed$", agentTarget: target, template: "keep" };

  await t.test("a role with no rules or an empty legacy list stays empty", async () => {
    for (const input of [{}, { notificationRules: [] }]) {
      const saved = await edit(input);
      assert.deepEqual(saved.automationRules, []);
      assert.deepEqual(saved.notificationRules, []);
    }
  });
  await t.test("an explicit empty list wins over a retired notification copy", async () => {
    const saved = await edit({ automationRules: [], notificationRules: [{ ...privateRule, enabled: true }] });
    assert.deepEqual(saved.automationRules, []);
    assert.deepEqual(saved.notificationRules, []);
  });
  await t.test("legacy message filters stay scoped without generating additional default recipients", async () => {
    const saved = await edit({ notificationRules: [privateRule] });
    assert.deepEqual(saved.automationRules?.map(rule => rule.id), ["private-only"]);
    assert.deepEqual(saved.notificationRules?.map(rule => rule.id), ["private-only"]);
    const [projected] = saved.notificationRules!;
    assert.equal(projected.enabled, false);
    assert.equal(projected.targetUserId, "456");
    assert.equal(projected.regex, "^allowed$");
    assert.deepEqual(projected.routeKinds, ["private"]);
    assert.deepEqual(projected.sourceRouteIds, ["inbox"]);
    assert.deepEqual(projected.agentTarget, target);
  });
  await t.test("a legacy timer stays paused on its original connection and retains its interval", async () => {
    const saved = await edit({ notificationRules: [{ id: "timer", enabled: true, routeKinds: ["heartbeat"],
      sourceRouteIds: ["inbox"], agentTarget: target, template: "task",
      schedules: [{ id: "paused", enabled: false, type: "interval", intervalSeconds: 91 }] }] });
    assert.deepEqual(saved.notificationRules?.map(rule => rule.id), ["timer"]);
    assert.deepEqual(saved.automationRules?.map(rule => rule.id), ["timer", "scheduled-timer-paused"]);
    const scheduled = saved.automationRules![1];
    assert.equal(scheduled.enabled, false);
    assert.deepEqual(scheduled.sourceRouteIds, ["inbox"]);
    assert.equal(scheduled.trigger.type, "schedule");
    assert.equal(scheduled.trigger.schedule.intervalSeconds, 91);
    assert.equal(scheduled.trigger.schedule.enabled, false);
  });
});
