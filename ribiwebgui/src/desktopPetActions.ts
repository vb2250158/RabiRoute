import type { DesktopPetPackSummary } from "./desktopPetClient";
import { DESKTOP_PET_WORK_PHASES, type DesktopPetBinding } from "@shared/desktopSettingsContract";

const actionLabels: Record<string, string> = {
  idle: "待机",
  sleep: "睡觉",
  "fall-asleep": "入睡",
  "wake-up": "醒来",
  attention: "回应",
  drag: "拖动",
  lift: "提起",
  throw: "抛出",
  airborne: "空中待机",
  move: "走路",
  run: "奔跑",
  "teleport-out": "传送离开",
  "teleport-in": "传送抵达",
  thinking: "思考",
  talking: "说话",
  working: "工作中",
  reviewing: "整理结果",
  waiting: "等待输入",
  success: "完成",
  error: "任务出错",
  concerned: "担心",

  "idle-reading": "读书",
  "idle-wave": "挥手",
  "idle-pout": "噘嘴",
  "idle-cover-mouth": "捂嘴",
  "idle-look-around": "环顾四周",
  "idle-stretch": "伸懒腰",
  "idle-ear-listen": "竖耳听",
  "idle-tail-peek": "尾巴探头",
  "idle-yawn": "打哈欠",
  "idle-doze-jolt": "打盹惊醒",
  "idle-coat-tidy": "整理衣领",
  "idle-bell-check": "看看铃铛",
  "idle-paw-wash": "舔爪洗脸",
  "idle-tiptoe-peek": "踮脚偷看",
  "idle-hum": "哼歌",
  "idle-courtesy": "行礼",
  "idle-shy-grin": "害羞一笑",
  "idle-sleeve-dust": "掸袖口",
  "idle-magic-spark": "魔法火花",
  "idle-cookie": "吃饼干",
  "idle-paw-hop": "爪爪跳",
  "idle-paw-heart": "比心",
  "idle-cat-dance": "猫步舞",
  "idle-peek-cuffs": "偷看袖口",
  "idle-joy-stomp": "开心跺脚",
  "idle-tail-twirl": "转尾巴",
  "idle-big-cheer": "大声欢呼",
  "idle-sneeze": "打喷嚏",
  "idle-heart-glow": "爱心发光",
  "idle-butterfly-pounce": "扑蝴蝶",
  "idle-surprise-shimmy": "惊喜扭扭",
  "idle-curtsy-flourish": "屈膝礼",

  "companion-watch": "陪你看视频",
  "companion-play": "陪你玩游戏",
  "companion-work": "陪你工作",

  "work-idle": "工作 · 待机",
  "work-type": "工作 · 打字",
  "work-read": "工作 · 阅读",
  "work-stretch": "工作 · 伸懒腰",
  "work-nod": "工作 · 点头",
  "watch-idle": "观看 · 待机",
  "watch-look-around": "观看 · 环顾四周",
  "watch-attention": "观看 · 回应",
  "play-idle": "游戏 · 待机",
  "play-wave": "游戏 · 挥手",
  "play-success": "游戏 · 庆祝",
  "quiet-idle": "安静 · 待机",
  "quiet-stretch": "安静 · 伸懒腰",
  "quiet-attention": "安静 · 回应",
  "other-idle": "其他模式 · 待机",
  "other-look-around": "其他模式 · 环顾四周",
  "other-wave": "其他模式 · 挥手",
  "uncertain-idle": "模式待定 · 待机",
  "uncertain-look-around": "模式待定 · 环顾四周",
  "uncertain-attention": "模式待定 · 回应"
};

const modeNames: Record<string, string> = {
  work: "工作模式", watch: "观看模式", play: "游戏模式",
  quiet: "安静陪伴", other: "其他模式", uncertain: "模式待定"
};

// Defaults used by the Desktop planner when there is no available custom action.
const workDefaults = {
  thinking: ["thinking"], working: ["working", "thinking", "idle-reading"],
  reviewing: ["reviewing", "idle-reading"], waiting: ["waiting", "attention"],
  completed: ["success"], failed: ["concerned"]
} satisfies Record<typeof DESKTOP_PET_WORK_PHASES[number]["id"], string[]>;

const defaultClick = ["attention", "idle-wave", "idle-pout", "idle-cover-mouth"];
const movementActions = new Set(["move", "run", "teleport-out", "teleport-in"]);
const actionName = (id: string) => Object.hasOwn(actionLabels, id) ? actionLabels[id] : id;
export const desktopPetModeName = (id: string) => Object.hasOwn(modeNames, id) ? modeNames[id] : id;
export const desktopPetActionLabel = actionName;

export function desktopPetWorkRows(pack: DesktopPetPackSummary, binding?: DesktopPetBinding) {
  return DESKTOP_PET_WORK_PHASES.map(phase => {
    const configured = (binding?.workAnimations?.[phase.id] ?? []).filter(id => Object.hasOwn(pack.states, id));
    const ids = configured.length ? configured : workDefaults[phase.id].filter(id => Object.hasOwn(pack.states, id));
    return { ...phase, ids, names: ids.map(actionName) };
  });
}

export function desktopPetDailyPlayback(pack: DesktopPetPackSummary, binding?: DesktopPetBinding) {
  const gestures = (ids: string[]) => ids.filter(id => {
    const state = pack.states[id];
    return state?.loop === false && (!state.next || state.next === "idle");
  });
  const customIdle = gestures(binding?.idleAnimations ?? []);
  const customClick = gestures(binding?.clickAnimations ?? []);
  const click = customClick.length ? customClick : gestures(defaultClick);
  const behavior = pack.idleBehavior;
  const base = pack.states.idle;
  const interval = binding?.randomIdleIntervals?.daily;
  return {
    idleState: base ? "idle" : "",
    randomStates: customIdle.length ? customIdle : behavior?.randomStates ?? [],
    clickStates: click.length ? click : pack.states.attention ? ["attention"] : [],
    rotate: !interval?.unit && binding?.idleRotationEnabled !== false && Boolean(base?.loop && (base.type !== "png-sequence" || base.assets.length > 1)),
    randomMinSeconds: (interval?.unit === "loops" ? undefined : interval?.min) ?? (behavior?.randomMinSeconds || (customIdle.length ? 75 : undefined)),
    randomMaxSeconds: (interval?.unit === "loops" ? undefined : interval?.max) ?? (behavior?.randomMaxSeconds || (customIdle.length ? 180 : undefined))
  };
}

type CompanionPlayback = {
  idleState: string;
  randomStates: string[];
  clickStates: string[];
  randomMinSeconds?: number;
  randomMaxSeconds?: number;
  source: "manifest" | "legacy";
};

export function desktopPetCompanionPlayback(pack: DesktopPetPackSummary, binding?: DesktopPetBinding) {
  const modes = new Map<string, CompanionPlayback>();
  for (const [id, group] of Object.entries(pack.modeAnimationSets ?? {})) {
    const interval = binding?.randomIdleIntervals?.[`mode:${id}`];
    modes.set(id, { ...group, source: "manifest",
      randomMinSeconds: (interval?.unit === "loops" ? undefined : interval?.min) ?? group.randomMinSeconds, randomMaxSeconds: (interval?.unit === "loops" ? undefined : interval?.max) ?? group.randomMaxSeconds });
  }
  const daily = desktopPetDailyPlayback(pack, binding);
  for (const [id, state] of Object.entries(pack.companionStates ?? {})) {
    if (!modes.has(id) && pack.states[state]?.loop) {
      modes.set(id, { idleState: state, randomStates: [], clickStates: daily.clickStates, source: "legacy" });
    }
  }
  // Desktop falls back to a looping thinking/idle action for the work activity.
  const workIdle = ["thinking", "idle"].find(id => pack.states[id]?.loop);
  if (!modes.has("work") && workIdle) {
    modes.set("work", { idleState: workIdle, randomStates: [], clickStates: daily.clickStates, source: "legacy" });
  }
  return modes;
}

export function desktopPetActiveCompanionMode(modes: ReadonlyMap<string, CompanionPlayback>, presetId: string, activityKind: string) {
  // A configured preset takes precedence, then an activity group, then a legacy activity.
  return modes.get(presetId)?.source === "manifest" ? presetId : modes.has(activityKind) ? activityKind : "";
}

export function desktopPetActions(pack: DesktopPetPackSummary, binding?: DesktopPetBinding) {
  const work = desktopPetWorkRows(pack, binding);
  const daily = desktopPetDailyPlayback(pack, binding);
  const sets = desktopPetCompanionPlayback(pack, binding);
  const randomOff = binding?.randomIdleEnabled === false ? "（随机播放已关闭）" : "";
  const clickOff = binding?.clickThrough ? "（鼠标点透已开启）" : "";
  const workOff = binding?.workAnimationsEnabled === false ? "（工作动画已关闭）" : "";
  const interval = (min?: number, max?: number) => min && max ? `等待 ${min}–${max} 秒随机播放` : "待机时随机播放";
  return Object.entries(pack.states).map(([id, animation]) => {
    const uses: string[] = [];
    if (id === "idle") uses.push("日常待机时循环");
    if (id === pack.idleBehavior?.sleepState) {
      uses.push(binding?.autoSleepEnabled !== false && pack.idleBehavior.sleepAfterSeconds
        ? `空闲 ${pack.idleBehavior.sleepAfterSeconds} 秒后休息，也可右键选择「现在休息」`
        : "右键选择「现在休息」");
    }
    if (daily.randomStates.includes(id)) {
      const timing = daily.rotate ? "待机每轮播完时抽选" : interval(daily.randomMinSeconds, daily.randomMaxSeconds);
      uses.push(`日常待机 · ${timing}${randomOff}`);
    }
    if (daily.clickStates.includes(id)) uses.push(`日常单击桌宠${clickOff}`);
    if (id === "drag") uses.push("拖动桌宠");
    if (id === "move") uses.push("闲逛时走路");
    if (id === "run") uses.push("较远距离移动时奔跑");
    if (id === "teleport-out" || id === "teleport-in") uses.push("跨屏传送");
    if (id === "talking") uses.push("桌宠语音播放时");
    if (id === "success") uses.push(`绑定任务完成时${workOff}`);
    if (id === "concerned") uses.push("连接中断时");
    const phases = work.filter(phase => phase.ids.includes(id)).map(phase => phase.label);
    if (phases.length) uses.push(`任务联动 · ${phases.join("、")}${workOff}`);
    const modes: string[] = [];
    const modeUses: string[] = [];
    for (const [mode, group] of sets) {
      const label = desktopPetModeName(mode);
      const isIdle = group.idleState === id;
      const isRandom = group.randomStates.includes(id);
      const isClick = group.source === "manifest" && group.clickStates.includes(id);
      if (isIdle || isRandom || isClick) modes.push(mode);
      if (isIdle) modeUses.push(`${label} · 待机时循环`);
      if (isRandom) modeUses.push(`${label} · ${interval(group.randomMinSeconds, group.randomMaxSeconds)}${randomOff}`);
      if (isClick) modeUses.push(`${label} · 单击桌宠${clickOff}`);
    }
    uses.push(...modeUses);
    return {
      id, animation, name: actionName(id),
      group: id === "idle" || id === pack.idleBehavior?.sleepState ? "待机与休眠"
        : ["success", "concerned"].includes(id) ? "任务与连接反馈"
        : ["attention", "drag"].includes(id) ? "鼠标交互"
        : movementActions.has(id) ? "移动与传送"
        : modes.length === 1 ? desktopPetModeName(modes[0])
        : modes.length > 1 ? "陪伴模式动作"
        : daily.randomStates.includes(id) ? "空闲随机动作"
        : phases.length ? "任务联动" : "其他动作",
      uses: uses.length ? uses : ["暂无默认触发"],
      ruleScene: id === daily.idleState || id === pack.idleBehavior?.sleepState || daily.randomStates.includes(id) || daily.clickStates.includes(id) ? "daily"
        : modes.length ? `mode:${modes[0]}`
        : movementActions.has(id) ? "movement"
        : phases.length ? "agent" : "",
      staticImage: animation.type === "png-sequence" && animation.assets.length === 1
    };
  });
}
