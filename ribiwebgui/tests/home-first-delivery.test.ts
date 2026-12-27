import assert from "node:assert/strict";
import test from "node:test";
import { readSessionDirectory } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient";
import { canStartSetup, firstDeliverySteps } from "../src/workspace/firstDelivery";
import { englishCatalog } from "../src/i18n/catalog";
import { japaneseCatalog } from "../src/i18n/japaneseCatalog";

test("first delivery requires a live service and a complete empty role catalog", () => {
  const meta = {
    version: "1", managerPort: 1, githubUrl: "",
    health: { state: "healthy", live: true, businessReady: true },
    routeLifecycle: { catalog: { state: "ready", routeConfigHash: "a".repeat(64) } }
  };
  const empty = { items: [], partial: false, error: "", loaded: true, loading: false, cached: false };
  assert.ok(canStartSetup(meta, empty));
  assert.ok(canStartSetup({ ...meta, health: { ...meta.health, state: "degraded" } }, empty));
  for (const health of [undefined, { ...meta.health, state: "unknown" }, { ...meta.health, live: false },
    { ...meta.health, businessReady: false }]) {
    assert.equal(canStartSetup({ ...meta, health }, empty), false);
  }
  for (const catalog of [undefined, { state: "ready" }, { state: "loading", routeConfigHash: "a".repeat(64) }]) {
    assert.equal(canStartSetup({ ...meta, routeLifecycle: { catalog } }, empty), false);
  }
  for (const changed of [{ loaded: false }, { loading: true }, { cached: true }, { partial: true }, { error: "offline" },
    { items: [{ roleId: "local", title: "编辑", archivedAt: null }] }]) {
    assert.equal(canStartSetup(meta, { ...empty, ...changed }), false);
  }
});

test("first delivery never infers an empty directory from missing previews or failed sources", async () => {
  const source = { agentId: "local:codex", provider: "codex", sourceId: "desktop", host: true,
    threadCount: 0, items: [], state: "ready", complete: true, hasMore: false };
  async function confirmed(sources: unknown[], ready = true, peerReady = true) {
    const directory = await readSessionDirectory(async () =>
      Response.json({ code: 0, data: { ready, peerReady, sources } }), new AbortController().signal);
    return directory.confirmedEmpty;
  }
  assert.ok(await confirmed([]));
  assert.ok(await confirmed([source]));
  assert.equal(await confirmed([], false), false);
  assert.equal(await confirmed([], true, false), false);
  for (const change of [{ state: "offline" }, { state: "stale" }, { state: "unavailable" },
    { threadCount: undefined }, { complete: false }, { hasMore: true }, { items: [{ id: "letter" }] },
    { threadCount: 1, items: undefined, agentId: "" }]) {
    assert.equal(await confirmed([{ ...source, ...change }]), false);
  }
});

test("the three first-delivery steps have English and Japanese translations", () => {
  assert.equal(firstDeliverySteps.length, 3);
  const keys = ["发出第一条消息", "以 Codex Desktop 为例", ...firstDeliverySteps.flatMap(step => [step.title, step.detail])];
  for (const key of keys) {
    for (const catalog of [englishCatalog, japaneseCatalog]) {
      assert.ok(catalog[key]?.trim(), key);
      assert.notEqual(catalog[key], key);
    }
  }
});
