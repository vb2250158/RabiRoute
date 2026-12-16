<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";
import { usePetDrag } from "./petDrag";
import type { PetSlotVerdict } from "./petMotion";
import PetMotionThumb from "./PetMotionThumb.vue";

const props = defineProps<{
  zoneKey: string;
  title: string;
  icon: string;
  ids: string[];
  configured?: boolean;
  readOnly?: boolean;
  /** Single slots are replaced by dropping, never emptied. */
  removable?: boolean;
  hint?: string;
  emptyText?: string;
  activeId?: string;
  rouletteId?: string;
  accepts: (id: string) => PetSlotVerdict;
  nameOf: (id: string) => string;
  stateOf: (id: string) => DesktopPetLibraryState | undefined;
  resolve: (asset: string) => string;
}>();

const emit = defineEmits<{
  drop: [id: string, index: number];
  remove: [id: string];
  move: [from: number, to: number];
  preview: [id: string];
  leave: [];
  pin: [id: string];
}>();

const drag = usePetDrag();
const root = ref<HTMLElement | null>(null);
const hovered = ref("");
const over = computed(() => drag.over.value?.key === props.zoneKey ? drag.over.value : null);
const draggedId = computed(() => drag.payload.value?.from === props.zoneKey ? drag.payload.value.id : "");

let unregister: (() => void) | undefined;
onMounted(() => {
  if (!root.value) return;
  unregister = drag.register({
    key: props.zoneKey,
    element: root.value,
    accepts: item => props.readOnly ? { ok: false, reason: "这个槽位由素材自带，不能替换。" } : props.accepts(item.id),
    onDrop: (item, index) => {
      if (item.from === props.zoneKey && item.index !== undefined) emit("move", item.index, index);
      else emit("drop", item.id, index);
    },
    onDragOut: item => { if (item.from === props.zoneKey) emit("remove", item.id); }
  });
});
onBeforeUnmount(() => unregister?.());

function chipClass(id: string, index: number): Record<string, boolean> {
  const allowed = Boolean(over.value?.ok);
  return {
    "is-active": props.activeId === id,
    "is-roulette": props.rouletteId === id,
    "is-dragging": draggedId.value === id,
    "is-insert-before": allowed && over.value?.index === index && draggedId.value !== id,
    "is-insert-after": allowed && over.value?.index === props.ids.length && index === props.ids.length - 1 && draggedId.value !== id
  };
}

function startDrag(event: PointerEvent, id: string, index: number): void {
  if (props.readOnly) return;
  drag.begin(event, { id, name: props.nameOf(id), from: props.zoneKey, index }, event.currentTarget as HTMLElement);
}

function pin(id: string): void {
  if (performance.now() - drag.endedAt.value < 250) return;
  emit("pin", id);
}
</script>

<template>
  <section ref="root" class="pet-slot" :data-pet-zone="zoneKey" :aria-label="title"
    :class="{ 'is-over': over?.ok, 'is-blocked': Boolean(over) && !over?.ok, 'is-readonly': readOnly, 'is-empty': !ids.length }">
    <header class="pet-slot__head">
      <v-icon :icon="icon" size="18" aria-hidden="true" />
      <h4>{{ title }}</h4>
      <span class="pet-slot__count" data-no-i18n>{{ ids.length }}</span>
      <span v-if="readOnly" class="pet-slot__tag">素材自带</span>
      <span v-else-if="configured === false && ids.length" class="pet-slot__tag">默认</span>
      <span class="pet-slot__space"></span>
      <slot name="actions" />
    </header>
    <p v-if="hint || $slots.hint" class="pet-slot__hint"><slot name="hint">{{ hint }}</slot></p>
    <p v-if="over && !over.ok" class="pet-slot__reason" role="status">{{ over.reason }}</p>
    <TransitionGroup name="pet-chip" tag="div" class="pet-slot__items">
      <div v-for="(id, index) in ids" :key="id" class="pet-chip" :class="chipClass(id, index)" :data-pet-item="id"
        @pointerdown="startDrag($event, id, index)" @mouseenter="hovered = id; emit('preview', id)" @mouseleave="hovered = ''; emit('leave')">
        <PetMotionThumb class="pet-chip__thumb" :state="stateOf(id)" :playing="hovered === id || activeId === id" :resolve="resolve" :label="nameOf(id)" />
        <button type="button" class="pet-chip__name" @click="pin(id)" @keydown.delete.prevent="!readOnly && emit('remove', id)">{{ nameOf(id) }}</button>
        <button v-if="!readOnly && removable !== false" type="button" class="pet-chip__remove" data-pet-no-drag :aria-label="`移除${nameOf(id)}`" @click="emit('remove', id)">
          <v-icon icon="mdi-close" size="14" />
        </button>
      </div>
      <div v-if="!readOnly" key="add" class="pet-slot__add" :class="{ 'is-over': over?.ok }">
        <v-icon icon="mdi-plus" size="16" aria-hidden="true" />
        <span>{{ ids.length ? "拖入更多" : (emptyText || "把动作拖到这里") }}</span>
      </div>
    </TransitionGroup>
    <slot />
  </section>
</template>

<style scoped>
.pet-slot {
  position: relative;
  padding: 12px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 14px;
  background: color-mix(in srgb, var(--rr-subtle) 72%, transparent);
  transition: border-color var(--rr-duration-base) var(--rr-ease-out), background var(--rr-duration-base) var(--rr-ease-out),
    box-shadow var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-out);
}

.pet-slot.is-readonly { border-style: dashed; background: transparent; }
.pet-slot.is-empty { border-style: dashed; }

.pet-slot.is-over {
  border-color: var(--rr-accent);
  background: var(--rr-accent-surface);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--rr-accent) 18%, transparent);
  transform: scale(1.004);
}

.pet-slot.is-blocked { border-color: var(--rr-error-border); background: var(--rr-error-surface); }
.pet-slot.pet-zone-reject { animation: pet-zone-shake var(--rr-duration-draw) var(--rr-ease-in-out); }

.pet-slot__head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; min-height: 30px; }
.pet-slot__head h4 { margin: 0; color: var(--rr-heading); font-size: 14px; font-weight: 600; }
.pet-slot__space { flex: 1 1 auto; }

.pet-slot__count,
.pet-slot__tag {
  padding: 0 7px;
  border: 1px solid var(--rr-border-faint);
  border-radius: 999px;
  background: var(--rr-surface);
  color: var(--rr-muted);
  font-size: 11px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.pet-slot__tag { border-style: dashed; border-color: var(--rr-border); }
.pet-slot__hint, .pet-slot__reason { margin: 6px 0 0; color: var(--rr-muted); font-size: 12px; line-height: 1.5; }
.pet-slot__reason { color: var(--rr-error-text); }

.pet-slot__items { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 46px; margin-top: 10px; }

.pet-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  padding: 4px 4px 4px 4px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 12px;
  background: var(--rr-surface);
  cursor: grab;
  user-select: none;
  touch-action: manipulation;
  transition: transform var(--rr-duration-fast) var(--rr-ease-out), border-color var(--rr-duration-fast) var(--rr-ease-out),
    box-shadow var(--rr-duration-fast) var(--rr-ease-out), opacity var(--rr-duration-fast) var(--rr-ease-out), background var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-slot.is-readonly .pet-chip { cursor: default; }
.pet-chip:hover { border-color: var(--rr-accent-border); box-shadow: var(--rr-shadow-raised); transform: translateY(-1px); }
.pet-chip.is-active { border-color: var(--rr-accent); box-shadow: var(--rr-ring-accent); }
.pet-chip.is-dragging { opacity: .35; }

.pet-chip.is-roulette {
  border-color: var(--rr-accent);
  background: var(--rr-accent-surface);
  box-shadow: var(--rr-ring-accent);
  transform: translateY(-2px) scale(1.04);
}

.pet-chip__thumb { flex: none; width: 38px; height: 38px; }

.pet-chip__name {
  min-width: 0;
  max-width: 9.5em;
  padding: 0;
  border: 0;
  background: none;
  color: var(--rr-text);
  font: inherit;
  font-size: 13px;
  text-align: start;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.pet-chip__name:focus-visible,
.pet-chip__remove:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; border-radius: 6px; }

.pet-chip__remove {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  margin-right: 2px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--rr-muted);
  cursor: pointer;
  opacity: .55;
  transition: opacity var(--rr-duration-fast) var(--rr-ease-out), background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-chip:hover .pet-chip__remove, .pet-chip__remove:focus-visible { opacity: 1; }
.pet-chip__remove:hover { background: var(--rr-error-surface); color: var(--rr-error-text); }

.pet-chip.is-insert-before::before,
.pet-chip.is-insert-after::after {
  content: "";
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 3px;
  border-radius: 3px;
  background: var(--rr-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rr-accent) 26%, transparent);
  animation: pet-marker-in var(--rr-duration-base) var(--rr-ease-out);
}

.pet-chip.is-insert-before::before { left: -6px; }
.pet-chip.is-insert-after::after { right: -6px; }

.pet-slot__add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 46px;
  padding: 0 14px;
  border: 1px dashed var(--rr-border);
  border-radius: 12px;
  color: var(--rr-muted);
  font-size: 12px;
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out), background var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-slot.is-empty .pet-slot__add { flex: 1 1 220px; justify-content: center; }
.pet-slot__add.is-over { border-color: var(--rr-accent); background: var(--rr-surface); color: var(--rr-accent-text); }

.pet-chip-enter-active { transition: transform var(--rr-duration-slow) var(--rr-ease-spring), opacity var(--rr-duration-base) var(--rr-ease-out); }
.pet-chip-enter-from { opacity: 0; transform: scale(.55); }
.pet-chip-leave-active { position: absolute; transition: transform var(--rr-duration-exit) var(--rr-ease-in), opacity var(--rr-duration-exit) var(--rr-ease-in); }
.pet-chip-leave-to { opacity: 0; transform: scale(.7); }
.pet-chip-move { transition: transform var(--rr-duration-slow) var(--rr-ease-out); }

@keyframes pet-marker-in {
  from { opacity: 0; transform: scaleY(.3); }
  to { opacity: 1; transform: none; }
}

@keyframes pet-zone-shake {
  20% { transform: translateX(-5px); }
  40% { transform: translateX(5px); }
  60% { transform: translateX(-3px); }
  80% { transform: translateX(3px); }
}

@media (prefers-reduced-motion: reduce) {
  .pet-slot.pet-zone-reject { animation: none; }
}
</style>
