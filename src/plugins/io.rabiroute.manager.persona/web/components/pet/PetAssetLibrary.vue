<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { DesktopPetLibraryConfig, DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";
import { usePetDrag } from "./petDrag";
import { petAnimationGroup, petAnimationName, petDuration, petFormatSeconds, petSlotAccepts, petUsage } from "./petMotion";
import PetMotionThumb from "./PetMotionThumb.vue";

const props = defineProps<{
  open: boolean;
  config: DesktopPetLibraryConfig;
  states: Record<string, DesktopPetLibraryState>;
  resolve: (asset: string) => string;
  /** Every editable slot, for the keyboard and touch path that replaces dragging. */
  slots: Array<{ key: string; label: string }>;
  activeId?: string;
  importing?: boolean;
  importError?: string;
}>();

const emit = defineEmits<{
  close: [];
  preview: [id: string];
  leave: [];
  add: [id: string, slotKey: string];
  import: [payload: { file: File; state: string; name: string }];
}>();

const drag = usePetDrag();
const search = ref<HTMLInputElement | null>(null);
const query = ref("");
const group = ref("");
const kind = ref<"all" | "once" | "loop">("all");
const hovered = ref("");
const pos = ref<{ left: number; top: number } | null>(null);
const importOpen = ref(false);
const importFile = ref<File | null>(null);
const importState = ref("");
const importName = ref("");

const groupOrder = ["待机与休眠", "空闲随机", "鼠标交互", "任务与连接反馈", "陪伴模式", "移动与传送", "其他动作"];
const usage = computed(() => petUsage(props.config));

const items = computed(() => Object.keys(props.config.animations).map(id => ({
  id,
  name: petAnimationName(props.config, id),
  state: props.states[id],
  group: petAnimationGroup(id),
  loop: props.config.animations[id].loop,
  duration: petDuration(props.states[id]),
  uses: usage.value.get(id) ?? [],
  targets: props.slots.filter(slot => petSlotAccepts(props.config, slot.key, id).ok)
})).sort((left, right) => groupOrder.indexOf(left.group) - groupOrder.indexOf(right.group)));

const groups = computed(() => groupOrder
  .map(name => ({ name, count: items.value.filter(item => item.group === name).length }))
  .filter(entry => entry.count > 0));

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return items.value.filter(item =>
    (!group.value || item.group === group.value)
    && (kind.value === "all" || (kind.value === "loop") === item.loop)
    && (!needle || item.name.toLowerCase().includes(needle) || item.id.toLowerCase().includes(needle) || item.group.toLowerCase().includes(needle)));
});

const panelStyle = computed(() => {
  const width = Math.min(460, window.innerWidth - 32);
  const current = pos.value ?? { left: Math.max(16, window.innerWidth - width - 24), top: 88 };
  return { left: `${current.left}px`, top: `${current.top}px` };
});

const isArchive = computed(() => importFile.value?.name.toLowerCase().endsWith(".zip") === true);
const canImport = computed(() => Boolean(importFile.value) && (isArchive.value || Boolean(importState.value)));

watch(() => props.open, open => {
  if (!open) return;
  pos.value = null;
  void nextTick(() => search.value?.focus());
});

function focusSearch(): void {
  search.value?.focus();
  search.value?.select();
}

defineExpose({ focusSearch });

function startDrag(event: PointerEvent, item: { id: string; name: string }): void {
  drag.begin(event, { id: item.id, name: item.name }, event.currentTarget as HTMLElement);
}

function preview(id: string): void {
  if (performance.now() - drag.endedAt.value < 250) return;
  emit("preview", id);
}

function startMove(event: PointerEvent): void {
  if ((event.target as HTMLElement).closest("button, input")) return;
  const current = pos.value ?? { left: panelStyle.value.left, top: panelStyle.value.top };
  const start = { x: event.clientX, y: event.clientY, left: Number.parseFloat(String(current.left)), top: Number.parseFloat(String(current.top)) };
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const move = (pointer: PointerEvent): void => {
    pos.value = {
      left: clamp(start.left + pointer.clientX - start.x, 8, window.innerWidth - 140),
      top: clamp(start.top + pointer.clientY - start.y, 8, window.innerHeight - 90)
    };
  };
  const stop = (): void => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
}

function onFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  importFile.value = input.files?.[0] ?? null;
  if (importFile.value && !isArchive.value && !importState.value) {
    importState.value = importFile.value.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  }
}

function submitImport(): void {
  if (!importFile.value || !canImport.value) return;
  emit("import", { file: importFile.value, state: importState.value, name: importName.value });
  importFile.value = null;
  importState.value = "";
  importName.value = "";
}

function clearFilters(): void {
  query.value = "";
  group.value = "";
  kind.value = "all";
}
</script>

<template>
  <Teleport to="body">
    <Transition name="pet-library">
      <section v-if="open" class="pet-library" :class="{ 'is-dragging': drag.active.value }" :style="panelStyle" role="dialog" aria-label="素材库">
        <header class="pet-library__head" @pointerdown="startMove">
          <v-icon icon="mdi-drag" size="18" aria-hidden="true" />
          <h3>素材库</h3>
          <span class="pet-library__count" data-no-i18n>{{ filtered.length }} / {{ items.length }}</span>
          <button type="button" class="pet-library__close" aria-label="关闭素材库" @click="emit('close')">
            <v-icon icon="mdi-close" size="18" />
          </button>
        </header>

        <div class="pet-library__search">
          <v-icon icon="mdi-magnify" size="18" aria-hidden="true" />
          <input ref="search" v-model="query" type="search" placeholder="搜索动作名称或 ID" aria-label="搜索动作" />
          <button v-if="query" type="button" class="pet-library__clear" aria-label="清空搜索" @click="query = ''">
            <v-icon icon="mdi-close" size="14" />
          </button>
          <kbd v-else>/</kbd>
        </div>

        <div class="pet-library__filters">
          <div class="pet-library__chips" role="group" aria-label="按类别筛选">
            <button type="button" :aria-pressed="!group" @click="group = ''">全部</button>
            <button v-for="entry in groups" :key="entry.name" type="button" :aria-pressed="group === entry.name" @click="group = group === entry.name ? '' : entry.name">
              {{ entry.name }}<span data-no-i18n>{{ entry.count }}</span>
            </button>
          </div>
          <div class="pet-library__kinds" role="group" aria-label="按播放方式筛选">
            <button type="button" :aria-pressed="kind === 'all'" @click="kind = 'all'">全部</button>
            <button type="button" :aria-pressed="kind === 'once'" @click="kind = 'once'">单次</button>
            <button type="button" :aria-pressed="kind === 'loop'" @click="kind = 'loop'">循环</button>
          </div>
        </div>

        <div class="pet-library__grid">
          <article v-for="item in filtered" :key="item.id" class="pet-asset"
            :class="{ 'is-active': activeId === item.id, 'is-dragging': drag.active.value && drag.payload.value?.id === item.id }"
            @pointerdown="startDrag($event, item)" @mouseenter="hovered = item.id" @mouseleave="hovered = ''; emit('leave')"
            @focusin="hovered = item.id" @focusout="hovered = ''" @click="preview(item.id)">
            <PetMotionThumb class="pet-asset__thumb" :state="item.state" :playing="hovered === item.id" :resolve="resolve" :label="item.name" />
            <div class="pet-asset__body">
              <button type="button" class="pet-asset__name" @click.stop="preview(item.id)">{{ item.name }}</button>
              <div class="pet-asset__meta">
                <code data-no-i18n>{{ item.id }}</code>
                <span v-if="item.duration" data-no-i18n>{{ petFormatSeconds(item.duration) }}</span>
              </div>
              <div class="pet-asset__tags">
                <span class="pet-tag" :class="item.loop ? 'is-loop' : 'is-once'">{{ item.loop ? "循环" : "单次" }}</span>
                <span v-for="use in item.uses.slice(0, 3)" :key="use" class="pet-tag is-use">{{ use }}</span>
                <span v-if="item.uses.length > 3" class="pet-tag is-use" data-no-i18n>+{{ item.uses.length - 3 }}</span>
              </div>
            </div>
            <v-menu v-if="item.targets.length" location="bottom end">
              <template #activator="{ props: activator }">
                <button type="button" class="pet-asset__add" data-pet-no-drag v-bind="activator" :aria-label="`把${item.name}加入槽位`" @click.stop>
                  <v-icon icon="mdi-plus" size="16" />
                </button>
              </template>
              <v-list density="compact" class="pet-asset__menu">
                <v-list-subheader>加入槽位</v-list-subheader>
                <v-list-item v-for="target in item.targets" :key="target.key" :title="target.label" @click="emit('add', item.id, target.key)" />
              </v-list>
            </v-menu>
          </article>
          <div v-if="!filtered.length" class="pet-library__empty">
            <p>没有匹配的动作</p>
            <button type="button" @click="clearFilters">清除筛选</button>
          </div>
        </div>

        <footer class="pet-library__foot">
          <div v-if="importOpen" class="pet-library__import">
            <label class="pet-import__file">
              <input type="file" accept=".gif,.png,.webp,.zip,image/gif,image/png,image/webp,application/zip" @change="onFile" />
              <span>{{ importFile?.name || "选择 GIF、PNG、WebP 或 ZIP" }}</span>
            </label>
            <input v-if="!isArchive" v-model.trim="importState" type="text" placeholder="动作 ID，例如 idle-wave" aria-label="动作 ID" maxlength="40" />
            <input v-if="!isArchive" v-model.trim="importName" type="text" placeholder="显示名称（可选）" aria-label="显示名称" maxlength="40" />
            <p class="pet-import__hint">单个图片会作为一个循环动作；ZIP 需要包含 pet-pack.json，只导入其中的动作。</p>
            <p v-if="importError" class="pet-import__error" role="alert">{{ importError }}</p>
            <button type="button" class="pet-import__submit" :disabled="!canImport || importing" @click="submitImport">{{ importing ? "导入中…" : "导入到素材库" }}</button>
          </div>
          <div class="pet-library__foot-row">
            <span class="pet-library__hint"><v-icon icon="mdi-gesture-swipe-left" size="16" aria-hidden="true" />拖到槽位上松手，就会加入并试播</span>
            <button type="button" class="pet-library__import-toggle" :aria-expanded="importOpen" @click="importOpen = !importOpen">
              <v-icon icon="mdi-tray-arrow-up" size="16" aria-hidden="true" />导入素材
            </button>
          </div>
        </footer>
      </section>
    </Transition>
  </Teleport>
</template>

<style scoped>
.pet-library {
  position: fixed;
  z-index: 2400;
  display: grid;
  grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  width: min(460px, calc(100vw - 32px));
  height: min(690px, calc(100vh - 120px));
  overflow: hidden;
  border: 1px solid var(--rr-border);
  border-radius: 18px;
  background: var(--rr-surface-glass);
  backdrop-filter: blur(var(--rr-blur-overlay));
  box-shadow: var(--rr-shadow-overlay), var(--rr-highlight);
  transition: opacity var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-out);
}

/* While an asset is carried the library steps aside so the slots underneath stay visible and hit-testable. */
.pet-library.is-dragging { opacity: .26; pointer-events: none; }

.pet-library-enter-active { transition: opacity var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-slow) var(--rr-ease-spring); }
.pet-library-leave-active { transition: opacity var(--rr-duration-exit) linear, transform var(--rr-duration-exit) var(--rr-ease-in); }
.pet-library-enter-from, .pet-library-leave-to { opacity: 0; transform: translateY(14px) scale(.96); }

.pet-library__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 8px 14px;
  color: var(--rr-muted);
  cursor: move;
  touch-action: none;
  user-select: none;
}

.pet-library__head h3 { margin: 0; color: var(--rr-heading); font-size: 15px; font-weight: 600; }
.pet-library__count { padding: 0 8px; border: 1px solid var(--rr-border-faint); border-radius: 999px; background: var(--rr-surface); font-size: 11px; line-height: 20px; font-variant-numeric: tabular-nums; }

.pet-library__close,
.pet-library__clear {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--rr-muted);
  cursor: pointer;
  transition: background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-library__close { margin-left: auto; }
.pet-library__close:hover, .pet-library__clear:hover { background: var(--rr-subtle); color: var(--rr-heading); }
.pet-library__close:focus-visible, .pet-library__clear:focus-visible, .pet-library__search input:focus-visible,
.pet-library__chips button:focus-visible, .pet-library__kinds button:focus-visible, .pet-asset__name:focus-visible,
.pet-asset__add:focus-visible, .pet-library__import-toggle:focus-visible, .pet-import__submit:focus-visible,
.pet-library__empty button:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }

.pet-library__search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 14px;
  padding: 0 10px;
  border: 1px solid var(--rr-border);
  border-radius: 12px;
  background: var(--rr-input);
  color: var(--rr-muted);
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), box-shadow var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-library__search:focus-within { border-color: var(--rr-accent); box-shadow: var(--rr-ring-accent); }
.pet-library__search input { flex: 1 1 auto; min-width: 0; height: 38px; border: 0; outline: 0; background: transparent; color: var(--rr-text); font: inherit; font-size: 14px; }
.pet-library__search input::-webkit-search-cancel-button { display: none; }
.pet-library__clear { width: 22px; height: 22px; }
.pet-library__search kbd { padding: 0 6px; border: 1px solid var(--rr-border); border-radius: 6px; background: var(--rr-surface); font-family: var(--rr-font-mono); font-size: 11px; line-height: 18px; }

.pet-library__filters { display: grid; gap: 8px; padding: 10px 14px 8px; }
.pet-library__chips { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
.pet-library__chips::-webkit-scrollbar { display: none; }

.pet-library__chips button,
.pet-library__kinds button {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 999px;
  background: var(--rr-surface);
  color: var(--rr-muted);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-library__chips button span { margin-left: 5px; opacity: .7; font-variant-numeric: tabular-nums; }
.pet-library__chips button:hover, .pet-library__kinds button:hover { border-color: var(--rr-accent-border); color: var(--rr-accent-text); }
.pet-library__chips button[aria-pressed="true"] { border-color: var(--rr-accent); background: var(--rr-accent-surface); color: var(--rr-accent-text); }

.pet-library__kinds { display: inline-flex; justify-self: start; padding: 2px; border: 1px solid var(--rr-border-soft); border-radius: 10px; background: var(--rr-subtle); }
.pet-library__kinds button { height: 22px; border: 0; border-radius: 8px; background: transparent; }
.pet-library__kinds button[aria-pressed="true"] { background: var(--rr-surface); color: var(--rr-accent-text); box-shadow: var(--rr-shadow-raised); }

.pet-library__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
  align-content: start;
  gap: 10px;
  padding: 4px 14px 14px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}

.pet-asset {
  position: relative;
  display: grid;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--rr-border-faint);
  border-radius: 14px;
  background: var(--rr-surface);
  cursor: grab;
  user-select: none;
  touch-action: pan-y;
  transition: transform var(--rr-duration-base) var(--rr-ease-out), border-color var(--rr-duration-fast) var(--rr-ease-out),
    box-shadow var(--rr-duration-base) var(--rr-ease-out), opacity var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-asset:hover { border-color: var(--rr-accent-border); box-shadow: var(--rr-shadow-raised); transform: translateY(-2px); }
.pet-asset.is-active { border-color: var(--rr-accent); box-shadow: var(--rr-ring-accent); }
.pet-asset.is-dragging { opacity: .4; }
.pet-asset__thumb { width: 100%; height: 104px; border-radius: 10px; }
.pet-asset__body { display: grid; gap: 3px; padding: 0 2px 2px; }

.pet-asset__name {
  padding: 0;
  border: 0;
  background: none;
  color: var(--rr-heading);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  text-align: start;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.pet-asset__meta { display: flex; justify-content: space-between; gap: 6px; color: var(--rr-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.pet-asset__meta code { min-width: 0; font-family: var(--rr-font-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pet-asset__meta span { flex: none; }
.pet-asset__tags { display: flex; flex-wrap: wrap; gap: 4px; min-height: 18px; }

.pet-tag { padding: 0 6px; border: 1px solid var(--rr-border-faint); border-radius: 999px; color: var(--rr-muted); font-size: 10.5px; line-height: 16px; white-space: nowrap; }
.pet-tag.is-once { border-color: var(--rr-accent-border); background: var(--rr-accent-surface); color: var(--rr-accent-text); }
.pet-tag.is-use { background: var(--rr-subtle); }

.pet-asset__add {
  position: absolute;
  top: 10px;
  right: 10px;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 9px;
  background: var(--rr-surface-glass);
  color: var(--rr-text);
  cursor: pointer;
  opacity: 0;
  transform: scale(.8);
  transition: opacity var(--rr-duration-fast) var(--rr-ease-out), transform var(--rr-duration-fast) var(--rr-ease-spring), background var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-asset:hover .pet-asset__add, .pet-asset:focus-within .pet-asset__add { opacity: 1; transform: none; }
.pet-asset__add:hover { background: var(--rr-accent-surface); color: var(--rr-accent-text); }
@media (hover: none) { .pet-asset__add { opacity: 1; transform: none; } }

.pet-library__empty { grid-column: 1 / -1; display: grid; justify-items: center; gap: 8px; padding: 36px 0; color: var(--rr-muted); font-size: 13px; }
.pet-library__empty p { margin: 0; }
.pet-library__empty button { height: 28px; padding: 0 12px; border: 1px solid var(--rr-border); border-radius: 999px; background: var(--rr-surface); color: var(--rr-text); font-size: 12px; cursor: pointer; }

.pet-library__foot { border-top: 1px solid var(--rr-border-faint); background: color-mix(in srgb, var(--rr-subtle) 60%, transparent); }
.pet-library__foot-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px 8px 14px; }
.pet-library__hint { display: inline-flex; align-items: center; gap: 6px; color: var(--rr-muted); font-size: 12px; }

.pet-library__import-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 9px;
  background: var(--rr-surface);
  color: var(--rr-text);
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-library__import-toggle:hover { border-color: var(--rr-accent); color: var(--rr-accent-text); }

.pet-library__import { display: grid; gap: 8px; padding: 12px 14px 4px; animation: pet-import-in var(--rr-duration-base) var(--rr-ease-out); }
.pet-library__import input[type="text"], .pet-import__file {
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--rr-border);
  border-radius: 10px;
  background: var(--rr-input);
  color: var(--rr-text);
  font: inherit;
  font-size: 13px;
}

.pet-library__import input[type="text"]:focus-visible, .pet-import__file:focus-within { outline: 2px solid var(--rr-accent); outline-offset: 1px; }
.pet-import__file { display: flex; align-items: center; cursor: pointer; overflow: hidden; }
.pet-import__file input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.pet-import__file span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pet-import__hint { margin: 0; color: var(--rr-muted); font-size: 11.5px; line-height: 1.5; }
.pet-import__error { margin: 0; color: var(--rr-error-text); font-size: 12px; }
.pet-import__submit { justify-self: start; height: 32px; padding: 0 14px; border: 0; border-radius: 10px; background: var(--rr-accent-strong); color: var(--rr-on-accent-strong); font-size: 13px; font-weight: 600; cursor: pointer; transition: transform var(--rr-duration-fast) var(--rr-ease-spring), opacity var(--rr-duration-fast) var(--rr-ease-out); }
.pet-import__submit:hover:not(:disabled) { transform: translateY(-1px); }
.pet-import__submit:disabled { opacity: .5; cursor: not-allowed; }

@keyframes pet-import-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
</style>
