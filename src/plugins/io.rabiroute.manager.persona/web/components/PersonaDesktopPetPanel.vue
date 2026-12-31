<script setup lang="ts">
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { DEFAULT_DESKTOP_PET_BUBBLE_STYLE, DESKTOP_PET_BASE_HEIGHT_PX, normalizeDesktopPetWorkScopes, type DesktopPetBinding } from "@shared/desktopSettingsContract";
import type { CompanionSession } from "@shared/companionActivity";
import { createDesktopPetClient } from "../../../../../ribiwebgui/src/desktopPetClient";
import { createDesktopPetLibraryClient, type DesktopPetLibrarySnapshot } from "../../../../../ribiwebgui/src/desktopPetLibrary";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import DesktopPetDialogueEditor from "./DesktopPetDialogueEditor.vue";
import DesktopPetMotionStudio from "./DesktopPetMotionStudio.vue";

const { locale } = useI18n();
const props = defineProps<{ personaId: string; avatarUrl?: string; companionSession?: CompanionSession | null }>();
const avatarTabs = [
  { id: "rules", label: "动画设置" },
  { id: "bubbles", label: "气泡设置" },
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
const personaService = usePersonaService();
const desktopPetClient = createDesktopPetClient(personaService.fetch);
const libraryClient = createDesktopPetLibraryClient(personaService.fetch);
const binding = ref<DesktopPetBinding | null>(null);
const library = ref<DesktopPetLibrarySnapshot | null>(null);
const loaded = ref(false);
const hydrating = ref(false);
const petDirty = ref(false);
const saving = ref(false);
const migrating = ref(false);
const migratePackId = ref("");
const error = ref("");
const speechDefault = ref<boolean | null>(null);
const speechDefaultSaving = ref(false);
const speechDefaultError = ref("");

// The library config owns these fields once a role uses the library; the binding only carries the projection the runtime reads.
const projectedFields = ["packId", "randomIdleEnabled", "idleRotationEnabled", "idleAnimations", "clickAnimations",
  "autoSleepEnabled", "randomIdleIntervals", "workAnimationsEnabled", "workAnimations"] as const;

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
  try {
    const saved = await desktopPetClient.speechDefault(personaId, tts);
    if (props.personaId === personaId) speechDefault.value = saved;
  } catch (failure) {
    if (props.personaId === personaId) speechDefaultError.value = userFacingError(failure);
  } finally {
    speechDefaultSaving.value = false;
  }
}

const bindingSnapshot = computed(() => JSON.stringify(binding.value));
const displayHeightPx = computed(() => {
  const height = library.value?.config?.canvas.height ?? DESKTOP_PET_BASE_HEIGHT_PX;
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

let loadRevision = 0;
let unregisterSaveAction: (() => void) | undefined;

async function load(): Promise<void> {
  const personaId = props.personaId.trim();
  const revision = ++loadRevision;
  binding.value = null;
  library.value = null;
  loaded.value = false;
  petDirty.value = false;
  error.value = "";
  if (!personaId) return;

  hydrating.value = true;
  try {
    const [nextBinding, nextLibrary] = await Promise.all([
      desktopPetClient.binding(personaId),
      libraryClient.read(personaId)
    ]);
    if (revision !== loadRevision) return;
    binding.value = nextBinding;
    library.value = nextLibrary;
    migratePackId.value = nextLibrary.packs.some(pack => pack.id === nextBinding.packId)
      ? nextBinding.packId
      : nextLibrary.packs.at(-1)?.id ?? "";
    loaded.value = true;
    await nextTick();
    petDirty.value = false;
  } catch (cause) {
    if (revision === loadRevision) error.value = userFacingError(cause);
  } finally {
    if (revision === loadRevision) hydrating.value = false;
  }
}

async function migrate(): Promise<void> {
  if (migrating.value || !library.value || library.value.exists) return;
  migrating.value = true;
  error.value = "";
  try {
    const result = await libraryClient.migrate(props.personaId, migratePackId.value || undefined);
    hydrating.value = true;
    try {
      binding.value = result.binding;
      library.value = result;
      await nextTick();
      petDirty.value = false;
    } finally {
      hydrating.value = false;
    }
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    migrating.value = false;
  }
}

// A role without a library can start one from a first import; the first animation has to be the idle one.
const setupOpen = ref(false);
const setupFile = ref<File | null>(null);
const setupState = ref("idle");
const setupImporting = ref(false);
const setupArchive = computed(() => setupFile.value?.name.toLowerCase().endsWith(".zip") === true);

function onSetupFile(event: Event): void {
  setupFile.value = (event.target as HTMLInputElement).files?.[0] ?? null;
}

async function importFirstAsset(): Promise<void> {
  const file = setupFile.value;
  if (!file || setupImporting.value) return;
  setupImporting.value = true;
  error.value = "";
  try {
    const result = await libraryClient.importFile(props.personaId, file, { state: setupArchive.value ? "" : setupState.value.trim() || "idle" });
    hydrating.value = true;
    try {
      binding.value = result.binding;
      library.value = result;
      await nextTick();
      petDirty.value = false;
    } finally {
      hydrating.value = false;
    }
    setupFile.value = null;
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    setupImporting.value = false;
  }
}

function savePayload(): Partial<DesktopPetBinding> {
  const payload = JSON.parse(bindingSnapshot.value) as Record<string, unknown>;
  if (library.value?.exists) for (const field of projectedFields) delete payload[field];
  return payload as Partial<DesktopPetBinding>;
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
    const savedBinding = await desktopPetClient.update(personaId, savePayload());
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

    <v-card v-if="avatarTab === 'rules'" :id="`${tabId('rules')}-panel`" role="tabpanel" :aria-labelledby="tabId('rules')"
      class="app-card glass-card section-card app-card--flat">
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

      <template v-if="loaded && binding && library">
        <DesktopPetMotionStudio v-if="library.exists && library.config" :key="personaId" :persona-id="personaId" :binding="binding"
          :snapshot="library" :companion-session="companionSession" />
        <v-alert v-else-if="library.exists" type="warning" variant="tonal" density="compact">
          素材库配置无法读取：{{ library.diagnostics[0]?.message || "文件格式不正确。" }}
        </v-alert>
        <div v-else class="pet-migrate">
          <template v-if="library.packs.length">
            <div class="pet-migrate__icon" aria-hidden="true"><v-icon icon="mdi-folder-sync-outline" size="28" /></div>
            <h3>把动作素材合并成一个目录</h3>
            <p>这个角色还在用旧版动作包，每个版本一个目录。合并后所有动画放进一个目录，由一个配置文件描述怎么播放；旧目录留在原处，不会删除。</p>
            <v-autocomplete v-model="migratePackId" :items="library.packs" item-title="name" item-value="id" label="从哪个动作包合并"
              density="compact" variant="outlined" hide-details />
            <v-btn color="secondary" :loading="migrating" @click="migrate">合并并继续</v-btn>
            <v-btn variant="text" size="small" @click="setupOpen = !setupOpen">{{ setupOpen ? "收起导入" : "或者直接导入新素材" }}</v-btn>
          </template>
          <template v-else>
            <div class="pet-migrate__icon" aria-hidden="true"><v-icon icon="mdi-tray-arrow-up" size="28" /></div>
            <h3>这个角色还没有动作素材</h3>
            <p>先导入一个 GIF、PNG 或 ZIP，再开启桌宠。</p>
          </template>
          <div v-if="setupOpen || !library.packs.length" class="pet-setup">
            <label class="pet-setup__file">
              <input type="file" accept=".gif,.png,.webp,.zip,image/gif,image/png,image/webp,application/zip" @change="onSetupFile" />
              <span>{{ setupFile?.name || "选择 GIF、PNG、WebP 或 ZIP" }}</span>
            </label>
            <input v-if="setupFile && !setupArchive" v-model.trim="setupState" type="text" placeholder="idle" aria-label="动作 ID" maxlength="40" />
            <p>单个图片会作为第一个动作，ID 必须是 idle；ZIP 需要包含 pet-pack.json。</p>
            <v-btn color="secondary" variant="outlined" :loading="setupImporting" :disabled="!setupFile" @click="importFirstAsset">导入并创建素材库</v-btn>
          </div>
        </div>
      </template>
    </v-card>

    <v-card v-if="avatarTab === 'display'" :id="`${tabId('display')}-panel`" role="tabpanel" :aria-labelledby="tabId('display')"
      class="app-card glass-card section-card app-card--flat">
      <div class="section-title-row">
        <div>
          <div class="section-title">本机显示方式</div>
          <div class="section-note">大小、位置和窗口行为只影响这台电脑。</div>
        </div>
        <v-btn v-if="library?.exists" variant="text" density="compact" color="secondary" append-icon="mdi-arrow-right"
          @click="avatarTab = 'rules'">动画设置</v-btn>
      </div>
      <div
        v-if="binding"
        class="virtual-avatar-display-controls"
        :class="{ 'virtual-avatar-controls-disabled': !binding.enabled }"
      >
        <div class="pet-display-preview">
          <div class="pet-preview-canvas" aria-hidden="true">
            <PersonaAvatar :role-id="personaId" :avatar-url="avatarUrl" :size="Math.round(sizePercent * .9)"
              :style="{ opacity: binding.opacity }" />
          </div>
          <span>{{ locale === 'en' ? 'Relative size preview' : locale === 'ja' ? '相対サイズのプレビュー' : '相对大小预览' }}</span>
          <strong>{{ sizePercent }}% · {{ Math.round(displayHeightPx) }} px</strong>
        </div>
        <div class="desktop-pet-slider-grid">
          <div>
            <div class="virtual-avatar-field-label">大小：{{ sizePercent }}%（{{ Math.round(displayHeightPx) }} px 高）</div>
            <v-slider v-model="sizePercent" :aria-label="locale === 'en' ? 'Size' : locale === 'ja' ? 'サイズ' : '大小'" :min="10" :max="200" :step="1" color="secondary" hide-details :disabled="!binding.enabled" />
            <div class="section-note">100% = {{ DESKTOP_PET_BASE_HEIGHT_PX }} px 高</div>
          </div>
          <div>
            <div class="virtual-avatar-field-label">透明度：{{ Math.round(binding.opacity * 100) }}%</div>
            <v-slider v-model="binding.opacity" :aria-label="locale === 'en' ? 'Opacity' : locale === 'ja' ? '不透明度' : '透明度'" :min="0.2" :max="1" :step="0.05" color="secondary" hide-details :disabled="!binding.enabled" />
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
      class="app-card glass-card section-card rr-panel-enter app-card--flat">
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
              :items="[{ title: '猫爪 · 跟随主题', value: 'cat-paw' }, { title: '纯色 · 自定义', value: 'plain' }]" density="compact" hide-details :disabled="!binding.enabled" />
            <v-text-field v-model="binding.bubbleStyle.fontFamily" label="字体" placeholder="系统默认" maxlength="80"
              density="compact" hide-details :disabled="!binding.enabled" />
            <v-number-input v-model="binding.bubbleStyle.fontSize" label="字号（px）" :min="12" :max="24"
              density="compact" hide-details :disabled="!binding.enabled" />
            <v-number-input v-model="binding.bubbleStyle.maxWidth" label="宽度（px）" :min="220" :max="480" :step="10"
              density="compact" hide-details :disabled="!binding.enabled" />
          </div>
          <div class="pet-bubble-colors">
            <label>文字颜色 <input v-model="binding.bubbleStyle.textColor" type="color" :disabled="!binding.enabled"></label>
            <template v-if="binding.bubbleStyle.skin === 'cat-paw'">
              <span v-if="binding.bubbleStyle.textColor === DEFAULT_DESKTOP_PET_BUBBLE_STYLE.textColor" class="section-note">文字跟随电脑端主题</span>
              <v-btn v-else variant="text" size="small" :disabled="!binding.enabled"
                @click="binding.bubbleStyle.textColor = DEFAULT_DESKTOP_PET_BUBBLE_STYLE.textColor">恢复主题文字</v-btn>
            </template>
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
  container: pet-layout / inline-size;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.virtual-avatar-tabs { min-width: 0; border-bottom: 1px solid var(--rr-border-soft); }
.pet-bubble-settings { display: grid; grid-template-columns: 1fr; }
.pet-bubble-sources { align-items: start; }
.pet-work-bubble-controls { display: grid; gap: 12px; padding: 0; margin-top: 8px; border: 0; min-width: 0; }
.pet-work-bubble-controls:disabled { opacity: .55; pointer-events: none; }
.pet-bubble-colors { display: flex; flex-wrap: wrap; gap: 16px; margin: 8px 0 16px; }
.pet-bubble-colors label { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.pet-bubble-colors input { width: 40px; height: 28px; cursor: pointer; }
.pet-playback-rule { border: 1px solid var(--rr-border-soft); border-radius: var(--rr-card-radius, 8px); padding: 12px; margin-top: 10px; }
.pet-playback-rule h4 { color: var(--rr-heading); font-size: 14px; }

.virtual-avatar-heading { align-items: flex-start; }
.virtual-avatar-heading :deep(.v-switch) { flex: 0 0 auto; }

.virtual-avatar-loading { display: flex; align-items: center; gap: 10px; color: var(--rr-muted); }

.pet-migrate {
  display: grid;
  justify-items: center;
  gap: 12px;
  max-width: 560px;
  margin: 8px auto;
  padding: 28px 24px;
  border: 1px dashed var(--rr-border);
  border-radius: 16px;
  background: color-mix(in srgb, var(--rr-subtle) 70%, transparent);
  text-align: center;
}

.pet-migrate__icon { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 16px; background: var(--rr-accent-surface); color: var(--rr-accent-text); }
.pet-migrate h3 { margin: 0; color: var(--rr-heading); font-size: 16px; }
.pet-migrate p { margin: 0; color: var(--rr-muted); font-size: 13px; line-height: 1.7; }
.pet-migrate :deep(.v-input) { width: 100%; max-width: 360px; }

.pet-setup {
  display: grid;
  justify-items: center;
  gap: 10px;
  width: 100%;
  max-width: 360px;
  padding-top: 14px;
  border-top: 1px dashed var(--rr-border);
}

.pet-setup__file,
.pet-setup input[type="text"] {
  display: flex;
  align-items: center;
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--rr-border);
  border-radius: 10px;
  background: var(--rr-input);
  color: var(--rr-text);
  font: inherit;
  font-size: 13px;
}

.pet-setup__file { cursor: pointer; overflow: hidden; }
.pet-setup__file input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.pet-setup__file span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pet-setup__file:focus-within, .pet-setup input[type="text"]:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 1px; }
.pet-setup p { margin: 0; color: var(--rr-muted); font-size: 12px; line-height: 1.6; }

.desktop-pet-slider-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.virtual-avatar-display-controls .desktop-pet-slider-grid { grid-template-columns:minmax(0,1fr); gap:12px; }
.pet-display-preview {
  grid-row:span 2; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px;
  color:var(--rr-muted); font-size:12px; font-variant-numeric:tabular-nums;
}
.pet-preview-canvas {
  grid-column:1/-1; min-height:210px; display:grid; place-items:center;
  border-radius:var(--rr-radius-m); overflow:hidden; background-color:var(--rr-subtle);
  background-image:radial-gradient(circle, var(--rr-border-strong) .8px, transparent 1px);
  background-size:15px 15px;
}
.pet-display-preview strong { color:var(--rr-accent-text); }
.pet-bubble-sources { padding:12px 14px; background:var(--rr-subtle); border-radius:var(--rr-radius-m); }

.virtual-avatar-display-controls {
  display:grid; grid-template-columns:minmax(200px,.8fr) minmax(0,1.6fr); align-items:center; gap:16px 28px;
  transition: opacity var(--rr-duration-fast) var(--rr-ease-out), filter var(--rr-duration-fast) var(--rr-ease-out);
}

.virtual-avatar-controls-disabled { opacity: .58; filter: grayscale(1); }

.desktop-pet-switch-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; }

.virtual-avatar-field-label {
  display: block;
  margin-bottom: 5px;
  color: var(--rr-muted);
  font-size: 12px;
  font-weight: 600;
}

@container pet-layout (max-width: 900px) {
  .virtual-avatar-display-controls,
  .desktop-pet-slider-grid,
  .desktop-pet-switch-grid { grid-template-columns: 1fr; }
}
</style>
