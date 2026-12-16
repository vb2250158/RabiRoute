<script setup lang="ts">
import { computed } from "vue";
import { cloneBuiltinInterfaceTheme } from "@shared/interfaceThemeContract";
import type { WebThemeOption } from "../../../../../../ribiwebgui/src/pluginThemes";
import { translateText as t } from "../../../../../../ribiwebgui/src/i18n";

const props = defineProps<{ options: readonly WebThemeOption[]; disabled: boolean }>();
const value = defineModel<string>({ required: true });
const light = cloneBuiltinInterfaceTheme("light").colors;
const dark = cloneBuiltinInterfaceTheme("dark").colors;
const stock = new Set(["light", "dark", "system"]);
const presets = computed(() => props.options.filter(item => stock.has(item.themeId)));
const installed = computed(() => props.options.filter(item => !stock.has(item.themeId)));
const current = computed(() => installed.value.find(item => item.themeId === value.value));
const sample = (item: WebThemeOption) => {
  const first = item.themeId === "dark" ? dark : light;
  const second = item.themeId === "system" ? dark : first;
  return { "--sample-a": first.surface, "--sample-b": second.surface, "--sample-bar": first.accentStrong,
    "--sample-text": second.text, "--sample-edge": second.subtle };
};
function select(id: unknown) {
  if (typeof id === "string" && props.options.some(item => item.themeId === id)) value.value = id;
}
</script>

<template>
  <div class="appearance-options">
    <div class="appearance-modes" role="group" :aria-label="t('界面主题')">
      <button v-for="item in presets" :key="item.webResourceId" type="button" :disabled="disabled"
        :aria-pressed="value === item.themeId" @click="select(item.themeId)">
        <span class="appearance-example" aria-hidden="true" :style="sample(item)">
          <i></i><i></i><i></i>
        </span>
        <span>{{ t(item.label) }}</span>
        <v-icon v-if="value === item.themeId" icon="mdi-check-circle" size="18" />
      </button>
    </div>
    <div v-if="installed.length" class="appearance-installed">
      <v-autocomplete :model-value="current?.themeId ?? null" :items="installed" item-title="label" item-value="themeId"
        :label="t('已安装的主题')" hide-details density="comfortable" :disabled="disabled" :no-data-text="t('没有匹配结果')"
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
      <slot />
    </div>
  </div>
</template>

<style scoped>
.appearance-options { display: grid; gap: 14px; min-width: 0; container-type: inline-size; }
.appearance-modes { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 12px; }
.appearance-modes button {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  text-align: start;
  line-height: 1.4;
  background: var(--rr-input);
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  color: var(--rr-text);
  font-weight: var(--rr-weight-medium);
  transition: border-color var(--rr-duration-fast), background-color var(--rr-duration-fast);
}
.appearance-modes button:hover { border-color: var(--rr-accent-text); }
.appearance-modes [aria-pressed="true"] {
  color: var(--rr-accent-text);
  background: var(--rr-accent-surface);
  border-color: var(--rr-accent-text);
}
.appearance-modes .v-icon { margin-inline-start: auto; }
.appearance-example {
  display: grid;
  grid-template-columns: 25% 1fr;
  grid-template-rows: 10px 6px 1fr;
  gap: 4px;
  flex: none;
  width: 64px;
  height: 40px;
  padding: 5px;
  border-radius: var(--rr-radius-s);
  background: linear-gradient(90deg,var(--sample-a) 36%,var(--sample-b) 36%);
  box-shadow: inset 0 0 0 1px var(--rr-border-soft);
}
.appearance-example i { border-radius: 2px; }
.appearance-example i:first-child { grid-row: 1/4; background: var(--sample-bar); opacity: .7; }
.appearance-example i:nth-child(2) { background: var(--sample-edge); }
.appearance-example i:last-child { background: var(--sample-text); width: 68%; opacity: .65; }
.appearance-installed, .appearance-samples { display: flex; align-items: center; gap: 8px; }
.appearance-installed .v-input { min-width: 0; flex: 1; }
.appearance-samples i { width: 16px; height: 16px; border-radius: 50%; border: 1px solid var(--rr-border-soft); }
@container (max-width: 600px) {
  .appearance-modes { gap: 7px; }
  .appearance-modes button { position: relative; padding: 10px 4px; gap: 7px; flex-direction: column; font-size: var(--rr-text-sm); text-align: center; }
  .appearance-modes .v-icon { position: absolute; top: 3px; right: 3px; border-radius: 50%; background: var(--rr-surface); }
  .appearance-example { width: min(58px, 86%); }
}
</style>
