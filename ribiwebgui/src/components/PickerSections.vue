<script lang="ts">
export const pickerDialogSize = {
  width: "min(1160px, calc(100vw - 48px))",
  height: "min(800px, calc(100dvh - 48px))",
};
</script>

<script setup lang="ts" generic="T extends { key: string; title: string; choices: readonly unknown[] }">
import { ref, watch } from "vue";

const props = defineProps<{
  groups: readonly T[];
  query: string;
  initialKey?: string;
  navigationLabel: string;
  resultsLabel: string;
}>();
const active = ref("");
const results = ref<HTMLElement>();
const navigation = ref<HTMLElement>();

function locate(key: string) {
  const panel = results.value;
  const section = panel?.children[props.groups.findIndex(group => group.key === key)];
  if (!panel || !(section instanceof HTMLElement)) return;
  active.value = key;
  panel.scrollTop = section.offsetTop;
}

function followScroll() {
  const panel = results.value;
  if (!panel) return;
  // Only measure section offsets. Scrolling never filters or remounts the choices.
  const top = panel.scrollTop + 2;
  for (let index = panel.children.length - 1; index >= 0; index--) {
    if ((panel.children[index] as HTMLElement).offsetTop <= top) {
      active.value = props.groups[index]?.key ?? "";
      return;
    }
  }
}

watch([results, () => props.query], () => {
  const initial = !props.query && props.groups.find(group => group.key === props.initialKey);
  locate((initial || props.groups[0])?.key ?? "");
}, { flush: "post" });

watch(() => props.groups, groups => {
  if (!groups.some(group => group.key === active.value)) locate(groups[0]?.key ?? "");
  else followScroll();
}, { flush: "post" });

watch(active, key => {
  const item = navigation.value?.children[props.groups.findIndex(group => group.key === key)];
  item?.scrollIntoView({ block: "nearest", inline: "nearest" });
}, { flush: "post" });
</script>

<template>
  <div class="picker-sections">
    <nav ref="navigation" class="picker-navigation" :aria-label="navigationLabel">
      <button v-for="group in groups" :key="group.key" type="button"
        :aria-current="group.key === active ? 'location' : undefined" @click="locate(group.key)">
        <span>{{ group.title }}</span>
        <small>{{ group.choices.length }}</small>
      </button>
    </nav>
    <div v-if="groups.length" ref="results" class="picker-results" role="region" :aria-label="resultsLabel"
      tabindex="0" @scroll.passive="followScroll">
      <section v-for="group in groups" :key="group.key" :aria-label="group.title">
        <h3>{{ group.title }}</h3>
        <v-list density="compact" class="picker-choices pa-0" bg-color="transparent">
          <slot :group="group" />
        </v-list>
      </section>
    </div>
    <div v-else class="picker-empty" role="status"><slot name="empty" /></div>
  </div>
</template>

<style scoped>
.picker-sections {
  flex: 1 1 0;
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(200px, 22%, 252px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  border-block-start: 1px solid var(--rr-border);
}
.picker-navigation, .picker-results {
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.picker-navigation {
  padding: 16px 8px 16px 14px;
  border-inline-end: 1px solid var(--rr-border);
}
.picker-navigation button {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 8px 14px;
  margin-bottom: 4px;
  font-size: 0.9375rem;
  text-align: start;
  border-radius: var(--rr-radius-m);
}
.picker-navigation span { overflow-wrap: anywhere; }
.picker-navigation small { margin-inline-start: auto; font-variant-numeric: tabular-nums; opacity: .72; }
.picker-navigation button:hover { background: rgba(var(--v-theme-on-surface), .06); }
.picker-navigation button[aria-current] {
  background: rgba(var(--v-theme-primary), .13);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}
.picker-navigation button[aria-current]::before {
  content: "";
  position: absolute;
  inset-inline-start: 0;
  width: 3px;
  height: 20px;
  border-radius: var(--rr-radius-s);
  background: currentColor;
}
.picker-navigation button:focus-visible, .picker-results:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
.picker-results { position: relative; padding-inline: 20px 12px; }
.picker-results section { padding-block: 18px 12px; }
.picker-results section:last-child { min-height: 100%; }
.picker-results h3 {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 0 8px 10px;
  font-size: 1rem;
  font-weight: 600;
}
.picker-results h3::after { content: ""; flex: 1; border-top: 1px solid var(--rr-border); }
.picker-choices {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 12px;
}
.picker-choices :deep(.v-list-item) {
  min-height: 58px;
  padding-inline: 10px;
  border-radius: var(--rr-radius-m);
}
.picker-choices :deep(.v-list-item-subtitle) { -webkit-line-clamp: 2; white-space: normal; }
.picker-empty { display: grid; place-items: center; padding: 16px; }
@media (max-width: 920px) {
  .picker-choices { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 680px) {
  .picker-sections { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .picker-navigation {
    display: flex;
    gap: 4px;
    padding: 6px 10px;
    border-inline-end: 0;
    border-block-end: 1px solid var(--rr-border);
    scrollbar-gutter: auto;
  }
  .picker-navigation button { width: auto; white-space: nowrap; margin: 0; min-height: 36px; gap: 6px; padding: 6px 10px; }
  .picker-navigation button[aria-current]::before { display: none; }
  .picker-results { padding-inline: 8px; }
}
</style>
