<script setup lang="ts">
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { DESKTOP_PET_BASE_HEIGHT_PX, DESKTOP_PET_CORNERS, MAX_DESKTOP_PET_WORK_SCOPES, normalizeDesktopPetWorkScopes, type DesktopPetBinding } from "@shared/desktopSettingsContract";
import { agentAdapterTypes } from "@shared/agentAdapterCapabilities";
import type { CompanionSession } from "@shared/companionActivity";
import { createDesktopPetClient, type DesktopPetPackSummary } from "../../../../../ribiwebgui/src/desktopPetClient";
import { usePersonaService } from "../persona/personaServiceClient";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { desktopPetActions, desktopPetActiveCompanionMode, desktopPetCompanionPlayback, desktopPetDailyPlayback, desktopPetModeName, desktopPetWorkRows } from "../../../../../ribiwebgui/src/desktopPetActions";
import DesktopPetAnimationPreview from "./DesktopPetAnimationPreview.vue";
import DesktopPetDialogueEditor from "./DesktopPetDialogueEditor.vue";

const props = defineProps<{ personaId: string; companionSession?: CompanionSession | null }>();
const avatarTabs = [
  { id: "rules", label: "动画设置" },
  { id: "bubbles", label: "气泡设置" },
  { id: "assets", label: "动作素材" },
  { id: "display", label: "本机显示" }
] as const;
const avatarTab = ref<typeof avatarTabs[number]["id"]>("rules");
const bubbleTabVisited = ref(false);
const tabId = (tab: string) => `desktop-pet-${props.personaId}-${tab}`;
const bubbleSources = [
  { key: "companionBubblesEnabled", label: "陪伴提示", description: "陪伴开场、互动短评和结果，例如「陪伴操作未完成，请稍后重试」。" },
  { key: "conversationBubblesEnabled", label: "角色消息与语音字幕", description: "角色面板回复、语音播报文本和语音输入字幕。" },
  { key: "systemBubblesEnabled", label: "系统提示", description: "Manager 连接状态、桌宠动作加载和气泡样式保存提示。" },
  { key: "workBubblesEnabled", label: "任务反馈", description: "在日常和工作陪伴模式中，提示联动范围内的任务进度、完成或失败。" }
] as const;
const desktopPetClient = createDesktopPetClient(usePersonaService().fetch);
const binding = ref<DesktopPetBinding | null>(null);
const packs = ref<DesktopPetPackSummary[]>([]);
const loaded = ref(false);
const hydrating = ref(false);
const petDirty = ref(false);
const saving = ref(false);
const error = ref("");
const workScopeModes = [
  { title: "绑定到本角色的会话", value: "bound" },
  { title: "所有已接入的会话", value: "all" },
  { title: "自定义范围", value: "custom" }
] as const;

function addWorkScope(): void {
  if (!binding.value) return;
  (binding.value.workScopes ??= []).push({});
}
const speechDefault = ref<boolean | null>(null);
const speechDefaultSaving = ref(false);
const speechDefaultError = ref("");
watch([() => props.personaId, avatarTab], async ([personaId, tab], _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  if (tab !== "bubbles") return;
  bubbleTabVisited.value = true;
  speechDefault.value = null;
  speechDefaultError.value = "";
  try {
    const value = await desktopPetClient.speechDefault(personaId);
    if (current) speechDefault.value = value;
  } catch (failure) {
    if (current) speechDefaultError.value = userFacingError(failure);
  }
});

async function saveSpeechDefault(tts: boolean | null): Promise<void> {
  if (tts === null || speechDefault.value === null || speechDefaultSaving.value) return;
  const personaId = props.personaId;
  speechDefaultSaving.value = true;
  speechDefaultError.value = "";
  try {
    const saved = await desktopPetClient.speechDefault(personaId, tts);
    if (props.personaId === personaId) speechDefault.value = saved;
  } catch (failure) {
    if (props.personaId === personaId) speechDefaultError.value = userFacingError(failure);
  } finally {
    speechDefaultSaving.value = false;
  }
}
const importFile = ref<File | null>(null);
const importPackId = ref("");
const importName = ref("");
const importing = ref(false);
const bindingSnapshot = computed(() => JSON.stringify(binding.value));
const selectedPack = computed(() => packs.value.find(pack => pack.id === binding.value?.packId));
const displayHeightPx = computed(() => {
  const height = selectedPack.value?.canvas?.height ?? DESKTOP_PET_BASE_HEIGHT_PX;
  return binding.value?.displayHeightPx ?? Math.max(1, Math.min(1024, Math.floor(height * (binding.value?.scale ?? 0.5))));
});
const sizePercent = computed({
  get: () => Math.round(displayHeightPx.value * 100 / DESKTOP_PET_BASE_HEIGHT_PX),
  set: (percent: number) => {
    if (binding.value && percent !== sizePercent.value) {
      binding.value.displayHeightPx = percent * DESKTOP_PET_BASE_HEIGHT_PX / 100;
    }
  }
});

function choosePack(packId: string | null): void {
  if (!binding.value || binding.value.packId === (packId ?? "")) return;
  if (packId && binding.value.displayHeightPx == null) {
    binding.value.displayHeightPx = displayHeightPx.value;
  }
  binding.value.packId = packId ?? "";
}

const idleBehavior = computed(() => selectedPack.value?.idleBehavior);
const actions = computed(() => selectedPack.value ? desktopPetActions(selectedPack.value, binding.value ?? undefined) : []);
const workRows = computed(() => selectedPack.value ? desktopPetWorkRows(selectedPack.value, binding.value ?? undefined) : []);
const gestureActions = computed(() => actions.value.filter(item =>
  !item.animation.loop && (!item.animation.next || item.animation.next === "idle")));
const daily = computed(() => selectedPack.value ? desktopPetDailyPlayback(selectedPack.value, binding.value ?? undefined) : undefined);
const modes = computed<ReturnType<typeof desktopPetCompanionPlayback>>(() =>
  selectedPack.value ? desktopPetCompanionPlayback(selectedPack.value, binding.value ?? undefined) : new Map());
const activeMode = computed(() => {
  const session = props.companionSession;
  if (session?.status !== "active" || session.roleId !== props.personaId) return "";
  return desktopPetActiveCompanionMode(modes.value, session.presetId, session.activityKind);
});
const companionshipActive = computed(() => props.companionSession?.roleId === props.personaId
  && ["active", "paused"].includes(props.companionSession.status));
const activeScene = computed(() => activeMode.value ? `mode:${activeMode.value}` : "daily");
const selectedScene = ref("");
const scene = computed(() => selectedScene.value || activeScene.value);
const isDaily = computed(() => scene.value === "daily");
const mode = computed(() => scene.value.startsWith("mode:") ? modes.value.get(scene.value.slice(5)) : undefined);
const scenePlayback = computed(() => isDaily.value ? daily.value : mode.value);
const canRotate = computed(() => {
  const base = selectedPack.value?.states[scenePlayback.value?.idleState ?? ""];
  return Boolean(base?.loop && (base.type !== "png-sequence" || base.assets.length > 1));
});
const sceneInterval = computed(() => binding.value?.randomIdleIntervals?.[scene.value]);
const randomType = computed(() => sceneInterval.value?.unit ?? (isDaily.value && daily.value?.rotate ? "legacy" : "seconds"));
const byCount = computed(() => randomType.value === "loops");
const randomTypes = computed(() => [
  { title: "随机时间", value: "seconds" as const },
  ...(canRotate.value ? [{ title: "随机动画次数", value: "loops" as const }] : []),
  ...(isDaily.value && canRotate.value ? [{ title: "每轮抽选", value: "legacy" as const }] : [])
]);
const waitMin = computed(() => byCount.value ? sceneInterval.value!.min : scenePlayback.value?.randomMinSeconds ?? 75);
const waitMax = computed(() => byCount.value ? sceneInterval.value!.max : scenePlayback.value?.randomMaxSeconds ?? 180);
const timingDisabled = computed(() => !binding.value?.enabled || !binding.value.randomIdleEnabled);

function setRandomType(type: string): void {
  if (!binding.value || type === randomType.value) return;
  if (type === "legacy") {
    binding.value.idleRotationEnabled = true;
    resetWaitTime();
  } else {
    binding.value.randomIdleIntervals[scene.value] = type === "loops"
      ? { unit: type, min: 1, max: 3 }
      : { unit: "seconds", min: scenePlayback.value?.randomMinSeconds || 75, max: scenePlayback.value?.randomMaxSeconds || 180 };
  }
}

function updateWaitTime(bound: "min" | "max", input: number | null): void {
  if (!binding.value || input === null || !Number.isFinite(input)) return;
  const value = Math.max(byCount.value ? 1 : 5, Math.min(3600, byCount.value ? Math.round(input) : input));
  binding.value.randomIdleIntervals[scene.value] = {
    unit: byCount.value ? "loops" : "seconds",
    min: bound === "min" ? Math.min(value, waitMax.value) : waitMin.value,
    max: bound === "max" ? Math.max(value, waitMin.value) : waitMax.value
  };
}

function resetWaitTime(): void {
  if (binding.value?.randomIdleIntervals) delete binding.value.randomIdleIntervals[scene.value];
}
const sceneSections = computed(() => {
  if (avatarTab.value === "assets") return [{ id: "library", actions: actions.value }];
  const playback = scenePlayback.value;
  if (playback) {
    return [
      { id: "random", actions: actions.value.filter(action => playback.randomStates.includes(action.id)) },
      { id: "click", actions: actions.value.filter(action => playback.clickStates.includes(action.id)) },
      { id: "idle", actions: actions.value.filter(action => action.id === playback.idleState) },
      ...(isDaily.value && idleBehavior.value?.sleepState
        ? [{ id: "sleep", actions: actions.value.filter(action => action.id === idleBehavior.value?.sleepState) }] : [])
    ];
  }
  if (scene.value === "agent") {
    const ids = new Set(workRows.value.flatMap(phase => phase.ids));
    return [{ id: "agent", actions: actions.value.filter(action => ids.has(action.id)) }];
  }
  if (scene.value === "movement") {
    return [{ id: "movement", actions: actions.value.filter(action => action.ruleScene === "movement") }];
  }
  return [];
});
const playbackHeading = ref<HTMLElement | null>(null);
async function showRules(target = ""): Promise<void> {
  avatarTab.value = "rules";
  selectedScene.value = target;
  await nextTick();
  playbackHeading.value?.focus({ preventScroll: true });
  playbackHeading.value?.scrollIntoView({ block: "start" });
}
const previewId = ref("");
watch(scene, () => { previewId.value = ""; });
watch(avatarTab, () => { previewId.value = ""; });
watch(() => selectedPack.value?.id, () => {
  selectedScene.value = "";
  previewId.value = "";
});
let loadRevision = 0;
let unregisterSaveAction: (() => void) | undefined;

function selectedImportFile(): File | null {
  const value = importFile.value as File | File[] | null;
  return Array.isArray(value) ? value[0] || null : value;
}

async function load(): Promise<void> {
  const personaId = props.personaId.trim();
  const revision = ++loadRevision;
  binding.value = null;
  packs.value = [];
  loaded.value = false;
  petDirty.value = false;
  error.value = "";
  if (!personaId) return;

  hydrating.value = true;
  try {
    const [nextBinding, catalog] = await Promise.all([
      desktopPetClient.binding(personaId),
      desktopPetClient.packs(personaId, "runtime")
    ]);
    if (revision !== loadRevision) return;
    binding.value = nextBinding;
    packs.value = catalog.packs;
    error.value = catalog.diagnostics[0]?.message || "";
    loaded.value = true;
    // Cached actions and settings are usable while the shared library loads.
    void desktopPetClient.packs(personaId).then(sharedCatalog => {
      if (revision !== loadRevision) return;
      packs.value = sharedCatalog.packs;
      error.value = sharedCatalog.diagnostics[0]?.message || "";
    }).catch(cause => {
      if (revision === loadRevision) error.value = userFacingError(cause);
    });
    await nextTick();
    petDirty.value = false;
  } catch (cause) {
    if (revision === loadRevision) {
      error.value = userFacingError(cause);
    }
  } finally {
    if (revision === loadRevision) hydrating.value = false;
  }
}

async function importDesktopPetPack(): Promise<void> {
  const file = selectedImportFile();
  const packId = importPackId.value.trim();
  if (!file || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(packId)) {
    error.value = "请选择 GIF、PNG 或 ZIP，并填写只含字母、数字、点、横线、下划线的动作包 ID。";
    return;
  }
  importing.value = true;
  try {
    const pack = await desktopPetClient.importFile(props.personaId, file, {
      packId,
      state: "idle",
      name: importName.value.trim() || packId
    });
    packs.value = [...packs.value.filter(item => item.id !== pack.id), pack];
    choosePack(pack.id);
    importFile.value = null;
    importPackId.value = "";
    importName.value = "";
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    importing.value = false;
  }
}

async function save(): Promise<void> {
  if (!loaded.value || saving.value || !binding.value) return;
  if (binding.value.workScopeMode === "custom") {
    const scopes = binding.value.workScopes ?? [];
    const valid = normalizeDesktopPetWorkScopes(scopes);
    if (!valid.length || valid.length !== scopes.length || valid.some(scope => scope.cwd && !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(scope.cwd))) {
      error.value = "每组联动条件至少填一项，工作目录请填写绝对路径。";
      throw new Error(error.value);
    }
  }
  const personaId = props.personaId;
  const submitted = bindingSnapshot.value;
  saving.value = true;
  try {
    const savedBinding = await desktopPetClient.update(personaId, JSON.parse(submitted));
    if (personaId !== props.personaId || bindingSnapshot.value !== submitted) return;
    hydrating.value = true;
    try {
      binding.value = savedBinding;
      await nextTick();
      petDirty.value = false;
    } finally {
      hydrating.value = false;
    }
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
    throw cause;
  } finally {
    saving.value = false;
  }
}

watch(() => props.personaId, () => { void load(); }, { immediate: true });
watch(binding, () => {
  if (!hydrating.value && loaded.value) petDirty.value = true;
}, { deep: true });

unregisterSaveAction = registerPageSaveAction({ dirty: petDirty, ready: loaded, saving, save }, 350, bindingSnapshot);

onBeforeUnmount(() => {
  loadRevision += 1;
  unregisterSaveAction?.();
  unregisterSaveAction = undefined;
});
</script>

<template>
  <div class="virtual-avatar-layout">
    <v-tabs v-model="avatarTab" color="secondary" density="compact" show-arrows class="virtual-avatar-tabs" aria-label="虚拟形象设置">
      <v-tab v-for="tab in avatarTabs" :id="tabId(tab.id)" :key="tab.id" :value="tab.id" :aria-controls="`${tabId(tab.id)}-panel`">
        {{ tab.label }}
      </v-tab>
    </v-tabs>
    <v-card v-if="avatarTab === 'rules' || avatarTab === 'assets'" :id="`${tabId(avatarTab)}-panel`"
      role="tabpanel" :aria-labelledby="tabId(avatarTab)" class="app-card glass-card section-card">
      <div class="section-title-row virtual-avatar-heading">
        <div>
          <div class="section-title">桌宠</div>
          <div class="section-note">
            动作素材保存在 <span data-no-i18n>{{ personaId }}</span> 角色目录；任务结束时只响应这个角色。
          </div>
        </div>
        <v-switch
          v-if="binding"
          v-model="binding.enabled"
          label="在本机启用"
          color="success"
          density="compact"
          inset
          hide-details
          :disabled="!loaded || !binding.packId"
        />
      </div>

      <v-alert v-if="error" type="warning" variant="tonal" density="compact" class="mb-4">{{ error }}</v-alert>
      <div v-if="!loaded && !error" class="virtual-avatar-loading" aria-live="polite">
        <v-progress-circular indeterminate color="secondary" size="24" />
        <span>正在读取虚拟形象…</span>
      </div>

      <template v-if="binding">
        <v-autocomplete
          :model-value="binding.packId"
          @update:model-value="choosePack"
          label="动作包"
          :items="packs"
          item-title="name"
          item-value="id"
          density="compact"
          variant="outlined"
          hide-details
          clearable
          no-data-text="当前角色还没有动作素材"
          :disabled="!loaded"
        />
        <small v-if="selectedPack" class="virtual-avatar-pack-id" data-no-i18n>{{ selectedPack.id }}</small>
        <v-alert v-if="!selectedPack" type="info" variant="tonal" density="compact" class="my-3">
          先选择或导入动作素材，再开启桌宠。
          <v-btn v-if="avatarTab === 'rules'" variant="text" size="small" color="secondary" @click="avatarTab = 'assets'">导入素材</v-btn>
        </v-alert>
        <section v-else class="mb-4">
          <div v-if="avatarTab === 'rules'" class="pet-rule-heading pet-animation-heading">
            <h3 ref="playbackHeading" tabindex="-1" class="section-title small-title">桌宠怎么播</h3>
            <div class="pet-fps-setting">
              <span class="virtual-avatar-field-label">动画帧率</span>
              <v-btn-toggle v-model="binding.fpsCap" aria-label="动画帧率" color="secondary" density="compact" mandatory divided :disabled="!binding.enabled">
                <v-btn v-for="fps in [6, 12, 15, 24]" :key="fps" :value="fps">{{ fps }} FPS</v-btn>
              </v-btn-toggle>
            </div>
          </div>
          <p v-if="avatarTab === 'rules' && !binding.enabled" class="section-note mb-2">本机桌宠未启用。可在这里预览动作。</p>
          <p v-else-if="avatarTab === 'rules' && activeMode" class="section-note mb-2">当前是{{ desktopPetModeName(activeMode) }}。可从桌宠右键菜单切换陪伴方式。</p>
          <div v-if="avatarTab === 'rules' && actions.length" class="pet-action-filters" role="group" aria-label="查看播放场景">
            <button type="button" :aria-pressed="scene === 'daily'" @click="selectedScene = 'daily'">日常</button>
            <button v-for="[id] in modes" :key="id" type="button"
              :aria-pressed="scene === `mode:${id}`" @click="selectedScene = `mode:${id}`">
              {{ desktopPetModeName(id) }}
            </button>
            <button type="button" :aria-pressed="scene === 'agent'" @click="selectedScene = 'agent'">任务联动</button>
            <button type="button" :aria-pressed="scene === 'movement'" @click="selectedScene = 'movement'">移动与传送</button>
          </div>
          <p v-if="!actions.length" class="section-note">此动作包暂无动作。</p>
          <section v-for="rule in sceneSections" :key="rule.id" class="pet-playback-rule">
            <template v-if="rule.id === 'idle'">
              <h4>平时播放</h4>
              <p v-if="rule.actions[0]?.animation.loop" class="section-note">没有其他动作时一直循环。</p>
            </template>
            <template v-else-if="rule.id === 'random'">
              <div class="pet-rule-heading">
                <h4>随机播放</h4>
                <v-switch v-model="binding.randomIdleEnabled" label="启用随机播放（所有模式）" color="secondary" density="compact"
                  hide-details :disabled="!binding.enabled || (!rule.actions.length && !gestureActions.length && ![...modes.values()].some(item => item.randomStates.length))" />
              </div>
              <p v-if="rule.actions.length" class="pet-rule-timing">
                <template v-if="!binding.randomIdleEnabled">已关闭。开启后，</template>
                <template v-if="randomType === 'legacy'">待机每轮播完时</template>
                <template v-else-if="byCount">待机动画播完 <strong>{{ waitMin }}～{{ waitMax }} 次</strong>后</template>
                <template v-else>待机 <strong>{{ waitMin }}～{{ waitMax }} 秒</strong>后</template>
                ，从下方动作里随机选一个播放。
              </p>
              <p v-else class="section-note">{{ mode?.source === 'legacy' ? "这个动作包在此陪伴方式中只提供循环待机，不抽选随机动作。" : "这个场景没有随机动作。" }}</p>
              <div v-if="rule.actions.length" class="pet-random-wait-inputs">
                <v-autocomplete :model-value="randomType" :items="randomTypes" label="随机类型"
                  @update:model-value="setRandomType" density="compact" hide-details :disabled="timingDisabled" />
                <template v-if="randomType !== 'legacy'">
                  <v-number-input :model-value="waitMin" @update:model-value="updateWaitTime('min', $event)"
                    :label="byCount ? '最少次数' : '最短等待（秒）'" :min="byCount ? 1 : 5" :max="waitMax" density="compact" hide-details :disabled="timingDisabled" />
                  <v-number-input :model-value="waitMax" @update:model-value="updateWaitTime('max', $event)"
                    :label="byCount ? '最多次数' : '最长等待（秒）'" :min="waitMin" :max="3600" density="compact" hide-details :disabled="timingDisabled" />
                </template>
                <v-btn v-if="sceneInterval" variant="text" color="secondary" density="compact"
                  @click="resetWaitTime">恢复默认</v-btn>
              </div>
              <v-autocomplete v-if="isDaily && gestureActions.length" v-model="binding.idleAnimations"
                label="选择随机动作" :items="gestureActions" item-title="name" item-value="id" multiple chips clearable
                density="compact" variant="outlined" hide-details placeholder="使用动作包默认动作"
                :disabled="!binding.enabled || !binding.randomIdleEnabled" />
            </template>
            <template v-else-if="rule.id === 'click'">
              <div class="pet-rule-heading">
                <h4>单击播放</h4>
                <v-switch :model-value="!binding.clickThrough" @update:model-value="binding.clickThrough = !$event"
                  label="允许点击桌宠" color="secondary" density="compact" hide-details :disabled="!binding.enabled" />
              </div>
              <p class="section-note" v-if="rule.actions.length">
                {{ binding.clickThrough ? "点击会穿透桌宠。允许点击后，可以播放下方动作。" : "点一下桌面上的桌宠，就会播放下方动作。" }}
              </p>
              <p v-else class="section-note">这个场景没有单独的点击动作。</p>
              <v-btn v-if="mode?.source === 'legacy'" variant="text" color="secondary" density="compact"
                append-icon="mdi-arrow-right" @click="showRules('daily')">沿用日常点击设置</v-btn>
              <v-autocomplete v-if="isDaily && gestureActions.length" v-model="binding.clickAnimations"
                label="选择点击动作" :items="gestureActions" item-title="name" item-value="id" multiple chips clearable
                density="compact" variant="outlined" hide-details placeholder="使用默认动作" :disabled="!binding.enabled" />
            </template>
            <template v-else-if="rule.id === 'sleep'">
              <div class="pet-rule-heading">
                <h4>休息</h4>
                <v-switch v-model="binding.autoSleepEnabled" label="空闲后自动休息" color="secondary" density="compact" hide-details
                  :disabled="!binding.enabled || !idleBehavior?.sleepAfterSeconds" />
              </div>
              <p class="section-note">
                <template v-if="binding.autoSleepEnabled && idleBehavior?.sleepAfterSeconds">空闲 {{ idleBehavior.sleepAfterSeconds }} 秒后休息。 </template>
                右键可选择「现在休息」，点一下桌宠即可唤醒。
              </p>
            </template>
            <template v-else-if="rule.id === 'agent'">
              <h4>跟随 Agent 任务阶段</h4>
              <p class="section-note">联动范围同时用于日常和工作陪伴模式的任务动画和气泡。</p>
              <v-autocomplete :model-value="binding.workScopeMode ?? 'bound'" :items="workScopeModes" label="联动范围"
                density="compact" variant="outlined" hide-details :disabled="!binding.enabled"
                @update:model-value="binding.workScopeMode = $event ?? 'bound'" />
              <template v-if="binding.workScopeMode === 'custom'">
                <p class="section-note">满足任意一组即可联动。同组填写的条件须同时满足，留空的条件不限。</p>
                <fieldset v-for="(scope, index) in binding.workScopes" :key="index" class="pet-work-scope">
                  <legend>条件组 {{ index + 1 }}</legend>
                  <v-text-field v-model="scope.cwd" label="工作目录（精确路径）" density="compact" variant="outlined"
                    hide-details clearable :disabled="!binding.enabled" />
                  <v-combobox v-model="scope.agentType" :items="agentAdapterTypes" label="Agent 端"
                    density="compact" variant="outlined" hide-details clearable :disabled="!binding.enabled" />
                  <v-text-field v-model="scope.model" label="模型 ID" density="compact" variant="outlined" hide-details
                    clearable :disabled="!binding.enabled" />
                  <v-btn variant="text" size="small" :disabled="!binding.enabled" @click="binding.workScopes?.splice(index, 1)">移除这组</v-btn>
                </fieldset>
                <v-btn variant="text" color="secondary" prepend-icon="mdi-plus"
                  :disabled="!binding.enabled || (binding.workScopes?.length ?? 0) >= MAX_DESKTOP_PET_WORK_SCOPES"
                  @click="addWorkScope">添加条件组</v-btn>
              </template>
              <div class="pet-rule-heading">
                <v-switch v-model="binding.workAnimationsEnabled" label="播放任务动画" color="secondary"
                  density="compact" hide-details :disabled="!binding.enabled" />
                <v-btn variant="text" density="compact" color="secondary" append-icon="mdi-arrow-right"
                  @click="avatarTab = 'bubbles'">任务气泡设置</v-btn>
              </div>
              <div v-for="phase in workRows" :key="phase.id" class="pet-work-phase">
                <v-autocomplete v-model="binding.workAnimations[phase.id]" :label="phase.label" :items="actions"
                  item-title="name" item-value="id" multiple chips clearable density="compact" variant="outlined" hide-details
                  :placeholder="phase.names.join('、') || '无默认动作'" :disabled="!binding.enabled || !binding.workAnimationsEnabled" />
                <span class="section-note">{{ phase.names.length ? phase.names.join("、") : "无默认动作" }}</span>
              </div>
            </template>
            <template v-else-if="rule.id === 'movement'">
              <template v-if="'walkSpeedPercent' in binding && 'runSpeedPercent' in binding">
                <div class="pet-wait-grid">
                  <v-number-input v-model="binding.walkSpeedPercent" label="走路速度（%）" :min="25" :max="400" :step="5"
                    density="compact" hide-details :disabled="!binding.enabled || !selectedPack.states.move" />
                  <v-number-input v-model="binding.runSpeedPercent" label="奔跑速度（%）" :min="25" :max="400" :step="5"
                    density="compact" hide-details :disabled="!binding.enabled || !selectedPack.states.run" />
                </div>
                <p class="section-note">100% 使用动作包的原始配速。调整速度只改变桌面上的位移，动画帧率保持原设置。</p>
              </template>
              <div class="pet-rule-heading">
                <h4>桌宠闲逛</h4>
                <v-switch v-model="binding.wanderEnabled" label="允许闲逛" color="secondary" density="compact" hide-details :disabled="!binding.enabled" />
              </div>
              <p v-if="binding.wanderEnabled" class="pet-rule-timing">日常待机时，每隔 <strong>{{ binding.wanderWaitMinSeconds }}～{{ binding.wanderWaitMaxSeconds }} 秒</strong>尝试移动一次。</p>
              <p v-if="binding.wanderEnabled && companionshipActive" class="section-note">陪伴期间暂停闲逛。结束陪伴后恢复。</p>
              <p v-if="binding.wanderEnabled && binding.locked" class="section-note">当前位置已锁定。可在「本机显示方式」解锁。</p>
              <p v-if="!selectedPack.states.move" class="section-note">当前动作包没有走路动作。</p>
              <div class="pet-wait-grid">
                <v-number-input v-model="binding.wanderWaitMinSeconds" label="最短等待（秒）" :min="5" :max="3600" :step="5"
                  density="compact" hide-details :disabled="!binding.enabled || !binding.wanderEnabled" />
                <v-number-input v-model="binding.wanderWaitMaxSeconds" label="最长等待（秒）" :min="binding.wanderWaitMinSeconds" :max="3600" :step="5"
                  density="compact" hide-details :disabled="!binding.enabled || !binding.wanderEnabled" />
              </div>
              <v-checkbox v-model="binding.wanderToActiveWindow" label="尝试走到激活窗口" color="secondary" density="compact" hide-details
                :disabled="!binding.enabled || !binding.wanderEnabled" />
              <div v-if="binding.wanderToActiveWindow" class="desktop-pet-switch-grid pet-corner-settings">
                <v-checkbox v-for="corner in DESKTOP_PET_CORNERS" :key="corner.id" v-model="binding.wanderCorners" :value="corner.id" :label="corner.label"
                  color="secondary" density="compact" hide-details :disabled="!binding.enabled || !binding.wanderEnabled" />
              </div>
              <p v-if="binding.wanderEnabled && binding.wanderToActiveWindow && !binding.wanderCorners.length" class="section-note">勾选至少一个角落后才会自动移动。</p>
              <p class="section-note">任务进行、说话、休息或全屏隐藏时暂停闲逛。拖动后暂留 30 秒。</p>
            </template>
            <template v-else>
              <div class="pet-rule-heading">
                <h4>素材库</h4>
                <v-btn variant="text" color="secondary" density="compact" append-icon="mdi-arrow-right" @click="showRules()">查看当前播放规则</v-btn>
              </div>
              <p class="section-note">点卡片可预览。卡片标的是片段时长。</p>
            </template>
            <div v-if="rule.actions.length" class="pet-action-grid" :class="{ 'pet-action-grid--rule': rule.id !== 'library' }">
              <div v-for="action in rule.actions" :key="`${selectedPack.id}:${action.id}`" class="pet-action-item">
                <DesktopPetAnimationPreview
                  :animation="action.animation"
                  :name="action.name"
                  :uses="['library', 'movement'].includes(rule.id) ? action.uses : []"
                  :playing="previewId === `${rule.id}:${action.id}`"
                  :static-image="action.staticImage"
                  @toggle="previewId = previewId === `${rule.id}:${action.id}` ? '' : `${rule.id}:${action.id}`"
                  @stop="previewId === `${rule.id}:${action.id}` && (previewId = '')"
                />
                <v-btn v-if="rule.id === 'library' && action.ruleScene" variant="text" color="secondary"
                  size="small" append-icon="mdi-arrow-right" :aria-label="`查看${action.name}的播放规则`"
                  @click="showRules(action.ruleScene)">查看播放规则</v-btn>
              </div>
            </div>
          </section>
        </section>

        <template v-if="avatarTab === 'assets'">
        <div class="section-title small-title mb-2">导入动作素材</div>
        <div class="section-note mb-3">单个 GIF 或 PNG 会作为待机动作；ZIP 需要包含 pet-pack.json。</div>
        <div class="desktop-pet-import-grid">
          <v-file-input
            v-model="importFile"
            label="选择 GIF、PNG 或 ZIP"
            accept=".gif,.png,.zip,image/gif,image/png,application/zip"
            density="compact"
            hide-details
          />
          <v-text-field v-model="importPackId" label="动作包 ID" placeholder="library-default" density="compact" hide-details />
          <v-text-field v-model="importName" label="显示名称" :placeholder="`${personaId} · 日常`" density="compact" hide-details />
          <v-btn
            color="secondary"
            variant="outlined"
            :loading="importing"
            :disabled="!importFile || !importPackId.trim()"
            @click="importDesktopPetPack"
          >导入并选用</v-btn>
        </div>
        </template>
      </template>
    </v-card>

    <v-card v-if="avatarTab === 'display'" :id="`${tabId('display')}-panel`" role="tabpanel" :aria-labelledby="tabId('display')"
      class="app-card glass-card section-card">
      <div class="section-title-row">
        <div>
          <div class="section-title">本机显示方式</div>
          <div class="section-note">大小、位置和窗口行为只影响这台电脑。</div>
        </div>
        <v-btn v-if="selectedPack" variant="text" density="compact" color="secondary" append-icon="mdi-arrow-right"
          @click="showRules()">动画设置</v-btn>
      </div>
      <div
        v-if="binding"
        class="virtual-avatar-display-controls"
        :class="{ 'virtual-avatar-controls-disabled': !binding.enabled }"
      >
        <div class="desktop-pet-slider-grid">
          <div>
            <div class="virtual-avatar-field-label">大小：{{ sizePercent }}%（{{ Math.round(displayHeightPx) }} px 高）</div>
            <v-slider v-model="sizePercent" :min="10" :max="200" :step="1" color="secondary" hide-details :disabled="!binding.enabled" />
            <div class="section-note">100% = {{ DESKTOP_PET_BASE_HEIGHT_PX }} px 高</div>
          </div>
          <div>
            <div class="virtual-avatar-field-label">透明度：{{ Math.round(binding.opacity * 100) }}%</div>
            <v-slider v-model="binding.opacity" :min="0.2" :max="1" :step="0.05" color="secondary" hide-details :disabled="!binding.enabled" />
          </div>
        </div>
        <div class="desktop-pet-switch-grid">
          <v-switch v-model="binding.alwaysOnTop" label="总在最前" color="secondary" density="compact" hide-details :disabled="!binding.enabled" />
          <v-switch v-model="binding.locked" label="锁定位置" color="secondary" density="compact" hide-details :disabled="!binding.enabled" />
          <v-switch v-model="binding.hideOnFullscreen" label="全屏时隐藏" color="secondary" density="compact" hide-details :disabled="!binding.enabled" />
        </div>
      </div>
    </v-card>
    <v-card v-if="bubbleTabVisited" v-show="avatarTab === 'bubbles'" :id="`${tabId('bubbles')}-panel`" role="tabpanel" :aria-labelledby="tabId('bubbles')"
      class="app-card glass-card section-card rr-panel-enter">
      <div class="section-title-row">
        <div>
          <h3 class="section-title">桌宠气泡</h3>
          <p class="section-note">总开关控制所有桌宠气泡。下方可选择哪些情况会弹出。</p>
        </div>
        <v-switch v-if="binding" v-model="binding.bubbleEnabled" label="显示气泡" color="secondary" density="compact"
          hide-details :disabled="!binding.enabled" />
      </div>
      <div v-if="binding" class="pet-bubble-settings">
        <section class="pet-playback-rule">
          <h4>气泡行为</h4>
          <div class="desktop-pet-slider-grid my-3">
            <v-switch v-if="speechDefault !== null" :model-value="speechDefault" @update:model-value="saveSpeechDefault"
              label="默认语音播报" color="secondary" density="compact" hide-details :loading="speechDefaultSaving"
              :disabled="speechDefaultSaving" />
          </div>
          <p v-if="speechDefaultError" role="alert" class="section-note">{{ speechDefaultError }}</p>
          <div class="desktop-pet-slider-grid pet-bubble-sources my-3">
            <template v-for="source in bubbleSources" :key="source.key">
              <div v-if="typeof binding[source.key] === 'boolean'">
                <v-switch v-model="binding[source.key]" :label="source.label" color="secondary" density="compact"
                  hide-details :disabled="!binding.enabled || !binding.bubbleEnabled"
                  :aria-describedby="`${tabId(source.key)}-help`" />
                <p :id="`${tabId(source.key)}-help`" class="section-note">{{ source.description }}</p>
              </div>
            </template>
          </div>
          <p v-if="typeof binding.companionBubblesEnabled !== 'boolean'" class="section-note mb-3">当前服务版本支持总开关和任务反馈。更新后可单独设置陪伴、角色消息和系统提示。</p>
          <div class="desktop-pet-slider-grid">
            <v-number-input v-model="binding.bubbleStyle.displaySeconds" label="普通提示停留时间（秒）" :min="2" :max="30"
              density="compact" hide-details :disabled="!binding.enabled" />
            <v-number-input v-model="binding.bubbleStyle.maxVisible" label="最多同时显示气泡" :min="1" :max="6"
              density="compact" hide-details :disabled="!binding.enabled" />
          </div>
        </section>
        <section class="pet-playback-rule">
          <h4 v-if="typeof binding.workBubbleProgress === 'string'">任务气泡</h4>
          <fieldset v-if="typeof binding.workBubbleProgress === 'string'" class="pet-work-bubble-controls"
            :disabled="!binding.enabled || !binding.bubbleEnabled || !binding.workBubblesEnabled">
            <v-radio-group v-model="binding.workBubbleProgress" label="任务进行时" density="compact" hide-details>
              <v-radio label="显示当前步骤，有清单时跟随清单更新" value="step" />
              <v-radio label="只显示工作阶段，如「正在修改文件」" value="phase" />
              <v-radio label="隐藏进行中的提示" value="hidden" />
            </v-radio-group>
            <v-number-input v-model="binding.workBubbleResultSeconds" label="完成或失败后停留（秒）"
              :min="0" :max="60" density="compact" hint="设为 0 可关闭结果提示。" persistent-hint />
            <v-switch v-model="binding.workBubbleOpenSession" label="点击任务气泡打开原会话"
              hint="适用于本机已绑定的 Codex 和 DSH 会话。开启鼠标点透时无法点击。" persistent-hint color="secondary" density="compact" />
          </fieldset>
        </section>
        <DesktopPetDialogueEditor :key="personaId" :persona-id="personaId" class="pet-playback-rule" />
        <section class="pet-playback-rule">
          <h4>气泡样式</h4>
          <div class="desktop-pet-slider-grid mt-3">
            <v-autocomplete v-model="binding.bubbleStyle.skin" label="外观"
              :items="[{ title: '猫爪', value: 'cat-paw' }, { title: '纯色', value: 'plain' }]" density="compact" hide-details :disabled="!binding.enabled" />
            <v-text-field v-model="binding.bubbleStyle.fontFamily" label="字体" placeholder="系统默认" maxlength="80"
              density="compact" hide-details :disabled="!binding.enabled" />
            <v-number-input v-model="binding.bubbleStyle.fontSize" label="字号（px）" :min="12" :max="24"
              density="compact" hide-details :disabled="!binding.enabled" />
            <v-number-input v-model="binding.bubbleStyle.maxWidth" label="宽度（px）" :min="220" :max="480" :step="10"
              density="compact" hide-details :disabled="!binding.enabled" />
          </div>
          <div class="pet-bubble-colors">
            <label>文字颜色 <input v-model="binding.bubbleStyle.textColor" type="color" :disabled="!binding.enabled"></label>
            <template v-if="binding.bubbleStyle.skin === 'plain'">
              <label>背景 <input v-model="binding.bubbleStyle.backgroundColor" type="color" :disabled="!binding.enabled"></label>
              <label>描边 <input v-model="binding.bubbleStyle.borderColor" type="color" :disabled="!binding.enabled"></label>
            </template>
          </div>
          <div class="virtual-avatar-field-label">气泡不透明度：{{ Math.round(binding.bubbleStyle.opacity * 100) }}%</div>
          <v-slider v-model="binding.bubbleStyle.opacity" aria-label="气泡不透明度" :min="0.5" :max="1" :step="0.05"
            color="secondary" hide-details :disabled="!binding.enabled" />
        </section>
      </div>
    </v-card>
  </div>
</template>

<style scoped>
.virtual-avatar-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.virtual-avatar-tabs { min-width: 0; border-bottom: 1px solid var(--rr-border-soft); }
.pet-animation-heading { margin-bottom: 8px; }
.pet-fps-setting { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.pet-fps-setting :deep(.v-btn) { min-width: 0; padding-inline: 8px; }
.pet-bubble-settings { display: grid; grid-template-columns: 1fr; }
.pet-bubble-sources { align-items: start; }
.pet-work-bubble-controls { display: grid; gap: 12px; padding: 0; margin-top: 8px; border: 0; min-width: 0; }
.pet-work-bubble-controls:disabled { opacity: .55; pointer-events: none; }
.pet-bubble-colors { display: flex; flex-wrap: wrap; gap: 16px; margin: 8px 0 16px; }
.pet-bubble-colors label { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.pet-bubble-colors input { width: 40px; height: 28px; cursor: pointer; }
.pet-corner-settings { padding-left: 16px; }
.pet-wait-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 8px 0; }

.pet-action-filters { display: flex; flex-wrap: wrap; gap: 4px 5px; margin-bottom: 8px; }
.pet-action-filters button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 2px 8px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 6px;
  background: var(--rr-subtle);
  font-size: 12px;
}
.pet-action-filters button:hover { border-color: rgb(var(--v-theme-secondary)); }
.pet-action-filters button:focus-visible { outline: 2px solid rgb(var(--v-theme-secondary)); outline-offset: 2px; }
.pet-action-filters button[aria-pressed="true"] {
  border-color: rgb(var(--v-theme-secondary));
  background: rgba(var(--v-theme-secondary), .14);
}
.pet-action-filters { margin-bottom: 14px; }
.pet-action-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 144px), 1fr)); gap: 8px; }
.pet-action-item { display: flex; min-width: 0; flex-direction: column; align-items: stretch; }
.pet-action-item > :first-child { flex: 1 1 auto; }
.pet-action-grid--rule { grid-template-columns: repeat(auto-fill, minmax(min(100%, 135px), 155px)); margin-top: 8px; }
.pet-playback-rule { border: 1px solid var(--rr-border-soft); border-radius: var(--rr-card-radius, 8px); padding: 12px; margin-top: 10px; }
.pet-playback-rule h4 { color: var(--rr-heading); font-size: 14px; }
.pet-rule-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 2px 12px; }
.pet-rule-heading :deep(.v-switch) { flex: 0 1 auto; max-width: 100%; min-width: 0; }
.pet-rule-heading :deep(.v-switch .v-label) { white-space: normal; overflow-wrap: anywhere; }
.pet-rule-timing { margin: 0 0 3px; color: var(--rr-text); font-size: 14px; }
.pet-rule-timing strong { color: var(--rr-heading); }
.pet-random-wait-inputs { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-block: 12px; }
.pet-random-wait-inputs > .v-input { flex: 1 1 150px; max-width: 220px; }
.pet-playback-rule :deep(.v-autocomplete) { margin-top: 7px; }
.pet-work-phase { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); align-items: center; gap: 10px; }
.pet-work-phase .section-note { overflow-wrap: anywhere; }
[tabindex="-1"].section-title { scroll-margin-block-start: 80px; }

.virtual-avatar-heading {
  align-items: flex-start;
}

.virtual-avatar-heading :deep(.v-switch) {
  flex: 0 0 auto;
}

.virtual-avatar-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--rr-muted);
}

.virtual-avatar-pack-id {
  display: block;
  margin: 4px 0 10px;
  color: var(--rr-muted);
  font-size: 11px;
  text-align: end;
  overflow-wrap: anywhere;
}

.desktop-pet-slider-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.virtual-avatar-display-controls {
  transition: opacity var(--rr-duration-fast) var(--rr-ease-out), filter var(--rr-duration-fast) var(--rr-ease-out);
}

.virtual-avatar-controls-disabled {
  opacity: .58;
  filter: grayscale(1);
}

.desktop-pet-switch-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 14px;
}

.desktop-pet-import-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: 10px;
  align-items: center;
}

.desktop-pet-import-grid :deep(.v-btn) {
  min-height: 44px;
}

.virtual-avatar-field-label {
  display: block;
  margin-bottom: 5px;
  color: var(--rr-muted);
  font-size: 12px;
  font-weight: 800;
}

.pet-work-scope {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  padding: 8px;
  border: 1px solid var(--rr-border);
  border-radius: 8px;
}

@media (max-width: 760px) {
  .desktop-pet-slider-grid,
  .desktop-pet-switch-grid,
  .desktop-pet-import-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 500px) {
  .pet-action-grid--rule { grid-template-columns: repeat(auto-fill, minmax(min(100%, 122px), 1fr)); }
  .pet-work-phase { grid-template-columns: 1fr; gap: 3px; }
}
</style>
