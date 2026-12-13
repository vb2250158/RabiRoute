import {
  DESKTOP_PET_WORK_PHASE_IDS,
  isLibraryGesture,
  libraryDefaultClick,
  libraryWorkDefaults,
  type DesktopPetLibraryConfig,
  type DesktopPetLibraryRandomRule,
  type DesktopPetLibraryState,
  type DesktopPetWorkPhaseId
} from "../../../../../../ribiwebgui/src/desktopPetLibrary";
import { desktopPetActionLabel } from "../../../../../../ribiwebgui/src/desktopPetActions";

/** Slot keys address one editable place in the config. The editor never mutates the config directly. */
export const petSlotKey = {
  dailyIdle: "daily.idle",
  dailySleep: "daily.sleep",
  dailyRandom: "daily.random",
  dailyClick: "daily.click",
  work: (phase: DesktopPetWorkPhaseId) => `work.${phase}`,
  modeIdle: (mode: string) => `mode.${mode}.idle`,
  modeRandom: (mode: string) => `mode.${mode}.random`,
  modeClick: (mode: string) => `mode.${mode}.click`
} as const;

export type PetSlot = {
  key: string;
  kind: "pool" | "single";
  /** Effective animations, including runtime defaults. */
  ids: string[];
  /** True when the config holds an explicit list; an empty pool means "runtime defaults". */
  configured: boolean;
  defaults: string[];
};

export type PetSlotVerdict = { ok: true } | { ok: false; reason: string };

const emptySlot = (key: string): PetSlot => ({ key, kind: "pool", ids: [], configured: false, defaults: [] });

export function petSlot(config: DesktopPetLibraryConfig, key: string): PetSlot {
  if (key === petSlotKey.dailyIdle) return { key, kind: "single", ids: ["idle"], configured: true, defaults: [] };
  if (key === petSlotKey.dailySleep) {
    const animation = config.rules.daily.sleep.animation;
    return { key, kind: "single", ids: animation ? [animation] : [], configured: true, defaults: [] };
  }
  if (key === petSlotKey.dailyRandom) {
    const ids = config.rules.daily.random.animations;
    return { key, kind: "pool", ids, configured: ids.length > 0, defaults: [] };
  }
  if (key === petSlotKey.dailyClick) {
    const ids = config.rules.daily.click.animations;
    const defaults = libraryDefaultClick(config);
    return { key, kind: "pool", ids: ids.length ? ids : defaults, configured: ids.length > 0, defaults };
  }
  const [scope, first, second] = key.split(".");
  if (scope === "work" && DESKTOP_PET_WORK_PHASE_IDS.includes(first as DesktopPetWorkPhaseId)) {
    const ids = config.rules.work.phases[first as DesktopPetWorkPhaseId] ?? [];
    const defaults = libraryWorkDefaults(config)[first as DesktopPetWorkPhaseId];
    return { key, kind: "pool", ids: ids.length ? ids : defaults, configured: ids.length > 0, defaults };
  }
  if (scope === "mode") {
    const mode = config.rules.modes[first as keyof DesktopPetLibraryConfig["rules"]["modes"]];
    if (!mode) return emptySlot(key);
    if (second === "idle") return { key, kind: "single", ids: [mode.idle], configured: true, defaults: [] };
    if (second === "random") return { key, kind: "pool", ids: mode.random?.animations ?? [], configured: true, defaults: [] };
    if (second === "click") return { key, kind: "pool", ids: mode.click ?? [], configured: true, defaults: [] };
  }
  return emptySlot(key);
}

export function petAnimationName(config: DesktopPetLibraryConfig, id: string): string {
  return config.animations[id]?.name?.trim() || desktopPetActionLabel(id);
}

export function petSlotAccepts(config: DesktopPetLibraryConfig, key: string, id: string): PetSlotVerdict {
  const animation = config.animations[id];
  if (!animation) return { ok: false, reason: "素材库里没有这个动作。" };
  const slot = petSlot(config, key);
  if (slot.kind === "single") {
    return animation.loop ? { ok: true } : { ok: false, reason: "这里需要循环播放的动作。" };
  }
  if (slot.ids.includes(id)) return { ok: false, reason: "这个槽位里已经有了。" };
  if (key === petSlotKey.dailyRandom || key === petSlotKey.dailyClick) {
    return isLibraryGesture(config, id) ? { ok: true } : { ok: false, reason: "这里只能放播放完回到待机的单次动作。" };
  }
  if (key.startsWith("work.")) return { ok: true };
  const mode = config.rules.modes[key.split(".")[1] as keyof DesktopPetLibraryConfig["rules"]["modes"]];
  if (!mode) return { ok: false, reason: "这个槽位不存在。" };
  if (animation.loop || animation.next !== mode.idle) {
    return { ok: false, reason: `这里只能放播放完回到「${petAnimationName(config, mode.idle)}」的单次动作。` };
  }
  return { ok: true };
}

function withRules(config: DesktopPetLibraryConfig, rules: DesktopPetLibraryConfig["rules"]): DesktopPetLibraryConfig {
  return { ...config, rules };
}

export function petSlotSet(config: DesktopPetLibraryConfig, key: string, ids: string[]): DesktopPetLibraryConfig {
  if (key === petSlotKey.dailyRandom) {
    return withRules(config, { ...config.rules, daily: { ...config.rules.daily, random: { ...config.rules.daily.random, animations: ids } } });
  }
  if (key === petSlotKey.dailyClick) {
    return withRules(config, { ...config.rules, daily: { ...config.rules.daily, click: { animations: ids } } });
  }
  if (key === petSlotKey.dailySleep) {
    return withRules(config, { ...config.rules, daily: { ...config.rules.daily, sleep: { ...config.rules.daily.sleep, animation: ids[0] ?? "" } } });
  }
  const [scope, first, second] = key.split(".");
  if (scope === "work") {
    return withRules(config, { ...config.rules, work: { ...config.rules.work, phases: { ...config.rules.work.phases, [first]: ids } } });
  }
  if (scope === "mode") {
    const mode = config.rules.modes[first as keyof DesktopPetLibraryConfig["rules"]["modes"]];
    if (!mode) return config;
    const next = second === "idle" ? { ...mode, idle: ids[0] ?? mode.idle }
      : second === "random" ? { ...mode, random: { enabled: mode.random?.enabled ?? true, unit: mode.random?.unit ?? "seconds", min: mode.random?.min ?? 75, max: mode.random?.max ?? 180, animations: ids } }
        : { ...mode, click: ids };
    return withRules(config, { ...config.rules, modes: { ...config.rules.modes, [first]: next } });
  }
  return config;
}

export function petSlotAdd(config: DesktopPetLibraryConfig, key: string, id: string, index?: number): DesktopPetLibraryConfig {
  const slot = petSlot(config, key);
  if (slot.kind === "single") return petSlotSet(config, key, [id]);
  const next = [...(slot.configured ? slot.ids : slot.defaults)];
  next.splice(Math.max(0, Math.min(next.length, index ?? next.length)), 0, id);
  return petSlotSet(config, key, next);
}

export function petSlotRemove(config: DesktopPetLibraryConfig, key: string, id: string): DesktopPetLibraryConfig {
  const slot = petSlot(config, key);
  return petSlotSet(config, key, slot.ids.filter(item => item !== id));
}

/** `to` is the insertion index measured over the current list, the dragged item included. */
export function petSlotMove(config: DesktopPetLibraryConfig, key: string, from: number, to: number): DesktopPetLibraryConfig {
  const slot = petSlot(config, key);
  if (from < 0 || from >= slot.ids.length) return config;
  const next = [...slot.ids];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to > from ? to - 1 : to)), 0, moved);
  return petSlotSet(config, key, next);
}

/** An empty pool means "runtime defaults" again. */
export function petSlotReset(config: DesktopPetLibraryConfig, key: string): DesktopPetLibraryConfig {
  return petSlotSet(config, key, []);
}

export function petRandomRule(config: DesktopPetLibraryConfig, key: string): DesktopPetLibraryRandomRule | undefined {
  if (key === petSlotKey.dailyRandom) return config.rules.daily.random;
  const [scope, first, second] = key.split(".");
  if (scope !== "mode" || second !== "random") return undefined;
  return config.rules.modes[first as keyof DesktopPetLibraryConfig["rules"]["modes"]]?.random;
}

export function petRandomRulePatch(
  config: DesktopPetLibraryConfig,
  key: string,
  patch: Partial<DesktopPetLibraryRandomRule>
): DesktopPetLibraryConfig {
  if (key === petSlotKey.dailyRandom) {
    return withRules(config, { ...config.rules, daily: { ...config.rules.daily, random: { ...config.rules.daily.random, ...patch } } });
  }
  const [scope, first, second] = key.split(".");
  if (scope !== "mode" || second !== "random") return config;
  const mode = config.rules.modes[first as keyof DesktopPetLibraryConfig["rules"]["modes"]];
  if (!mode) return config;
  const base = mode.random ?? { enabled: true, unit: "seconds" as const, min: 75, max: 180, animations: [] };
  return withRules(config, { ...config.rules, modes: { ...config.rules.modes, [first]: { ...mode, random: { ...base, ...patch } } } });
}

const workShortLabels: Record<DesktopPetWorkPhaseId, string> = {
  thinking: "思考", working: "动手", reviewing: "整理", waiting: "等待", completed: "完成", failed: "失败"
};
const modeShortLabels: Record<string, string> = {
  work: "工作", watch: "观看", play: "游戏", quiet: "安静", other: "其他", uncertain: "待定"
};

export const petWorkShortLabel = (phase: DesktopPetWorkPhaseId) => workShortLabels[phase];
export const petModeShortLabel = (mode: string) => modeShortLabels[mode] ?? mode;

const interaction = new Set(["attention", "drag", "lift", "throw", "airborne"]);
const movement = new Set(["move", "run", "teleport-out", "teleport-in"]);
const feedback = new Set(["thinking", "talking", "working", "reviewing", "waiting", "success", "concerned", "error"]);
const modePrefixed = /^(companion|work|watch|play|quiet|other|uncertain)-/;

export function petAnimationGroup(id: string): string {
  if (id === "idle" || id === "sleep" || id === "fall-asleep" || id === "wake-up") return "待机与休眠";
  if (interaction.has(id)) return "鼠标交互";
  if (movement.has(id)) return "移动与传送";
  if (feedback.has(id)) return "任务与连接反馈";
  if (modePrefixed.test(id)) return "陪伴模式";
  if (id.startsWith("idle-")) return "空闲随机";
  return "其他动作";
}

/** Where each animation is used right now, for the library badges. */
export function petUsage(config: DesktopPetLibraryConfig): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  const mark = (id: string, label: string) => {
    const labels = usage.get(id) ?? [];
    if (!labels.includes(label)) labels.push(label);
    usage.set(id, labels);
  };
  mark("idle", "平时");
  if (config.rules.daily.sleep.enabled && config.rules.daily.sleep.animation) mark(config.rules.daily.sleep.animation, "休息");
  for (const id of petSlot(config, petSlotKey.dailyRandom).ids) mark(id, "随机");
  for (const id of petSlot(config, petSlotKey.dailyClick).ids) mark(id, "单击");
  for (const phase of DESKTOP_PET_WORK_PHASE_IDS) {
    for (const id of petSlot(config, petSlotKey.work(phase)).ids) mark(id, petWorkShortLabel(phase));
  }
  for (const [modeId, mode] of Object.entries(config.rules.modes)) {
    if (!mode) continue;
    const label = petModeShortLabel(modeId);
    mark(mode.idle, `${label}·待机`);
    for (const id of mode.random?.animations ?? []) mark(id, `${label}·随机`);
    for (const id of mode.click ?? []) mark(id, `${label}·单击`);
  }
  return usage;
}

export function petDuration(state: DesktopPetLibraryState | undefined): number {
  if (!state || state.type !== "png-sequence" || state.fps <= 0) return 0;
  return state.assets.length / state.fps;
}

export function petFormatSeconds(seconds: number): string {
  return `${seconds.toFixed(1)} 秒`;
}
