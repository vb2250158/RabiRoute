import assert from "node:assert/strict";
import test from "node:test";
import { desktopPetActions, desktopPetActiveCompanionMode, desktopPetCompanionPlayback, desktopPetWorkRows } from "../src/desktopPetActions";
import type { DesktopPetAnimation } from "../src/desktopPetClient";
import { normalizeDesktopPetBinding } from "../../src/shared/desktopSettingsContract";

test("custom actions use manifest triggers and single PNG images are counted separately", () => {
  const image: DesktopPetAnimation = { type: "png-sequence", assets: ["/frame.png"], fps: 12, loop: true };
  const result = desktopPetActions({ id: "sample", name: "Sample", personaId: "sample", states: {
    idle: image, nap: image, stretch: { ...image, assets: ["/1.png", "/2.png"], loop: false, next: "idle" },
    thinking: { type: "gif", assets: ["/thinking.gif"], fps: 12, loop: true },
    success: image, attention: image
  }, idleBehavior: { sleepState: "nap", randomStates: ["stretch"] } });
  assert.equal(result.length, 6);
  assert.equal(result.filter(item => item.staticImage).length, 4);
  assert.equal(result.find(item => item.id === "nap")?.group, "待机与休眠");
  assert.equal(result.find(item => item.id === "stretch")?.group, "空闲随机动作");
  assert.deepEqual(result.find(item => item.id === "thinking")?.uses, ["任务联动 · 正在思考、正在动手", "工作模式 · 待机时循环"]);
  assert.equal(result.find(item => item.id === "success")?.group, "任务与连接反馈");
  assert.equal(result.find(item => item.id === "attention")?.group, "鼠标交互");
});

test("desktop pet actions use Chinese names without changing the IDs used by playback rules", () => {
  const image: DesktopPetAnimation = { type: "png-sequence", assets: ["/frame.png"], fps: 12, loop: true };
  const names = {
    "companion-watch": "陪你看视频",
    "companion-play": "陪你玩游戏",
    "companion-work": "陪你工作",
    lift: "提起",
    throw: "抛出",
    airborne: "空中待机",
    reviewing: "整理结果",
    waiting: "等待输入",
    "custom-action": "custom-action"
  };
  const pack = { id: "sample", name: "Sample", personaId: "sample",
    states: Object.fromEntries(Object.keys(names).map(id => [id, image])) };

  assert.deepEqual(Object.fromEntries(desktopPetActions(pack).map(({ id, name }) => [id, name])), names);
  assert.deepEqual(desktopPetWorkRows(pack).find(row => row.id === "reviewing")?.names, ["整理结果"]);
});

test("older packs expose the same fallback and inherited clicks as the Desktop player", () => {
  const loop: DesktopPetAnimation = { type: "png-sequence", assets: ["/1.png", "/2.png"], fps: 12, loop: true };
  const gesture = { ...loop, loop: false, next: "idle" };
  const pack = { id: "older", name: "Earlier pack", personaId: "another-role", states: {
    idle: loop, thinking: loop, desk: loop, wave: gesture, legacyWatch: loop
  }, companionStates: { work: "missing", watch: "legacyWatch" }, modeAnimationSets: { quiet: {
    idleState: "desk", randomMinSeconds: 120, randomMaxSeconds: 240, randomStates: [], clickStates: []
  } } };
  const binding = normalizeDesktopPetBinding({ clickAnimations: ["wave"] });
  const modes = desktopPetCompanionPlayback(pack, binding);
  assert.equal(modes.get("work")?.idleState, "thinking");
  assert.equal(modes.get("watch")?.idleState, "legacyWatch");
  assert.deepEqual(modes.get("watch")?.randomStates, []);
  assert.deepEqual(modes.get("watch")?.clickStates, ["wave"]);
  assert.deepEqual(modes.get("quiet")?.clickStates, []);
  assert.equal(desktopPetActiveCompanionMode(modes, "watch", "work"), "work");
  assert.equal(desktopPetActiveCompanionMode(modes, "quiet", "work"), "quiet");
  assert.equal(desktopPetActions(pack, binding).find(action => action.id === "legacyWatch")?.ruleScene, "mode:watch");
  assert.equal(desktopPetActions(pack, binding).find(action => action.id === "idle")?.ruleScene, "daily");
});

test("mode gestures are described from the manifest pools and run has a motion use", () => {
  const loop: DesktopPetAnimation = { type: "png-sequence", assets: ["/frame.png"], fps: 12, loop: true };
  const result = desktopPetActions({ id: "sample", name: "Sample", personaId: "sample", states: {
    idle: loop, desk: loop, nod: { ...loop, loop: false, next: "desk" }, run: loop
  }, modeAnimationSets: { focus: { idleState: "desk", randomMinSeconds: 45, randomMaxSeconds: 120,
    randomStates: ["nod"], clickStates: ["nod"] } } });
  assert.equal(result.find(action => action.id === "desk")?.group, "focus");
  assert.deepEqual(result.find(action => action.id === "nod")?.uses, ["focus · 等待 45–120 秒随机播放", "focus · 单击桌宠"]);
  assert.deepEqual(result.find(action => action.id === "run")?.uses, ["较远距离移动时奔跑"]);
  assert.equal(result.find(action => action.id === "run")?.ruleScene, "movement");
});

test("a timing override follows the exact mode while other modes keep pack timing", () => {
  const pack = { id: "sample", name: "Sample", personaId: "sample", states: {},
    modeAnimationSets: {
      work: { idleState: "desk", randomMinSeconds: 45, randomMaxSeconds: 120, randomStates: ["nod"], clickStates: [] },
      focus: { idleState: "desk", randomMinSeconds: 25, randomMaxSeconds: 35, randomStates: ["wave"], clickStates: [] }
    } };
  const modes = desktopPetCompanionPlayback(pack,
    normalizeDesktopPetBinding({ randomIdleIntervals: { "mode:work": { min: 10, max: 30 } } }));
  assert.equal(modes.get("work")?.randomMinSeconds, 10);
  assert.equal(modes.get("work")?.randomMaxSeconds, 30);
  assert.equal(modes.get("focus")?.randomMinSeconds, 25);
  assert.deepEqual(modes.get("work")?.randomStates, ["nod"]);
});

test("the displayed triggers follow the current binding and leave unattached assets visible", () => {
  const loop: DesktopPetAnimation = { type: "png-sequence", assets: ["/1.png", "/2.png"], fps: 12, loop: true };
  const gesture = { ...loop, loop: false, next: "idle" };
  const pack = { id: "sample", name: "Sample", personaId: "sample", states: {
    idle: loop, thinking: loop, error: gesture, wave: gesture, "work-idle": loop,
    "work-type": { ...gesture, next: "work-idle" }, "work-nod": { ...gesture, next: "work-idle" }
  }, idleBehavior: { randomStates: ["wave"] }, modeAnimationSets: { work: {
    idleState: "work-idle", randomMinSeconds: 45, randomMaxSeconds: 120,
    randomStates: ["work-type"], clickStates: ["work-nod"]
  } } };
  const binding = normalizeDesktopPetBinding({
    workAnimations: { thinking: ["wave"], working: ["missing"] }, clickAnimations: ["wave"],
    clickThrough: true, randomIdleEnabled: false
  });
  const result = Object.fromEntries(desktopPetActions(pack, binding).map(action => [action.id, action.uses]));
  assert.deepEqual(result.error, ["暂无默认触发"]);
  assert.deepEqual(result["work-idle"], ["工作模式 · 待机时循环"]);
  assert.deepEqual(result["work-type"], ["工作模式 · 等待 45–120 秒随机播放（随机播放已关闭）"]);
  assert.deepEqual(result["work-nod"], ["工作模式 · 单击桌宠（鼠标点透已开启）"]);
  assert.deepEqual(result.wave, [
    "日常待机 · 待机每轮播完时抽选（随机播放已关闭）",
    "日常单击桌宠（鼠标点透已开启）",
    "任务联动 · 正在思考"
  ]);
  assert.deepEqual(desktopPetWorkRows(pack, binding).slice(0, 2).map(row => row.ids), [["wave"], ["thinking"]]);
});
