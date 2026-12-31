import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";

function configuration(roleId = "Example", revision = "1", archivedAt: string | null = null) {
  return Response.json({ code: 0, data: {
    roleId, revision, archivedAt, config: { speechTriggerKeywords: ["old"] }, routes: []
  } });
}

test("a role refresh respects local edits, authorization and source changes", async t => {
  const original = globalThis.fetch;
  const storage = new Map<string, string>();
  const replacements = {
    window: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }),
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    }
  };
  for (const [name, value] of Object.entries(replacements)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); });
  }
  t.after(() => { globalThis.fetch = original; });
  const { useRoleStore } = await import("../src/stores/roleStore");
  for (const outcome of ["success", "offline", "denied", "archived", "switched"]) {
    await t.test(outcome, async () => {
      setActivePinia(createPinia());
      const roles = useRoleStore();
      let finish!: (response: Response) => void;
      const delayed = new Promise<Response>(resolve => { finish = resolve; });
      let initial = true;
      const writes: Array<{ expectedRevision: string; config: { speechTriggerKeywords: string[] } }> = [];
      globalThis.fetch = async (url, init) => {
        if (String(url).includes("/Other/")) return configuration("Other");
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body));
          writes.push(body);
          return Response.json({ code: 0, data: { roleId: "Example", revision: "2", config: body.config, archivedAt: null, routes: [] } });
        }
        if (initial) { initial = false; return configuration(); }
        return delayed;
      };
      await roles.select("Example");
      const pending = roles.load();
      if (outcome === "switched") await roles.select("Other");
      else roles.draft!.speechTriggerKeywords = ["edited"];
      finish(outcome === "denied" ? new Response("Forbidden", { status: 403 })
        : outcome === "offline" ? Response.json({ code: 1, message: "offline" }, { status: 503 })
        : configuration("Example", "newer", outcome === "archived" ? "2026-01-01" : null));
      await pending;
      if (outcome === "success" || outcome === "offline") {
        assert.deepEqual(roles.draft?.speechTriggerKeywords, ["edited"]);
        assert.equal(roles.dirty, true);
        assert.equal(roles.error, outcome === "offline" ? "offline" : "");
        await roles.flushConfig();
        assert.equal(writes.length, 1);
        assert.equal(writes[0].expectedRevision, "1");
        assert.deepEqual(writes[0].config.speechTriggerKeywords, ["edited"]);
        assert.equal(roles.dirty, false);
      } else {
        assert.equal(writes.length, 0);
        assert.equal(roles.dirty, false);
        if (outcome === "denied") { assert.equal(roles.draft, null); assert.equal(roles.detail, null); }
        if (outcome === "archived") { assert.equal(roles.archived, true); assert.equal(roles.ready, false); }
        if (outcome === "switched") assert.equal(roles.detail?.roleId, "Other");
      }
      roles.$dispose();
    });
  }

  await t.test("changing source during a pending local read isolates the same role and a subsequent authorization failure", async () => {
    setActivePinia(createPinia());
    const roles = useRoleStore();
    let deny = false;
    let finish!: (value: Response) => void;
    const local = new Promise<Response>(resolve => { finish = resolve; });
    globalThis.fetch = async url => {
      if (url === "/meta") return Response.json({ applicationGenerationId: "generation", managerInstanceId: "host", health: { live: true, state: "healthy" } });
      if (url === "/api/rabilink/peer/persona/bootstrap") {
        if (deny) return new Response("Forbidden", { status: 403 });
        return Response.json({ code: 0, data: { deviceId: "peer" } });
      }
      if (url === "/api/roles/Example/configuration") return local;
      assert.equal(url, "/api/rabilink/peer/http/peer/manager/api/roles/Example/configuration");
      return configuration("Example", "remote");
    };
    const originalRead = roles.select("Example");
    await roles.select("Example", "peer");
    finish(configuration("Example", "local"));
    await originalRead;
    assert.equal(roles.detail?.revision, "remote");
    assert.equal(roles.draft?.agentRoleDeviceId, "peer");
    deny = true;
    await roles.load();
    assert.equal(roles.detail, null);
    assert.equal(roles.draft, null);
    roles.$dispose();
  });

  await t.test("a late refresh cannot roll back a successful concurrent save", async () => {
    setActivePinia(createPinia());
    const roles = useRoleStore();
    let initial = true;
    let finishRead!: (value: Response) => void;
    let finishWrite!: () => void;
    const delayed = new Promise<Response>(resolve => { finishRead = resolve; });
    globalThis.fetch = async (_url, init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return new Promise<Response>(resolve => {
          finishWrite = () => resolve(Response.json({ code: 0, data: { roleId: "Example", revision: "2", config: body.config, archivedAt: null, routes: [] } }));
        });
      }
      if (initial) { initial = false; return configuration(); }
      return delayed;
    };
    await roles.select("Example");
    roles.draft!.speechTriggerKeywords = ["saved"];
    const saving = roles.flushConfig();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(roles.saving, true);
    const reading = roles.load();
    finishWrite();
    await saving;
    finishRead(configuration());
    await reading;
    assert.equal(roles.detail?.revision, "2");
    assert.deepEqual(roles.draft?.speechTriggerKeywords, ["saved"]);
    assert.equal(roles.dirty, false);
    roles.$dispose();
  });

  await t.test("a displayed draft never becomes a different computer's draft just because the role ID matches", async () => {
    setActivePinia(createPinia());
    const roles = useRoleStore();
    const requests: string[] = [];
    globalThis.fetch = async (url, init) => {
      requests.push(String(url));
      if (url === "/meta") return Response.json({ applicationGenerationId: "gen", managerInstanceId: "host", health: { live: true, state: "healthy" } });
      if (url === "/api/rabilink/peer/persona/bootstrap") return Response.json({ code: 0, data: { deviceId: "peer" } });
      assert.equal(init?.method, undefined);
      return configuration("Example", String(url).includes("/peer/") ? "peer" : "local");
    };
    await roles.select("Example", "");
    assert.equal(roles.ready, true);
    roles.sourceDeviceId = "peer";
    assert.equal(roles.ready, false);
    await roles.select("Example", "peer");
    assert.equal(roles.detail?.revision, "peer");
    assert.equal(roles.draft?.agentRoleDeviceId, "peer");
    assert.equal(roles.ready, true);
    assert.equal(requests.filter(p => p.endsWith("/roles/Example/configuration")).length, 2);
    roles.$dispose();
  });

  await t.test("a mismatched configuration never becomes editable under the selected role", async () => {
    setActivePinia(createPinia());
    const roles = useRoleStore();
    globalThis.fetch = async () => configuration("Another");
    await roles.select("Example");
    assert.equal(roles.ready, false);
    assert.equal(roles.detail, null);
    assert.equal(roles.draft, null);
    assert.match(roles.error, /不一致/);
    roles.$dispose();
  });

  await t.test("navigation cancellation prevents a late first page from selecting or requesting another role", async () => {
    const { findFirstAvailableRole } = await import("../src/stores/roleStore");
    const controller = new AbortController();
    let reads = 0;
    globalThis.fetch = async () => {
      reads++;
      controller.abort();
      return Response.json({ code: 0, data: { roles: [{ roleId: "stale" }], nextCursor: "late" } });
    };
    await assert.rejects(findFirstAvailableRole("", controller.signal), { name: "AbortError" });
    assert.equal(reads, 1);
  });
});
