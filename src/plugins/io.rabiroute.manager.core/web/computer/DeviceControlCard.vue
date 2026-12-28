<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import DeviceCardPreview from "./DeviceCardPreview.vue";

const props = defineProps<{
  kind: "computer" | "phone" | "display" | "glasses";
  name: string;
  icon: string;
  system: string;
  status: "online" | "offline" | "unknown";
  lastSeenAt?: string;
  pinned?: boolean;
  disabled?: boolean;
  embedded?: boolean;
  configurable?: boolean;
}>();
const emit = defineEmits<{ "toggle-pin": []; "open-settings": [] }>();
const { t, locale } = useI18n();
const pinLabel = computed(() => t(props.pinned ? "取消置顶" : "置顶") + " · " + props.name);
const statusLabel = computed(() => t(props.status === "online" ? "在线" : props.status === "offline" ? "离线" : "状态未知"));

// Display the directory timestamp, never the time this card happened to render.
const lastSeen = computed(() => {
  if (!props.lastSeenAt) return;
  const date = new Date(props.lastSeenAt);
  if (!Number.isFinite(date.valueOf())) return;
  const now = new Date();
  const format: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  if (date.toDateString() !== now.toDateString()) {
    format.month = "numeric";
    format.day = "numeric";
    if (date.getFullYear() !== now.getFullYear()) format.year = "numeric";
  }
  return {
    short: date.toLocaleString(locale.value, format),
    full: date.toLocaleString(locale.value),
    label: t(props.status === "online" ? "最后同步" : "上次在线"),
  };
});
</script>

<template>
  <article class="device-control-card" :class="{ 'device-control-card--embedded': embedded }"
    :data-status="status" :data-kind="kind" :aria-label="name">
    <header class="device-control-card__heading">
      <span class="device-control-card__icon"><v-icon :icon="icon" :title="system" size="21" /></span>
      <div class="device-control-card__identity">
        <h3 class="device-control-card__name" :title="name" data-no-i18n>
          <button v-if="configurable" type="button" :aria-label="t('设置') + ' · ' + name"
            @click="emit('open-settings')">{{ name }}</button>
          <template v-else>{{ name }}</template>
        </h3>
        <div class="device-control-card__system">
          <span :title="system" data-no-i18n>{{ system }}</span>
          <slot name="version" />
        </div>
      </div>
      <v-btn v-if="!embedded" class="device-control-card__pin" :aria-pressed="!!pinned" :title="pinLabel"
        :aria-label="pinLabel" :icon="pinned ? 'mdi-pin' : 'mdi-pin-outline'" size="small" variant="text"
        @click="emit('toggle-pin')" />
    </header>
    <div class="device-control-card__media">
      <slot v-if="!embedded" name="preview"><DeviceCardPreview :kind="kind" :icon="icon" /></slot>
      <div class="device-control-card__tags">
        <span class="device-control-card__status">{{ statusLabel }}</span>
        <span v-if="disabled" class="device-control-card__notice">{{ t('已停用') }}</span>
        <slot name="tags" />
      </div>
    </div>
    <div class="device-control-card__meta">
      <div class="device-control-card__facts">
        <slot name="label" />
        <time v-if="lastSeen" :datetime="lastSeenAt" :title="lastSeen.label + ' · ' + lastSeen.full">
          {{ lastSeen.label }} <span data-no-i18n>{{ lastSeen.short }}</span>
        </time>
      </div>
      <slot name="deviceInfo" />
      <slot name="settings" />
    </div>
    <footer v-if="$slots.actions" class="device-control-card__actions"><slot name="actions" /></footer>
    <div v-if="$slots.feedback" class="device-control-card__feedback"><slot name="feedback" /></div>
    <slot />
  </article>
</template>

<style>
.computer-page > .device-grid {
  display: grid;
  gap: 16px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
@container device-list (max-width: 998px) {
  .computer-page > .device-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container device-list (max-width: 650px) {
  .computer-page > .device-grid { grid-template-columns: minmax(0, 1fr); }
}
.computer-page > .device-grid--list { grid-template-columns: minmax(0, 1fr); gap: 10px; }
.device-control-card {
  --device-tile-ink: var(--rr-accent-strong);
  --device-tile-fill: var(--rr-accent-surface);
  min-width: 0;
  padding: 16px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  align-items: center;
  grid-template-areas: "heading" "media" "meta" "actions";
  background: var(--rr-surface);
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  transition: border-color var(--rr-duration-base);
}
.device-control-card:is(:focus-within, :hover) {
  border-color: var(--rr-accent-border);
}
.device-control-card[data-kind="phone"], .device-control-card[data-kind="display"] {
  --device-tile-ink: color-mix(in oklch, var(--rr-info-text), var(--rr-error-text) 32%);
  --device-tile-fill: color-mix(in srgb, var(--device-tile-ink) 12%, var(--rr-surface));
}
.device-control-card__heading {
  grid-area: heading; display: flex; gap: 10px; align-items: center; min-width: 0;
  margin-block-end: 22px;
}
.device-control-card__icon {
  display: grid; place-items: center; flex: 0 0 43px; height: 43px;
  border-radius: var(--rr-radius-l);
  color: var(--device-tile-ink);
  background: var(--device-tile-fill);
}
.device-control-card__identity { flex: 1; min-width: 0; container: device-identity / inline-size; }
.device-control-card__name, .device-control-card__name > button, .device-control-card__system > span,
.device-control-card__facts, .device-control-card__version > .v-chip__content {
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.device-control-card__name {
  margin: 0; line-height: 1.4; font-size: var(--rr-text-lg); font-weight: 650; color: var(--rr-heading);
}
.device-control-card__name > button {
  display: block; max-width: 100%; border-radius: var(--rr-radius-s);
  font: inherit; text-align: start; color: var(--rr-accent-text);
}
.device-control-card__name > button:hover { text-decoration: underline; text-underline-offset: 3px; }
.device-control-card__system {
  display: flex; gap: 6px; align-items: center; margin-block-start: 2px;
  line-height: 20px; color: var(--rr-muted); font-size: var(--rr-text-xs);
}
.device-control-card__system > span { flex-shrink: 0; max-width: 100%; }
.device-control-card__version.v-chip {
  min-width: 0; flex-shrink: 1; font-size: var(--rr-text-xs); background: var(--rr-subtle);
}
.device-control-card__version > .v-chip__content { display: block; color: var(--rr-muted); }
.device-control-card__version > .v-chip__underlay { display: none; }
@container device-identity (max-width: 195px) {
  /* Keep the version number visible and retain the full label for assistive technology. */
  .device-control-card__version .v-chip__content > span { font-size: 0; }
  .device-control-card__version [data-no-i18n] { font-size: var(--rr-text-xs); }
}
.device-control-card__version.text-success { background: var(--rr-success-surface); }
.device-control-card__version.text-success > .v-chip__content { color: var(--rr-success-text); }
.device-control-card__version.text-warning { background: var(--rr-warning-surface); }
.device-control-card__version.text-warning > .v-chip__content { color: var(--rr-warning-text); }
.device-control-card__media {
  grid-area: media; position: relative; width: 100%; aspect-ratio: 340 / 135;
  min-height: 115px; max-height: 180px;
  overflow: hidden; border-radius: var(--rr-radius-m);
}
.device-control-card__tags {
  position: absolute; inset-block-start: 10px; inset-inline: 10px;
  display: flex; gap: 5px; flex-wrap: wrap; align-items: center;
}
.device-control-card__status, .device-control-card__notice {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; white-space: nowrap;
  line-height: 17px; font-weight: var(--rr-weight-medium); font-size: var(--rr-text-xs);
  border-radius: 100vmax; background: var(--rr-subtle); color: var(--rr-muted);
}
.device-control-card__status::before {
  content: ""; width: 6px; height: 6px; background: currentColor; border-radius: 50%;
}
.device-control-card[data-status="online"] > .device-control-card__media .device-control-card__status {
  color: var(--rr-success-text); background: var(--rr-success-surface);
}
.device-control-card[data-status="unknown"] > .device-control-card__media .device-control-card__status,
.device-control-card__notice { color: var(--rr-warning-text); background: var(--rr-warning-surface); }
.device-control-card__meta {
  grid-area: meta; display: flex; align-items: center; align-self: end;
  gap: 2px; min-width: 0; margin-block: 10px 8px; color: var(--rr-muted);
}
.device-control-card__facts {
  flex: 1; font-size: var(--rr-text-xs); line-height: 1.5; font-variant-numeric: tabular-nums;
}
.device-control-card__facts > * + *::before { content: " · "; }
.device-control-card__pin.v-btn, .device-control-card__meta > .v-btn {
  width: 34px; height: 34px; flex: 0 0 34px; color: var(--rr-muted); font-size: var(--rr-text-sm);
}
.device-control-card__pin.v-btn[aria-pressed="true"] {
  background: var(--rr-accent-surface); color: var(--rr-accent-strong);
}
.device-control-card__pin .v-icon { transition: transform var(--rr-duration-base) var(--rr-ease-out); }
.device-control-card__pin[aria-pressed="true"] .v-icon { transform: rotate(-28deg); }
.device-control-card__actions {
  grid-area: actions; display: flex; gap: 12px; min-width: 0; align-items: center; flex-wrap: wrap;
}
.device-control-card__actions > .v-btn {
  min-width: 0; min-height: 37px; height: auto; padding: 7px 14px;
  font-size: var(--rr-text-sm); letter-spacing: normal; font-weight: var(--rr-weight-strong);
  border-radius: var(--rr-radius-m); text-transform: none;
}
.device-control-card__actions > .v-btn > .v-btn__content { white-space: normal; line-height: 1.4; }
.device-control-card__actions > .v-btn--variant-outlined {
  color: var(--rr-text); border-color: var(--rr-border); background: var(--rr-surface);
}
.device-control-card__actions > .v-btn:not(.device-card-file) { flex: 1 1 auto; }
.device-control-card__actions > .device-card-primary.v-btn {
  color: var(--rr-on-accent-strong); background: var(--rr-accent-strong);
  box-shadow: none;
}
.device-control-card[data-kind="computer"] .device-control-card__actions {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; align-items: stretch;
}
.device-control-card[data-kind="computer"] .device-control-card__actions > .v-btn {
  padding-inline: 4px; overflow-wrap: anywhere;
}
.device-control-card[data-kind="computer"] .device-control-card__actions .v-btn__prepend {
  margin-inline: 0 4px; font-size: 14px;
}
.device-control-card__actions > .v-btn:disabled {
  background: var(--rr-subtle); color: var(--rr-muted); box-shadow: none; opacity: .8;
}
.device-control-card :is(button, .v-btn):focus-visible {
  outline: 2px solid var(--rr-accent-strong); outline-offset: 2px;
}
.device-control-card__feedback { grid-column: 1 / -1; display: grid; overflow-wrap: anywhere; }
.device-control-card__feedback:not(:empty) { gap: 4px; margin-top: 8px; }
.device-grid--list > .device-control-card, .device-control-card--embedded {
  padding: 12px 16px;
  grid-template-columns: minmax(75px, 32%) minmax(0, 1fr);
  grid-template-rows: auto;
  grid-template-areas: "heading heading" "media meta" "actions actions";
  gap: 8px;
}
.device-grid--list > .device-control-card > .device-control-card__heading,
.device-control-card--embedded > .device-control-card__heading,
.device-grid--list > .device-control-card > .device-control-card__meta,
.device-control-card--embedded > .device-control-card__meta { margin: 0; align-self: center; }
.device-grid--list > .device-control-card > .device-control-card__media,
.device-control-card--embedded > .device-control-card__media {
  overflow: visible; aspect-ratio: auto; min-height: 0;
}
.device-grid--list > .device-control-card > .device-control-card__media > .device-card-preview { display: none; }
.device-grid--list > .device-control-card > .device-control-card__media > .device-control-card__tags,
.device-control-card--embedded > .device-control-card__media > .device-control-card__tags { position: static; }
@container device-list (min-width: 780px) {
  .device-grid--list > .device-control-card {
    grid-template-columns: minmax(0, 1.2fr) minmax(90px, .55fr) minmax(0, 1fr) minmax(222px, 1fr);
    grid-template-areas: "heading media meta actions"; column-gap: 12px; padding-inline: 20px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .device-control-card button:active:not(:disabled) { transform: scale(var(--rr-motion-scale)); }
  .device-control-card button { transition: transform var(--rr-duration-fast) var(--rr-ease-out); }
}
</style>
