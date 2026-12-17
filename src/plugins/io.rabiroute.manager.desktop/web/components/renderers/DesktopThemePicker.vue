<script setup lang="ts">
import { computed } from "vue";
import { cloneBuiltinInterfaceTheme } from "@shared/interfaceThemeContract";
import type { WebThemeOption } from "../../../../../../ribiwebgui/src/pluginThemes";
import { translateText as t } from "../../../../../../ribiwebgui/src/i18n";

const props = defineProps<{ options: readonly WebThemeOption[]; disabled: boolean }>();
const value = defineModel<string>({ required: true });
const light = cloneBuiltinInterfaceTheme("light").colors;
const dark = cloneBuiltinInterfaceTheme("dark").colors;
const stock = ["light", "dark", "system"];
const installed = computed(() => props.options.filter(item => !stock.includes(item.themeId)));
const current = computed(() => installed.value.find(item => item.themeId === value.value));
const cards = computed(() => {
  const items = stock.flatMap(id => props.options.filter(item => item.themeId === id));
  const others = installed.value.slice(0, 2);
  if (current.value && !others.includes(current.value)) others[1] = current.value;
  return items.concat(others);
});
function sample(item: WebThemeOption) {
  const colors = item.customTheme?.colors ?? (item.themeId === "dark" || item.desktopTheme === "dark" ? dark : light);
  const edge = item.themeId === "system" ? dark : colors;
  return {
    "--sample-page": colors.canvas, "--sample-side": colors.surface, "--sample-ink": edge.accentStrong,
    "--sample-accent": colors.accentStrong, "--sample-card": edge.surface
  };
}
function select(id: unknown) {
  if (typeof id === "string" && props.options.some(item => item.themeId === id)) value.value = id;
}
</script>

<template>
  <div class="appearance-options">
    <div class="appearance-modes" role="group" :aria-label="t('界面主题')">
      <button v-for="item in cards" :key="item.webResourceId" type="button" :disabled="disabled"
        :aria-pressed="value === item.themeId" @click="select(item.themeId)">
        <span class="appearance-example" aria-hidden="true" :style="sample(item)">
          <span><i></i><i></i><i></i></span>
          <span><i></i><i></i><i></i></span>
        </span>
        <span class="appearance-label">
          <span :title="item.customTheme ? item.label : t(item.label)" :data-no-i18n="item.customTheme ? '' : undefined">
            {{ item.customTheme ? item.label : t(item.label) }}
          </span>
          <v-icon v-if="value === item.themeId" icon="mdi-check-circle-outline" size="19" />
        </span>
      </button>
    </div>
    <div v-if="installed.length > 2" class="appearance-installed">
      <v-autocomplete :model-value="current?.themeId ?? null" :items="installed" item-title="label" item-value="themeId"
        :label="t('已安装的主题')" hide-details variant="outlined" density="compact" :disabled="disabled" :no-data-text="t('没有匹配结果')"
        @update:model-value="select">
        <template #item="{ props: itemProps, item }">
          <v-list-item v-bind="itemProps" :prepend-icon="item.raw.icon">
            <template v-if="item.raw.customTheme" #append>
              <span class="appearance-samples" aria-hidden="true">
                <i v-for="key in (['surface', 'accent', 'heading'] as const)" :key="key" :style="{ background: item.raw.customTheme.colors[key] }"></i>
              </span>
            </template>
          </v-list-item>
        </template>
      </v-autocomplete>
    </div>
  </div>
</template>

<style scoped>
.appearance-options { display: grid; gap: 14px; min-width: 0; container-type: inline-size; }
.appearance-modes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 12px; }
.appearance-modes button {
  display: grid; min-width: 0; gap: 8px;
  padding: 8px; text-align: start; line-height: 1.4;
  background: var(--rr-surface); border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l); color: var(--rr-text);
  font-size: var(--rr-text-sm); font-weight: var(--rr-weight-medium);
  transition: border-color var(--rr-duration-fast), background-color var(--rr-duration-fast);
}
.appearance-modes button:hover:not(:disabled) { border-color: var(--rr-accent-text); }
.appearance-modes button:focus-visible { outline: 2px solid var(--rr-accent-text); outline-offset: 2px; }
.appearance-modes [aria-pressed="true"] { background: var(--rr-accent-surface); border-color: var(--rr-accent-text); }
.appearance-label { display: flex; align-items: center; min-width: 0; gap: 5px; padding: 0 4px 2px; }
.appearance-label span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.appearance-modes .v-icon { margin-inline-start: auto; color: var(--rr-success-text); }
.appearance-example {
  display: grid; grid-template-columns: 26% 1fr; gap: 7px; height: 90px;
  padding: 8px; border-radius: var(--rr-radius-m);
  background: var(--sample-page);
}
.appearance-example > span {
  display: grid; align-content: start; gap: 7px; padding: 8px;
  background: var(--sample-side); color: var(--sample-accent); border-radius: var(--rr-radius-s);
}
.appearance-example > span + span { background: var(--sample-card); color: var(--sample-ink); }
.appearance-example i { height: 6px; border-radius: var(--rr-radius-s); background: currentColor; opacity: .26; }
.appearance-example i:first-child { opacity: .9; }
.appearance-example > span + span i:first-child { height: 23px; }
.appearance-example > span + span i:last-child { width: 55%; }
.appearance-installed, .appearance-samples { display: flex; align-items: center; gap: 8px; }
.appearance-installed .v-input { min-width: 0; flex: 1; }
.appearance-samples i { width: 16px; height: 16px; border-radius: 50%; border: 1px solid var(--rr-border-soft); }
@container (max-width: 530px) {
  .appearance-modes { grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; }
  .appearance-example { padding: 5px; gap: 4px; height: 66px; }
  .appearance-example > span { padding: 5px; gap: 5px; }
  .appearance-example > span + span i:first-child { height: 14px; }
  .appearance-label { padding-inline: 0; }
}
</style>
