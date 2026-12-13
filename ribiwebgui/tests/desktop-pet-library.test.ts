import assert from "node:assert/strict";
import test from "node:test";
import {
  DesktopPetLibraryError, createDesktopPetLibraryClient, isLibraryGesture, libraryDefaultClick, libraryWorkDefaults,
  type DesktopPetLibraryConfig
} from "../src/desktopPetLibrary";
import {
  petAnimationGroup, petDuration, petRandomRule, petRandomRulePatch, petSlot, petSlotAccepts, petSlotAdd, petSlotKey,
  petSlotMove, petSlotRemove, petSlotReset, petUsage
} from "../../src/plugins/io.rabiroute.manager.persona/web/components/pet/petMotion";

const sequence = (loop: boolean, next?: string) => ({ type: "png-sequence" as const, source: "frames", fps: 12, loop, ...(next ? { next } : {}) });

function config(): DesktopPetLibraryConfig {
  return {
    schemaVersion: 1,
    personaId: "YeYu",
    name: "夜雨",
    canvas: { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 },
    defaults: { fps: 12, scale: 0.5, loop: true },
    sourceFacing: "left",
    animations: {
      idle: sequence(true),
      sleep: sequence(true),
      thinking: sequence(true),
      "companion-watch": sequence(true),
      attention: sequence(false, "idle"),
      "idle-wave": sequence(false, "idle"),
      "idle-pout": sequence(false, "idle"),
      "idle-cover-mouth": sequence(false, "idle"),
      "idle-reading": sequence(false, "idle"),
      lift: sequence(false, "drag"),
      "watch-wave": sequence(false, "companion-watch")
    },
    rules: {
      daily: {
        random: { enabled: true, unit: "seconds", min: 75, max: 180, animations: ["idle-reading"] },
        click: { animations: [] },
        sleep: { enabled: true, animation: "sleep", afterSeconds: 900 }
      },
      work: { enabled: true, phases: { thinking: [], working: [], reviewing: [], waiting: [], completed: [], failed: [] } },
      modes: { watch: { idle: "companion-watch" } }
    }
  };
}

test("an empty click pool shows the runtime defaults and marks them as defaults", () => {
  const slot = petSlot(config(), petSlotKey.dailyClick);
  assert.deepEqual(slot.ids, ["attention", "idle-wave", "idle-pout", "idle-cover-mouth"]);
  assert.equal(slot.configured, false);
  assert.deepEqual(libraryDefaultClick(config()), slot.ids);
});

test("random and click pools accept only one-shot animations that return to idle", () => {
  const current = config();
  assert.equal(isLibraryGesture(current, "idle-reading"), true);
  assert.equal(isLibraryGesture(current, "thinking"), false);
  assert.equal(isLibraryGesture(current, "lift"), false);
  assert.deepEqual(petSlotAccepts(current, petSlotKey.dailyRandom, "idle-wave"), { ok: true });
  assert.deepEqual(petSlotAccepts(current, petSlotKey.dailyRandom, "idle-reading"), { ok: false, reason: "这个槽位里已经有了。" });
  assert.equal(petSlotAccepts(current, petSlotKey.dailyClick, "thinking").ok, false);
  assert.equal(petSlotAccepts(current, petSlotKey.dailyClick, "lift").ok, false);
  assert.equal(petSlotAccepts(current, petSlotKey.dailyClick, "missing").ok, false);
});

test("dropping materialises the defaults at the requested position without mutating the original", () => {
  const current = config();
  const next = petSlotAdd(current, petSlotKey.dailyClick, "idle-reading", 1);
  assert.deepEqual(current.rules.daily.click.animations, []);
  assert.deepEqual(next.rules.daily.click.animations, ["attention", "idle-reading", "idle-wave", "idle-pout", "idle-cover-mouth"]);
  assert.equal(petSlot(next, petSlotKey.dailyClick).configured, true);
});

test("removing, reordering and resetting a pool", () => {
  const current = petSlotAdd(config(), petSlotKey.dailyClick, "idle-reading");
  const ids = petSlot(current, petSlotKey.dailyClick).ids;
  assert.deepEqual(ids, ["attention", "idle-wave", "idle-pout", "idle-cover-mouth", "idle-reading"]);
  assert.deepEqual(petSlot(petSlotRemove(current, petSlotKey.dailyClick, "idle-pout"), petSlotKey.dailyClick).ids,
    ["attention", "idle-wave", "idle-cover-mouth", "idle-reading"]);
  // The insertion index is measured over the list that still contains the dragged item.
  assert.deepEqual(petSlot(petSlotMove(current, petSlotKey.dailyClick, 0, 3), petSlotKey.dailyClick).ids,
    ["idle-wave", "idle-pout", "attention", "idle-cover-mouth", "idle-reading"]);
  assert.deepEqual(petSlot(petSlotMove(current, petSlotKey.dailyClick, 4, 1), petSlotKey.dailyClick).ids,
    ["attention", "idle-reading", "idle-wave", "idle-pout", "idle-cover-mouth"]);
  assert.deepEqual(petSlotReset(current, petSlotKey.dailyClick).rules.daily.click.animations, []);
});

test("a single slot is replaced by dropping and needs a looping animation", () => {
  const current = config();
  assert.deepEqual(petSlot(current, petSlotKey.dailySleep).ids, ["sleep"]);
  assert.deepEqual(petSlot(current, petSlotKey.dailyIdle).ids, ["idle"]);
  assert.equal(petSlotAccepts(current, petSlotKey.dailySleep, "thinking").ok, true);
  assert.equal(petSlotAccepts(current, petSlotKey.dailySleep, "attention").ok, false);
  assert.equal(petSlotAccepts(current, petSlotKey.modeIdle("watch"), "sleep").ok, true);
  assert.equal(petSlotAccepts(current, petSlotKey.modeIdle("watch"), "idle-reading").ok, false);
  assert.deepEqual(petSlot(petSlotAdd(current, petSlotKey.dailySleep, "thinking"), petSlotKey.dailySleep).ids, ["thinking"]);
  assert.deepEqual(petSlot(petSlotAdd(current, petSlotKey.modeIdle("watch"), "sleep"), petSlotKey.modeIdle("watch")).ids, ["sleep"]);
});

test("work phases accept any animation and fall back to runtime defaults", () => {
  const current = config();
  assert.deepEqual(petSlot(current, petSlotKey.work("thinking")).ids, ["thinking"]);
  assert.deepEqual(petSlot(current, petSlotKey.work("completed")).ids, []);
  assert.deepEqual(libraryWorkDefaults(current).working, ["thinking", "idle-reading"]);
  assert.equal(petSlotAccepts(current, petSlotKey.work("thinking"), "lift").ok, true);
  assert.deepEqual(petSlotAdd(current, petSlotKey.work("thinking"), "lift").rules.work.phases.thinking, ["thinking", "lift"]);
});

test("a mode pool only accepts one-shot animations that return to that mode's idle", () => {
  const current = config();
  assert.equal(petSlotAccepts(current, petSlotKey.modeRandom("watch"), "watch-wave").ok, true);
  assert.equal(petSlotAccepts(current, petSlotKey.modeRandom("watch"), "idle-reading").ok, false);
  const next = petSlotAdd(current, petSlotKey.modeRandom("watch"), "watch-wave");
  assert.deepEqual(next.rules.modes.watch?.random, { enabled: true, unit: "seconds", min: 75, max: 180, animations: ["watch-wave"] });
  assert.equal(petSlotAccepts(next, petSlotKey.modeRandom("watch"), "watch-wave").ok, false);
});

test("random rules are patched for the daily pool and for mode pools", () => {
  const current = config();
  const loops = petRandomRulePatch(current, petSlotKey.dailyRandom, { unit: "loops", min: 1, max: 3 });
  assert.deepEqual(petRandomRule(loops, petSlotKey.dailyRandom), { enabled: true, unit: "loops", min: 1, max: 3, animations: ["idle-reading"] });
  assert.deepEqual(petRandomRule(current, petSlotKey.dailyRandom)?.unit, "seconds");
  assert.equal(petRandomRule(current, petSlotKey.modeRandom("watch")), undefined);
  assert.equal(petRandomRulePatch(current, petSlotKey.dailyRandom, { enabled: false }).rules.daily.random.enabled, false);
});

test("usage labels list every place an animation plays", () => {
  const usage = petUsage(config());
  assert.deepEqual(usage.get("idle"), ["平时"]);
  assert.deepEqual(usage.get("sleep"), ["休息"]);
  assert.deepEqual(usage.get("idle-reading"), ["随机", "动手", "整理"]);
  assert.deepEqual(usage.get("attention"), ["单击", "等待"]);
  assert.deepEqual(usage.get("companion-watch"), ["观看·待机"]);
});

test("animations are grouped for the library filters", () => {
  assert.equal(petAnimationGroup("idle"), "待机与休眠");
  assert.equal(petAnimationGroup("idle-reading"), "空闲随机");
  assert.equal(petAnimationGroup("attention"), "鼠标交互");
  assert.equal(petAnimationGroup("thinking"), "任务与连接反馈");
  assert.equal(petAnimationGroup("companion-watch"), "陪伴模式");
  assert.equal(petAnimationGroup("lift"), "鼠标交互");
  assert.equal(petDuration({ type: "png-sequence", assets: ["a", "b", "c"], fps: 12, loop: true, name: "x" }), 0.25);
});

test("the client calls the library routes and surfaces conflicts", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let status = 200;
  let payload: unknown = { code: 0, data: { personaId: "YeYu", exists: false, revision: null, config: null, states: {}, diagnostics: [], packs: [] } };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return { ok: status < 400, status, json: async () => payload } as Response;
  }) as unknown as typeof fetch;
  const client = createDesktopPetLibraryClient(fetchImpl);

  await client.read("YeYu");
  assert.equal(calls[0].url, "/api/desktop-pet/roles/YeYu/library");
  assert.equal(calls[0].init?.cache, "no-store");

  const current = config();
  await client.write("YeYu", "rev-1", current);
  assert.equal(calls[1].init?.method, "PUT");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { revision: "rev-1", config: current });

  await client.importFile("YeYu", new File(["gif"], "wave.gif", { type: "image/gif" }), { state: "idle-wave", name: "挥手" });
  assert.equal(calls[2].url, "/api/desktop-pet/roles/YeYu/library/import?fileName=wave.gif&state=idle-wave&name=%E6%8C%A5%E6%89%8B");
  assert.equal(calls[2].init?.method, "POST");

  await client.migrate("YeYu", "pack-1");
  assert.equal(calls[3].url, "/api/desktop-pet/roles/YeYu/library/migrate");
  assert.deepEqual(JSON.parse(String(calls[3].init?.body)), { packId: "pack-1" });

  status = 409;
  payload = { code: -1, message: "配置已被其他窗口修改，请重新载入。" };
  await assert.rejects(() => client.write("YeYu", "stale", current), (error: unknown) => {
    assert.ok(error instanceof DesktopPetLibraryError);
    assert.equal(error.status, 409);
    assert.equal(error.message, "配置已被其他窗口修改，请重新载入。");
    return true;
  });
});
