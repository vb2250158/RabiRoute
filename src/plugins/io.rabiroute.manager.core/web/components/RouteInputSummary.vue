<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import MessageConnectorIcon from "../../../io.rabiroute.manager.message-adapter-control/web/components/MessageConnectorIcon.vue";
import type { RouteFlow } from "../../src/manager/roleRouteFlow";

const props = defineProps<{
  flow: RouteFlow;
  titleFor: (type: string) => string;
  iconFor: (type: string) => string;
}>();
const { t } = useI18n();
const query = ref("");
const entries = computed(() => props.flow.endpoints.map(item => ({
  ...item,
  title: props.titleFor(item.type),
  names: item.type === "automation" ? props.flow.automationNames : undefined
})));
const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  return entries.value.filter(item =>
    [item.title, item.type, ...(item.names ?? [])].some(word => word.toLowerCase().includes(term))
  );
});
const paused = computed(() => entries.value.some(item => item.paused));
</script>

<template>
  <span v-if="entries.length === 1 && !entries[0].names?.length" class="input-summary" :title="entries[0].title">
    <MessageConnectorIcon :endpoint="entries[0].type" :fallback="iconFor(entries[0].type)" :size="20" />
    <span class="input-caption">{{ entries[0].title }}</span>
    <v-icon v-if="paused" icon="mdi-pause-circle-outline" size="16" color="warning" :title="t('已暂停接收')" />
  </span>
  <v-menu v-else location="bottom start" :offset="6" :close-on-content-click="false" @update:model-value="query = ''">
    <template #activator="{ props: activator }">
      <button v-bind="activator" type="button" class="input-summary" :title="t('查看消息入口')"
        :aria-label="[t('查看消息入口'), entries.length === 1 ? entries[0].title : entries.length, paused ? t('已暂停接收') : ''].filter(Boolean).join(' · ')">
        <span class="input-art">
          <MessageConnectorIcon v-for="item in entries.slice(0, 3)" :key="item.type"
            :endpoint="item.type" :fallback="iconFor(item.type)" :size="20" />
        </span>
        <span class="input-caption" :class="{ multiple: entries.length > 1 }">{{ entries.length === 1 ? entries[0].title : t("消息入口") }}</span>
        <strong v-if="entries.length > 1">{{ entries.length }}</strong>
        <v-icon v-if="paused" icon="mdi-pause-circle-outline" size="16" color="warning" :title="t('已暂停接收')" />
        <v-icon icon="mdi-format-list-bulleted" size="17" class="input-details-icon" />
      </button>
    </template>
    <v-card class="input-panel">
      <div class="input-panel-title">{{ t("消息入口") }} · {{ entries.length }}</div>
      <v-text-field v-if="entries.length > 1" v-model="query" type="search" density="compact" hide-details prepend-inner-icon="mdi-magnify"
        :placeholder="t('搜索消息入口')" :aria-label="t('搜索消息入口')" />
      <ul class="input-list" :aria-label="t('消息入口')" tabindex="0">
        <li v-for="item in matches" :key="item.type">
          <MessageConnectorIcon :endpoint="item.type" :fallback="iconFor(item.type)" :size="22" />
          <span>{{ item.title }}<small v-for="(name, index) in item.names" :key="index" data-no-i18n>{{ name }}</small></span>
          <small v-if="item.paused || flow.inputsPaused" class="input-paused">{{ t("已暂停接收") }}</small>
        </li>
        <li v-if="!matches.length" role="status">{{ t("未找到匹配的入口") }}</li>
      </ul>
    </v-card>
  </v-menu>
</template>

<style scoped>
.input-summary, .input-art, .input-list li {
  display: flex;
  align-items: center;
}
.input-summary {
  min-width: 0;
  min-height: 32px;
  gap: 6px;
  padding-block: 4px;
  border-radius: var(--rr-radius-m);
  color: var(--rr-text);
  font-size: var(--rr-text-sm);
  font-weight: var(--rr-weight-medium);
}
.input-details-icon { color: var(--rr-accent-text); }
button.input-summary:hover, .input-summary[aria-expanded="true"] {
  color: var(--rr-accent-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.input-summary:focus-visible, .input-list:focus-visible {
  outline: 2px solid var(--rr-accent);
}
.input-art { gap: 3px; }
.input-summary strong { font-variant-numeric: tabular-nums; }
.input-caption {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@container (max-width: 315px) {
  .input-caption.multiple, .input-art > :nth-child(3) { display: none; }
}
.input-panel {
  width: min(310px, calc(100vw - 32px));
  padding: 12px;
}
.input-panel-title {
  font-size: var(--rr-text-md);
  font-weight: var(--rr-weight-strong);
  margin-bottom: 10px;
}
.input-list {
  margin-top: 6px;
  padding: 0;
  max-height: min(320px, 45vh);
  overflow: auto;
  overscroll-behavior: contain;
}
.input-list li {
  gap: 10px;
  padding: 9px 4px;
  font-size: var(--rr-text-sm);
  overflow-wrap: anywhere;
}
.input-list li + li { border-top: 1px solid var(--rr-border-faint); }
.input-list small { display: block; color: var(--rr-muted-soft); }
.input-list .input-paused { margin-inline-start: auto; flex: none; color: var(--rr-warning-text); }
</style>
