<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from "vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import {
  DESKTOP_PET_CORNERS, DESKTOP_PET_WORK_PHASES, MAX_DESKTOP_PET_WORK_SCOPES, type DesktopPetBinding
} from "@shared/desktopSettingsContract";
import { agentAdapterTypes } from "@shared/agentAdapterCapabilities";
import type { CompanionSession } from "@shared/companionActivity";
import {
  DESKTOP_PET_WORK_PHASE_IDS, DesktopPetLibraryError, createDesktopPetLibraryClient,
  type DesktopPetLibraryConfig, type DesktopPetLibrarySnapshot, type DesktopPetLibraryState
} from "../../../../../ribiwebgui/src/desktopPetLibrary";
import { desktopPetModeName } from "../../../../../ribiwebgui/src/desktopPetActions";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import { providePetDrag } from "./pet/petDrag";
import {
  petAnimationName, petRandomRule, petRandomRulePatch, petSlot, petSlotAccepts, petSlotAdd, petSlotKey, petSlotMove,
  petSlotRemove, petSlotReset
} from "./pet/petMotion";
import { providePetStudio } from "./pet/petStudioContext";
import PetMotionStage from "./pet/PetMotionStage.vue";
import PetAssetLibrary from "./pet/PetAssetLibrary.vue";
import PetSlotField from "./pet/PetSlotField.vue";
import PetRandomTiming from "./pet/PetRandomTiming.vue";

const props = defineProps<{
  personaId: string;
  binding: DesktopPetBinding;
  snapshot: DesktopPetLibrarySnapshot;
  companionSession?: CompanionSession | null;
}>();

const libraryClient = createDesktopPetLibraryClient(usePersonaService().fetch);
const drag = providePetDrag();
// The frame rate is no longer a choice: animations always play at 24 frames per second.
if (props.binding.fpsCap !== 24) props.binding.fpsCap = 24;

// The snapshot arrives as a reactive proxy, which structuredClone refuses; the config is plain JSON.
const cloneConfig = (value: DesktopPetLibraryConfig): DesktopPetLibraryConfig => JSON.parse(JSON.stringify(value)) as DesktopPetLibraryConfig;
const config = ref<DesktopPetLibraryConfig>(cloneConfig(props.snapshot.config!));
const revision = ref(props.snapshot.revision ?? "");
const states = ref<Record<string, DesktopPetLibraryState>>(props.snapshot.states);
const scene = ref<"daily" | "modes" | "agent" | "movement">("daily");
const modeId = ref("");
const libraryOpen = ref(false);
const libraryRef = ref<InstanceType<typeof PetAssetLibrary> | null>(null);
const pinnedId = ref("");
const hoverId = ref("");
const transientId = ref("");
const caption = ref<string[]>([]);
const playing = ref(true);
const speed = ref(1);
const loopPreview = ref(false);
const saving = ref(false);
const saveError = ref("");
const dirty = ref(false);
const importing = ref(false);
const importError = ref("");
const rouletteId = ref("");
const simulating = ref(false);
const toasts = ref<Array<{ id: number; parts: string[]; tone: "ok" | "warn"; undo: boolean }>>([]);
const tabElements = ref<HTMLElement[]>([]);
const thumb = ref({ left: 0, width: 0 });
const history: string[] = [];
const workScopeModes = [
  { title: "绑定到本角色的会话", value: "bound" },
  { title: "所有已接入的会话", value: "all" },
  { title: "自定义范围", value: "custom" }
] as const;

let saveTimer = 0;
let endTimer = 0;
let toastSeq = 0;
let simToken = 0;
let endWaiter: (() => void) | null = null;

const modeIds = computed(() => Object.keys(config.value.rules.modes));
const activeModeId = computed(() => modeIds.value.includes(modeId.value) ? modeId.value : modeIds.value[0] ?? "");
const modeRule = (id: string) => config.value.rules.modes[id as keyof DesktopPetLibraryConfig["rules"]["modes"]];
const activeMode = computed(() => modeRule(activeModeId.value));
const scenes = computed(() => [
  { id: "daily" as const, label: "日常", icon: "mdi-weather-sunny" },
  ...(modeIds.value.length ? [{ id: "modes" as const, label: "陪伴模式", icon: "mdi-heart-outline" }] : []),
  { id: "agent" as const, label: "任务联动", icon: "mdi-robot-outline" },
  { id: "movement" as const, label: "移动与传送", icon: "mdi-walk" }
]);
const animationCount = computed(() => Object.keys(config.value.animations).length);
const nameOf = (id: string): string => petAnimationName(config.value, id);

const sceneIdle = computed(() => {
  if (scene.value === "modes") return activeMode.value?.idle ?? "idle";
  if (scene.value === "movement") return ["move", "idle"].find(id => config.value.animations[id]) ?? "idle";
  return "idle";
});
const stageId = computed(() => hoverId.value || transientId.value || pinnedId.value || sceneIdle.value);
const stageState = computed(() => states.value[stageId.value]);
const stageName = computed(() => nameOf(stageId.value));

const slotLabels = computed(() => {
  const labels = new Map<string, string>([
    [petSlotKey.dailyRandom, "随机播放"],
    [petSlotKey.dailyClick, "单击播放"]
  ]);
  for (const phase of DESKTOP_PET_WORK_PHASE_IDS) {
    labels.set(petSlotKey.work(phase), `任务 · ${DESKTOP_PET_WORK_PHASES.find(item => item.id === phase)?.label ?? phase}`);
  }
  for (const id of modeIds.value) {
    const mode = desktopPetModeName(id);
    labels.set(petSlotKey.modeIdle(id), `${mode} · 待机`);
    labels.set(petSlotKey.modeRandom(id), `${mode} · 随机`);
    labels.set(petSlotKey.modeClick(id), `${mode} · 单击`);
  }
  return labels;
});
const slotOptions = computed(() => [...slotLabels.value].map(([key, label]) => ({ key, label })));
const slotTitle = (key: string): string => slotLabels.value.get(key) ?? "槽位";

const dailyRandom = computed(() => petSlot(config.value, petSlotKey.dailyRandom));
const dailyClick = computed(() => petSlot(config.value, petSlotKey.dailyClick));
const modeRandom = computed(() => petRandomRule(config.value, petSlotKey.modeRandom(activeModeId.value)));
const modeEligible = computed(() => Object.keys(config.value.animations).filter(id => {
  const animation = config.value.animations[id];
  return !animation.loop && Boolean(activeMode.value) && animation.next === activeMode.value?.idle;
}));
const movementIds = (group: "drag" | "walk" | "teleport"): string[] => {
  const ids = group === "drag" ? ["drag", "lift", "throw", "airborne"]
    : group === "walk" ? ["move", "run"] : ["teleport-out", "teleport-in"];
  return ids.filter(id => config.value.animations[id]);
};
const companionshipActive = computed(() => props.companionSession?.roleId === props.personaId
  && ["active", "paused"].includes(props.companionSession.status));

const ghost = computed(() => {
  const item = drag.payload.value;
  if (!item || !drag.active.value) return null;
  const state = states.value[item.id];
  return { ...item, cover: state ? resolveAsset(state.assets[Math.floor(state.assets.length / 2)]) : "" };
});
const ghostStyle = computed(() => {
  const landing = drag.landing.value;
  return { left: `${landing ? landing.left : drag.x.value - 48}px`, top: `${landing ? landing.top : drag.y.value - 54}px` };
});

const personaService = usePersonaService();
function resolveAsset(asset: string): string {
  return personaService.resource(asset);
}

function toast(parts: string[], options: { undo?: boolean; tone?: "ok" | "warn" } = {}): void {
  const id = ++toastSeq;
  toasts.value = [...toasts.value.slice(-2), { id, parts, tone: options.tone ?? "ok", undo: options.undo ?? false }];
  window.setTimeout(() => dismiss(id), options.undo ? 5200 : 3400);
}

function dismiss(id: number): void {
  toasts.value = toasts.value.filter(item => item.id !== id);
}

drag.message = text => { if (text) toast([text], { tone: "warn" }); };

function commit(next: DesktopPetLibraryConfig, parts: string[] = []): void {
  if (JSON.stringify(next) === JSON.stringify(config.value)) return;
  history.push(JSON.stringify(config.value));
  if (history.length > 40) history.shift();
  config.value = next;
  if (parts.length) toast(parts, { undo: true });
}

function undo(): void {
  const previous = history.pop();
  if (!previous) return;
  config.value = JSON.parse(previous) as DesktopPetLibraryConfig;
  toast(["已撤销上一步"]);
}

function play(id: string, parts: string[]): void {
  pinnedId.value = "";
  hoverId.value = "";
  transientId.value = id;
  caption.value = parts;
  playing.value = true;
}

function drop(key: string, id: string, index: number): void {
  const verdict = petSlotAccepts(config.value, key, id);
  if (!verdict.ok) { toast([verdict.reason], { tone: "warn" }); return; }
  const slot = petSlot(config.value, key);
  commit(petSlotAdd(config.value, key, id, index), ["已加入「", slotTitle(key), "」：", nameOf(id)]);
  play(id, [slot.kind === "single" ? "已替换 " : "已加入 ", slotTitle(key)]);
}

function remove(key: string, id: string): void {
  commit(petSlotRemove(config.value, key, id), ["已从「", slotTitle(key), "」移除：", nameOf(id)]);
}

function move(key: string, from: number, to: number): void {
  config.value = petSlotMove(config.value, key, from, to);
}

function resetSlot(key: string): void {
  commit(petSlotReset(config.value, key), ["「", slotTitle(key), "」已恢复默认"]);
}

function addFromMenu(id: string, key: string): void {
  drop(key, id, petSlot(config.value, key).ids.length);
}

function setDailyRandom(patch: Partial<DesktopPetLibraryConfig["rules"]["daily"]["random"]>): void {
  commit(petRandomRulePatch(config.value, petSlotKey.dailyRandom, patch));
}

function setSleep(patch: Partial<DesktopPetLibraryConfig["rules"]["daily"]["sleep"]>): void {
  commit({ ...config.value, rules: { ...config.value.rules, daily: { ...config.value.rules.daily, sleep: { ...config.value.rules.daily.sleep, ...patch } } } });
}

function setWorkEnabled(enabled: boolean): void {
  commit({ ...config.value, rules: { ...config.value.rules, work: { ...config.value.rules.work, enabled } } });
}

function setRandomUnit(key: string, unit: string): void {
  if (unit !== "seconds" && unit !== "loops" && unit !== "rotate") return;
  const rule = petRandomRule(config.value, key);
  if (!rule || rule.unit === unit) return;
  commit(petRandomRulePatch(config.value, key, unit === "seconds" ? { unit, min: 75, max: 180 } : { unit, min: 1, max: 3 }));
}

function setRandomBound(key: string, bound: "min" | "max", value: number | null): void {
  const rule = petRandomRule(config.value, key);
  if (!rule || value === null || !Number.isFinite(value)) return;
  const loops = rule.unit === "loops";
  const clamped = Math.max(loops ? 1 : 5, Math.min(3600, loops ? Math.round(value) : value));
  const next = { min: bound === "min" ? Math.min(clamped, rule.max) : rule.min, max: bound === "max" ? Math.max(clamped, rule.min) : rule.max };
  if (next.min === rule.min && next.max === rule.max) return;
  config.value = petRandomRulePatch(config.value, key, next);
}

function preview(id: string): void {
  if (!simulating.value) hoverId.value = id;
}

function leave(): void {
  hoverId.value = "";
}

function pin(id: string): void {
  if (simulating.value) return;
  hoverId.value = "";
  transientId.value = "";
  caption.value = [];
  pinnedId.value = pinnedId.value === id ? "" : id;
  playing.value = true;
}

function resolveEndWaiter(): void {
  const waiter = endWaiter;
  endWaiter = null;
  waiter?.();
}

function onStageEnded(): void {
  resolveEndWaiter();
  if (simulating.value) return;
  window.clearTimeout(endTimer);
  endTimer = window.setTimeout(() => {
    transientId.value = "";
    caption.value = [];
    if (!loopPreview.value) pinnedId.value = "";
  }, 320);
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => { window.setTimeout(resolve, ms); });

function waitEnd(): Promise<void> {
  return new Promise(resolve => {
    endWaiter = resolve;
    window.setTimeout(resolve, 9000);
  });
}

async function roulette(ids: string[], token: number): Promise<string> {
  let index = Math.floor(Math.random() * ids.length);
  let delay = 70;
  for (let step = 0; step < 9; step += 1) {
    rouletteId.value = ids[index % ids.length];
    index += 1;
    await sleep(delay);
    delay *= 1.22;
    if (token !== simToken) return "";
  }
  const picked = rouletteId.value;
  await sleep(260);
  rouletteId.value = "";
  return picked;
}

async function showOnce(id: string, parts: string[], token: number): Promise<void> {
  play(id, parts);
  await nextTick();
  if (states.value[id]?.loop) await sleep(1700); else await waitEnd();
  if (token !== simToken) return;
  await sleep(220);
}

async function simulate(): Promise<void> {
  if (simulating.value) return;
  const token = ++simToken;
  simulating.value = true;
  hoverId.value = "";
  pinnedId.value = "";
  try {
    if (scene.value === "daily") {
      play("idle", ["日常 · 平时播放"]);
      await sleep(1300);
      if (token !== simToken) return;
      if (config.value.rules.daily.random.enabled && dailyRandom.value.ids.length) {
        const picked = await roulette(dailyRandom.value.ids, token);
        if (token !== simToken) return;
        await showOnce(picked, ["随机播放 → ", nameOf(picked)], token);
      }
      if (token !== simToken) return;
      if (!props.binding.clickThrough && dailyClick.value.ids.length) {
        const ids = dailyClick.value.ids;
        const picked = ids[Math.floor(Math.random() * ids.length)];
        await showOnce(picked, ["单击桌宠 → ", nameOf(picked)], token);
      }
      if (token !== simToken) return;
      play("idle", ["回到待机"]);
    } else if (scene.value === "agent") {
      for (const phase of DESKTOP_PET_WORK_PHASE_IDS) {
        if (token !== simToken) return;
        const ids = petSlot(config.value, petSlotKey.work(phase)).ids;
        if (!ids.length) continue;
        const label = DESKTOP_PET_WORK_PHASES.find(item => item.id === phase)?.label ?? phase;
        await showOnce(ids[0], [label, " → ", nameOf(ids[0])], token);
      }
      play("idle", ["回到待机"]);
    } else if (scene.value === "modes") {
      play(sceneIdle.value, [desktopPetModeName(activeModeId.value), " · 待机"]);
    } else {
      for (const id of ["move", "run", "teleport-out", "idle", "teleport-in"].filter(item => config.value.animations[item])) {
        if (token !== simToken) return;
        await showOnce(id, ["移动与传送 → ", nameOf(id)], token);
      }
      play("idle", ["回到待机"]);
    }
  } finally {
    if (token === simToken) {
      simulating.value = false;
      rouletteId.value = "";
      window.setTimeout(() => { if (token === simToken) { transientId.value = ""; caption.value = []; } }, 900);
    }
  }
}

function scheduleSave(): void {
  dirty.value = true;
  saveError.value = "";
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { void save(); }, 450);
}

async function save(): Promise<void> {
  if (saving.value || !dirty.value) return;
  saving.value = true;
  const submitted = JSON.stringify(config.value);
  try {
    const result = await libraryClient.write(props.personaId, revision.value, JSON.parse(submitted) as DesktopPetLibraryConfig);
    revision.value = result.revision ?? revision.value;
    states.value = result.states;
    if (JSON.stringify(config.value) === submitted) dirty.value = false;
    saveError.value = "";
  } catch (error) {
    if (error instanceof DesktopPetLibraryError && error.status === 409) {
      try {
        const snapshot = await libraryClient.read(props.personaId);
        if (snapshot.config) {
          config.value = cloneConfig(snapshot.config);
          revision.value = snapshot.revision ?? "";
          states.value = snapshot.states;
          dirty.value = false;
          history.length = 0;
        }
        toast(["配置已被其他窗口修改，已重新载入。"], { tone: "warn" });
      } catch (reloadError) {
        saveError.value = userFacingError(reloadError);
      }
    } else {
      saveError.value = userFacingError(error);
      toast(["保存失败：", saveError.value], { tone: "warn" });
    }
  } finally {
    saving.value = false;
    if (dirty.value) scheduleSave();
  }
}

async function importAsset(payload: { file: File; state: string; name: string }): Promise<void> {
  importing.value = true;
  importError.value = "";
  const before = new Set(Object.keys(config.value.animations));
  try {
    const result = await libraryClient.importFile(props.personaId, payload.file, { state: payload.state, name: payload.name || undefined });
    if (!result.config) throw new Error("导入后没有读到配置。");
    const added = Object.keys(result.config.animations).filter(id => !before.has(id));
    config.value = cloneConfig(result.config);
    revision.value = result.revision ?? "";
    states.value = result.states;
    dirty.value = false;
    const first = added[0];
    toast(added.length > 1
      ? ["已导入 ", String(added.length), " 个动作"]
      : ["已导入：", first ? nameOf(first) : payload.file.name]);
    if (first) play(first, ["新导入的动作"]);
  } catch (error) {
    importError.value = userFacingError(error);
  } finally {
    importing.value = false;
  }
}

function addWorkScope(): void {
  (props.binding.workScopes ??= []).push({});
}

function setTabElement(index: number, element: Element | ComponentPublicInstance | null): void {
  if (element instanceof HTMLElement) tabElements.value[index] = element;
}

function updateThumb(): void {
  const element = tabElements.value[scenes.value.findIndex(item => item.id === scene.value)];
  if (element) thumb.value = { left: element.offsetLeft, width: element.offsetWidth };
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && libraryOpen.value && !drag.active.value && !drag.landing.value) { libraryOpen.value = false; return; }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    libraryOpen.value = !libraryOpen.value;
    return;
  }
  if (event.key === "/" && libraryOpen.value && !(event.target instanceof HTMLInputElement)) {
    event.preventDefault();
    libraryRef.value?.focusSearch();
  }
}

providePetStudio({
  config, states, resolve: resolveAsset, activeId: stageId, rouletteId, nameOf, drop, remove, move, preview, leave, pin,
  setRandomUnit, setRandomBound
});

watch(config, scheduleSave);
watch([scene, scenes], () => { void nextTick(updateThumb); }, { immediate: true });
watch(scene, () => { simToken += 1; simulating.value = false; rouletteId.value = ""; transientId.value = ""; caption.value = []; pinnedId.value = ""; });
watch(stageId, () => { playing.value = true; });

onMounted(() => {
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", updateThumb);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", updateThumb);
  window.clearTimeout(saveTimer);
  window.clearTimeout(endTimer);
  simToken += 1;
});
</script>

<template>
  <div class="pet-studio">
    <div class="pet-studio__toolbar">
      <div class="pet-scenes" role="tablist" aria-label="播放场景">
        <span class="pet-scenes__thumb" :style="{ transform: `translateX(${thumb.left}px)`, width: `${thumb.width}px` }" aria-hidden="true"></span>
        <button v-for="(item, index) in scenes" :key="item.id" :ref="element => setTabElement(index, element)" type="button" role="tab"
          :aria-selected="scene === item.id" @click="scene = item.id">
          <v-icon :icon="item.icon" size="16" aria-hidden="true" />{{ item.label }}
        </button>
      </div>
      <div class="pet-studio__tools">
        <span class="pet-save" :class="{ 'is-saving': saving, 'is-error': saveError, 'is-dirty': dirty }" role="status">
          <v-icon :icon="saveError ? 'mdi-alert-circle-outline' : saving ? 'mdi-autorenew' : dirty ? 'mdi-circle-small' : 'mdi-check-circle-outline'" size="16" aria-hidden="true" />
          {{ saveError ? "保存失败" : saving ? "保存中…" : dirty ? "未保存" : "已保存" }}
        </span>
        <button type="button" class="pet-library-button" :aria-expanded="libraryOpen" @click="libraryOpen = !libraryOpen">
          <v-icon icon="mdi-animation-outline" size="18" aria-hidden="true" />素材库
          <span class="pet-library-button__count" data-no-i18n>{{ animationCount }}</span>
          <kbd>Ctrl K</kbd>
        </button>
      </div>
    </div>

    <div class="pet-studio__body">
      <aside class="pet-studio__stage">
        <PetMotionStage :state="stageState" :name="stageName" :animation-id="stageId" :caption="caption"
          v-model:playing="playing" v-model:speed="speed" v-model:loop="loopPreview" :resolve="resolveAsset" @ended="onStageEnded" />
        <div class="pet-studio__sim">
          <button type="button" class="pet-sim" :disabled="simulating" @click="simulate">
            <v-icon icon="mdi-play-circle-outline" size="18" aria-hidden="true" />{{ simulating ? "试播中…" : "试播这个场景" }}
          </button>
          <p>按当前规则抽选动作播放，结束后回到待机。</p>
        </div>
      </aside>

      <section class="pet-studio__editor" aria-live="off">
        <template v-if="scene === 'daily'">
          <PetSlotField :zone-key="petSlotKey.dailyIdle" title="平时播放" icon="mdi-sleep" read-only hint="没有其他动作时一直循环这个动作。" />
          <PetSlotField :zone-key="petSlotKey.dailyRandom" title="随机播放" icon="mdi-shuffle-variant" empty-text="把单次动作拖到这里">
            <template #actions>
              <v-switch :model-value="config.rules.daily.random.enabled" label="启用" color="secondary" density="compact" hide-details
                @update:model-value="setDailyRandom({ enabled: Boolean($event) })" />
              <v-btn v-if="dailyRandom.configured" variant="text" size="small" color="secondary" @click="resetSlot(petSlotKey.dailyRandom)">清空</v-btn>
            </template>
            <PetRandomTiming :zone-key="petSlotKey.dailyRandom" allow-rotate />
          </PetSlotField>
          <PetSlotField :zone-key="petSlotKey.dailyClick" title="单击播放" icon="mdi-gesture-tap" empty-text="把单次动作拖到这里"
            :hint="binding.clickThrough ? '点击会穿透桌宠。允许点击后才会播放这些动作。' : '点一下桌面上的桌宠，就会播放这些动作。'">
            <template #actions>
              <v-switch :model-value="!binding.clickThrough" label="允许点击桌宠" color="secondary" density="compact" hide-details
                @update:model-value="binding.clickThrough = !$event" />
              <v-btn v-if="dailyClick.configured" variant="text" size="small" color="secondary" @click="resetSlot(petSlotKey.dailyClick)">恢复默认</v-btn>
            </template>
          </PetSlotField>
          <PetSlotField :zone-key="petSlotKey.dailySleep" title="休息" icon="mdi-weather-night" empty-text="这个素材没有休息动作">
            <template #hint>空闲 {{ config.rules.daily.sleep.afterSeconds }} 秒后休息。右键可选择「现在休息」，点一下桌宠即可唤醒。</template>
            <template #actions>
              <v-switch :model-value="config.rules.daily.sleep.enabled" label="空闲后自动休息" color="secondary" density="compact" hide-details
                :disabled="!config.rules.daily.sleep.animation" @update:model-value="setSleep({ enabled: Boolean($event) })" />
            </template>
          </PetSlotField>
        </template>

        <template v-else-if="scene === 'modes'">
          <div class="pet-modes" role="tablist" aria-label="陪伴方式">
            <button v-for="id in modeIds" :key="id" type="button" role="tab" :aria-selected="activeModeId === id" @click="modeId = id">
              {{ desktopPetModeName(id) }}
            </button>
          </div>
          <PetSlotField :zone-key="petSlotKey.modeIdle(activeModeId)" title="待机" icon="mdi-sleep" hint="进入这个陪伴方式时循环播放。拖入循环动作可以替换。" />
          <template v-if="modeEligible.length">
            <PetSlotField :zone-key="petSlotKey.modeRandom(activeModeId)" title="随机播放" icon="mdi-shuffle-variant" empty-text="把单次动作拖到这里">
              <template #actions>
                <v-switch v-if="modeRandom" :model-value="modeRandom.enabled" label="启用" color="secondary" density="compact" hide-details
                  @update:model-value="commit(petRandomRulePatch(config, petSlotKey.modeRandom(activeModeId), { enabled: Boolean($event) }))" />
              </template>
              <PetRandomTiming v-if="modeRandom" :zone-key="petSlotKey.modeRandom(activeModeId)" />
            </PetSlotField>
            <PetSlotField :zone-key="petSlotKey.modeClick(activeModeId)" title="单击播放" icon="mdi-gesture-tap" empty-text="把单次动作拖到这里" />
          </template>
          <div v-else class="pet-note">
            <p>这个方式沿用日常的单击动作。素材里没有播完回到该待机的单次动作，所以不能单独设置随机或单击。</p>
            <button type="button" @click="scene = 'daily'">去日常调整</button>
          </div>
        </template>

        <template v-else-if="scene === 'agent'">
          <div class="pet-agent-head">
            <v-autocomplete :model-value="binding.workScopeMode ?? 'bound'" :items="workScopeModes" label="联动范围" density="compact"
              variant="outlined" hide-details @update:model-value="binding.workScopeMode = $event ?? 'bound'" />
            <v-switch :model-value="config.rules.work.enabled" label="播放任务动画" color="secondary" density="compact" hide-details
              @update:model-value="setWorkEnabled(Boolean($event))" />
          </div>
          <p class="pet-note">联动范围同时用于日常和工作陪伴模式的任务动画和气泡。</p>
          <div v-if="binding.workScopeMode === 'custom'" class="pet-scopes">
            <p class="pet-note">满足任意一组即可联动。同组填写的条件须同时满足，留空的条件不限。</p>
            <fieldset v-for="(scope, index) in binding.workScopes ?? []" :key="index" class="pet-scope">
              <legend>条件组 {{ index + 1 }}</legend>
              <v-text-field v-model="scope.cwd" label="工作目录（精确路径）" density="compact" variant="outlined" hide-details clearable />
              <v-combobox v-model="scope.agentType" :items="agentAdapterTypes" label="Agent 端" density="compact" variant="outlined" hide-details clearable />
              <v-text-field v-model="scope.model" label="模型 ID" density="compact" variant="outlined" hide-details clearable />
              <v-btn variant="text" size="small" @click="binding.workScopes?.splice(index, 1)">移除这组</v-btn>
            </fieldset>
            <v-btn variant="text" color="secondary" prepend-icon="mdi-plus" :disabled="(binding.workScopes?.length ?? 0) >= MAX_DESKTOP_PET_WORK_SCOPES"
              @click="addWorkScope">添加条件组</v-btn>
          </div>
          <PetSlotField v-for="phase in DESKTOP_PET_WORK_PHASES" :key="phase.id" :zone-key="petSlotKey.work(phase.id)" :title="phase.label"
            icon="mdi-robot-outline" empty-text="把动作拖到这里" />
        </template>

        <template v-else>
          <PetSlotField zone-key="movement.drag" title="拖动与提起" icon="mdi-hand-back-right-outline" read-only :ids="movementIds('drag')"
            hint="拖动桌宠时播放。" />
          <PetSlotField zone-key="movement.walk" title="走路与奔跑" icon="mdi-walk" read-only :ids="movementIds('walk')"
            :hint="movementIds('walk').length ? '闲逛和移动时播放。' : '这个素材没有走路动作。'" />
          <PetSlotField zone-key="movement.teleport" title="跨屏传送" icon="mdi-transit-transfer" read-only :ids="movementIds('teleport')"
            hint="跨屏移动时播放。" />
          <div class="pet-movement">
            <div v-if="'walkSpeedPercent' in binding && 'runSpeedPercent' in binding" class="pet-wait-grid">
              <v-number-input v-model="binding.walkSpeedPercent" label="走路速度（%）" :min="25" :max="400" :step="5" density="compact" hide-details
                :disabled="!config.animations.move" />
              <v-number-input v-model="binding.runSpeedPercent" label="奔跑速度（%）" :min="25" :max="400" :step="5" density="compact" hide-details
                :disabled="!config.animations.run" />
            </div>
            <p class="pet-note">100% 使用素材的原始配速。调整速度只改变桌面上的位移，动画帧率保持原设置。</p>
            <div class="pet-rule-heading">
              <h4>桌宠闲逛</h4>
              <v-switch v-model="binding.wanderEnabled" label="允许闲逛" color="secondary" density="compact" hide-details />
            </div>
            <p v-if="binding.wanderEnabled" class="pet-note">日常待机时，每隔 {{ binding.wanderWaitMinSeconds }}～{{ binding.wanderWaitMaxSeconds }} 秒尝试移动一次。</p>
            <p v-if="binding.wanderEnabled && companionshipActive" class="pet-note">陪伴期间暂停闲逛。结束陪伴后恢复。</p>
            <p v-if="binding.wanderEnabled && binding.locked" class="pet-note">当前位置已锁定。可在「本机显示」解锁。</p>
            <div class="pet-wait-grid">
              <v-number-input v-model="binding.wanderWaitMinSeconds" label="最短等待（秒）" :min="5" :max="3600" :step="5" density="compact" hide-details
                :disabled="!binding.wanderEnabled" />
              <v-number-input v-model="binding.wanderWaitMaxSeconds" label="最长等待（秒）" :min="binding.wanderWaitMinSeconds" :max="3600" :step="5"
                density="compact" hide-details :disabled="!binding.wanderEnabled" />
            </div>
            <v-checkbox v-model="binding.wanderToActiveWindow" label="尝试走到激活窗口" color="secondary" density="compact" hide-details
              :disabled="!binding.wanderEnabled" />
            <div v-if="binding.wanderToActiveWindow" class="pet-corners">
              <v-checkbox v-for="corner in DESKTOP_PET_CORNERS" :key="corner.id" v-model="binding.wanderCorners" :value="corner.id" :label="corner.label"
                color="secondary" density="compact" hide-details :disabled="!binding.wanderEnabled" />
            </div>
            <p class="pet-note">任务进行、说话、休息或全屏隐藏时暂停闲逛。拖动后暂留 30 秒。</p>
          </div>
        </template>
      </section>
    </div>

    <PetAssetLibrary ref="libraryRef" :open="libraryOpen" :config="config" :states="states" :resolve="resolveAsset" :slots="slotOptions"
      :active-id="stageId" :importing="importing" :import-error="importError" @close="libraryOpen = false" @preview="pin" @leave="leave" @add="addFromMenu" @import="importAsset" />

    <Teleport to="body">
      <div v-if="ghost" class="pet-ghost" :class="{ 'is-landing': drag.landing.value }" :style="ghostStyle" aria-hidden="true">
        <img v-if="ghost.cover" :src="ghost.cover" alt="" draggable="false" />
        <span>{{ ghost.name }}</span>
      </div>
    </Teleport>

    <div class="pet-toasts" role="status" aria-live="polite">
      <TransitionGroup name="pet-toast">
        <div v-for="item in toasts" :key="item.id" class="pet-toast" :class="{ 'is-warn': item.tone === 'warn' }">
          <v-icon :icon="item.tone === 'warn' ? 'mdi-information-outline' : 'mdi-check-circle-outline'" size="16" aria-hidden="true" />
          <span><template v-for="(part, index) in item.parts" :key="index">{{ part }}</template></span>
          <button v-if="item.undo" type="button" @click="undo">撤销</button>
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>

<style scoped>
.pet-studio { container: pet-workspace / inline-size; }
.pet-studio { display: grid; gap: 14px; min-width: 0; }

.pet-studio__toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; }

.pet-scenes {
  position: relative;
  display: inline-flex;
  padding: 3px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 12px;
  background: var(--rr-subtle);
}

.pet-scenes__thumb {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: 9px;
  background: var(--rr-surface);
  box-shadow: var(--rr-shadow-raised);
  transition: transform var(--rr-duration-slow) var(--rr-ease-spring), width var(--rr-duration-slow) var(--rr-ease-spring);
}

.pet-scenes button {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--rr-muted);
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-scenes button[aria-selected="true"] { color: var(--rr-accent-text); font-weight: 600; }
.pet-scenes button:focus-visible, .pet-library-button:focus-visible, .pet-sim:focus-visible, .pet-modes button:focus-visible,
.pet-note button:focus-visible, .pet-toast button:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }

.pet-studio__tools { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px; margin-left: auto; }

.pet-save { display: inline-flex; align-items: center; gap: 4px; color: var(--rr-muted); font-size: 12px; }
.pet-save.is-dirty { color: var(--rr-warning-text); }
.pet-save.is-error { color: var(--rr-error-text); }
.pet-save.is-saving .v-icon { animation: pet-spin var(--rr-duration-spin) linear infinite; }


.pet-library-button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 12px 0 14px;
  border: 0;
  border-radius: 12px;
  background: var(--rr-accent-strong);
  color: var(--rr-on-accent-strong);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  flex: none;
  cursor: pointer;
  box-shadow: var(--rr-shadow-raised);
  transition: transform var(--rr-duration-fast) var(--rr-ease-spring), box-shadow var(--rr-duration-base) var(--rr-ease-out);
}

.pet-library-button:hover { transform: translateY(-1px); box-shadow: var(--rr-shadow-raised), var(--rr-ring-accent); }
.pet-library-button:active { transform: translateY(0) scale(.98); }
.pet-library-button__count { padding: 0 7px; border-radius: 999px; background: color-mix(in srgb, var(--rr-on-accent-strong) 18%, transparent); font-size: 12px; line-height: 20px; font-variant-numeric: tabular-nums; }
.pet-library-button kbd { padding: 1px 6px; border-radius: 6px; background: color-mix(in srgb, var(--rr-on-accent-strong) 16%, transparent); font-family: var(--rr-font-mono); font-size: 11px; line-height: 16px; }

.pet-studio__body { display: grid; grid-template-columns: minmax(280px, 340px) minmax(0, 1fr); align-items: start; gap: 18px; }
.pet-studio__stage { position: sticky; top: 84px; display: grid; gap: 10px; }
.pet-studio__editor { display: grid; gap: 12px; min-width: 0; }

.pet-studio__sim { display: grid; gap: 6px; justify-items: start; }
.pet-studio__sim p { margin: 0; color: var(--rr-muted); font-size: 12px; }

.pet-sim {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--rr-border);
  border-radius: 12px;
  background: var(--rr-surface);
  color: var(--rr-text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out), transform var(--rr-duration-fast) var(--rr-ease-spring);
}

.pet-sim:hover:not(:disabled) { border-color: var(--rr-accent); color: var(--rr-accent-text); transform: translateY(-1px); }
.pet-sim:disabled { opacity: .6; cursor: default; }

.pet-modes { display: flex; flex-wrap: wrap; gap: 6px; }
.pet-modes button { height: 30px; padding: 0 12px; border: 1px solid var(--rr-border-soft); border-radius: 999px; background: var(--rr-surface); color: var(--rr-muted); font-size: 13px; cursor: pointer; transition: border-color var(--rr-duration-fast) var(--rr-ease-out), background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out); }
.pet-modes button:hover { border-color: var(--rr-accent-border); color: var(--rr-accent-text); }
.pet-modes button[aria-selected="true"] { border-color: var(--rr-accent); background: var(--rr-accent-surface); color: var(--rr-accent-text); font-weight: 600; }

.pet-note { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 0; color: var(--rr-muted); font-size: 12px; line-height: 1.6; }
.pet-note p { margin: 0; }
.pet-note button { height: 26px; padding: 0 10px; border: 1px solid var(--rr-border); border-radius: 999px; background: var(--rr-surface); color: var(--rr-text); font-size: 12px; cursor: pointer; }

.pet-agent-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
.pet-agent-head :deep(.v-input) { flex: 1 1 220px; max-width: 320px; margin: 0; }
.pet-scopes { display: grid; gap: 10px; }
.pet-scope { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr)); align-items: center; gap: 8px; min-width: 0; margin: 0; padding: 8px; border: 1px solid var(--rr-border); border-radius: 10px; }
.pet-scope legend { padding: 0 4px; color: var(--rr-muted); font-size: 12px; }

.pet-movement { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--rr-border-soft); border-radius: 14px; }
.pet-rule-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 2px 12px; }
.pet-rule-heading h4 { margin: 0; color: var(--rr-heading); font-size: 14px; font-weight: 600; }
.pet-wait-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.pet-corners { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; padding-left: 16px; }

.pet-ghost {
  position: fixed;
  z-index: 2600;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 14px 4px 4px;
  border: 1px solid var(--rr-accent);
  border-radius: 14px;
  background: var(--rr-surface);
  box-shadow: var(--rr-shadow-overlay);
  color: var(--rr-heading);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: none;
  transform: rotate(4deg) scale(1.06);
  will-change: left, top, transform;
}

.pet-ghost img { width: 44px; height: 44px; border-radius: 10px; object-fit: contain; background: var(--rr-subtle); }
.pet-ghost.is-landing { opacity: 0; transform: rotate(0) scale(.86); transition: left var(--rr-duration-base) var(--rr-ease-out), top var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-out), opacity var(--rr-duration-base) var(--rr-ease-out); }

.pet-toasts { position: fixed; left: 50%; bottom: 28px; z-index: 2500; display: grid; justify-items: center; gap: 8px; transform: translateX(-50%); pointer-events: none; }
.pet-toast { display: inline-flex; align-items: center; gap: 8px; max-width: min(560px, calc(100vw - 32px)); padding: 8px 10px 8px 14px; border: 1px solid var(--rr-border); border-radius: 999px; background: var(--rr-surface-chrome); box-shadow: var(--rr-shadow-overlay); color: var(--rr-text); font-size: 13px; pointer-events: auto; }
.pet-toast.is-warn { border-color: var(--rr-warning-border); }
.pet-toast.is-warn .v-icon { color: var(--rr-warning-text); }
.pet-toast:not(.is-warn) .v-icon { color: var(--rr-accent-text); }
.pet-toast button { height: 26px; padding: 0 12px; border: 0; border-radius: 999px; background: var(--rr-accent-surface); color: var(--rr-accent-text); font-size: 12px; font-weight: 600; cursor: pointer; }
.pet-toast-enter-active { transition: opacity var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-spring); }
.pet-toast-leave-active { transition: opacity var(--rr-duration-exit) linear, transform var(--rr-duration-exit) var(--rr-ease-in); }
.pet-toast-enter-from, .pet-toast-leave-to { opacity: 0; transform: translateY(14px) scale(.94); }
.pet-toast-move { transition: transform var(--rr-duration-base) var(--rr-ease-out); }

@keyframes pet-spin { to { transform: rotate(360deg); } }

@container pet-workspace (max-width: 980px) {
  .pet-studio__body { grid-template-columns: minmax(0, 1fr); }
  .pet-studio__stage { position: static; }
  .pet-studio__tools { margin-left: 0; }
}

@container pet-workspace (max-width: 560px) {
  .pet-wait-grid, .pet-corners { grid-template-columns: 1fr; }
  .pet-library-button kbd { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .pet-save.is-saving .v-icon { animation: none; }
}
</style>

<style>
body.pet-drag-active, body.pet-drag-active #app * { cursor: grabbing; }
body.pet-drag-active { user-select: none; -webkit-user-select: none; }
</style>
