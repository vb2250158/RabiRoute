<script setup lang="ts">
import { computed, ref } from "vue";
import { readableInterfaceThemeForeground } from "@shared/interfaceThemeContract";
import { useI18n } from "../../../../../ribiwebgui/src/i18n";
import { nextMidnight, nextMinute, nextSecond, useDisplayTime } from "../../../../../ribiwebgui/src/displayClock";
import { widgetName, type WidgetPack } from "./widgetClient";

const props = defineProps<{ pack: WidgetPack; paused?: boolean; compact?: boolean }>();
const { t, locale } = useI18n();
const fields = computed(() => props.pack.content);
const face = ref<HTMLElement>();
const now = useDisplayTime(() => {
  if (props.paused) return;
  if (props.pack.kind === "clock") return fields.value.seconds ? nextSecond : nextMinute;
  if (props.pack.kind === "countdown") return nextMidnight;
}, face);
const mode = computed(() => props.pack.style);
const title = computed(() => widgetName(props.pack, t));
const clock = computed(() => now.value.toLocaleTimeString(locale.value, {
  hour: "2-digit", minute: "2-digit", second: fields.value.seconds ? "2-digit" : undefined, hour12: fields.value.clock12
}));
const difference = computed(() => {
  const then = Date.parse(fields.value.date || "");
  const today = now.value;
  if (!Number.isFinite(then)) return t("选择日期");
  const delta = (then - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000;
  return delta ? (delta < 0 ? t("已过") : t("还有")) + " " + Math.abs(delta) + " " + t("天") : t("就是今天");
});
const style = computed(() => ({
  "--widget-primary": mode.value.theme === "follow" ? "var(--rr-accent)" : mode.value.accent,
  "--widget-base": mode.value.theme === "custom" ? mode.value.background : "var(--rr-surface)",
  "--widget-ink": mode.value.theme === "custom" ? readableInterfaceThemeForeground(mode.value.background) : "var(--rr-heading)",
  "--widget-opacity": mode.value.opacity + "%",
  "--widget-radius": mode.value.radius + "px",
  "--widget-font": (fields.value.size || 15) + "px",
  "--widget-width": (fields.value.width || 320) + "px",
  textAlign: fields.value.align
}));
</script>

<template>
  <div ref="face" class="widget-face" :class="['face-' + pack.kind, { 'face-compact': compact }]" :style="style" aria-hidden="true">
    <template v-if="pack.kind === 'agent-overlay'">
      <v-icon icon="mdi-waveform" /><strong data-no-i18n>{{ title }}</strong>
      <span>3</span><i></i><v-icon icon="mdi-check" /><span>2</span><v-icon size="16" icon="mdi-chevron-down" />
    </template>
    <template v-else-if="pack.kind === 'agent-questions'">
      <small><v-icon icon="mdi-comment-question-outline" /> {{ t("Agent 待答") }}</small>
      <strong>{{ t("接下来先处理哪一项？") }}</strong>
      <div><b>{{ t("界面") }}</b><b>{{ t("文档") }}</b><v-icon icon="mdi-arrow-up-circle" /></div>
    </template>
    <template v-else-if="pack.kind === 'agent-completion'">
      <div class="ws-endpoint">
        <small v-if="!fields.private">{{ t("开发机") }}</small>
        <strong>{{ fields.private ? t("任务已完成") : t("首页布局评审") }}</strong>
      </div>
      <v-icon icon="mdi-check-circle" />
    </template>
    <template v-else-if="pack.kind === 'agent-delivery'">
      <div class="ws-endpoint">
        <small v-if="!fields.private">{{ t("开发机") }}</small>
        <strong>{{ fields.private ? t("发送方") : t("界面开发") }}</strong>
      </div>
      <v-icon icon="mdi-email-fast-outline" />
      <div class="ws-endpoint">
        <small v-if="!fields.private">{{ t("测试机") }}</small>
        <strong>{{ fields.private ? t("接收方") : t("回归测试") }}</strong>
      </div>
    </template>
    <template v-else>
      <small v-if="fields.title" data-no-i18n>{{ title }}</small>
      <template v-if="pack.kind === 'clock'">
        <strong data-no-i18n>{{ clock }}</strong>
        <span>{{ now.toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "long" }) }}</span>
      </template>
      <template v-else-if="pack.kind === 'countdown'">
        <strong>{{ difference }}</strong><span>{{ fields.date }}</span>
      </template>
      <template v-else-if="pack.kind === 'photo'">
        <img v-if="fields.photo" :src="fields.photo" alt="" />
        <v-icon v-else size="48" icon="mdi-image-outline" />
      </template>
      <p v-else data-no-i18n>{{ fields.text || t("写下想要记住的事…") }}</p>
    </template>
  </div>
</template>
