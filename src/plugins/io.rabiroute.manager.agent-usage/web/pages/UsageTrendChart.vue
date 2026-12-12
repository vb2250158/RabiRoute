<script setup lang="ts">
import { computed, ref } from "vue";
import { translateText as t, useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { uncachedInput, type Counts } from "../usage-client";

const props = defineProps<{ days: (Counts & { day: string })[]; selected: string }>();
const emit = defineEmits<{ select: [day: string] }>();
const { locale } = useI18n();

const metrics = [
  { id: "total", label: "总 Token", value: (day: Counts) => day.input + day.output },
  { id: "cached", label: "缓存输入", value: (day: Counts) => day.cached },
  { id: "uncached", label: "未命中缓存输入", value: uncachedInput },
  { id: "output", label: "输出 Token", value: (day: Counts) => day.output },
  { id: "requests", label: "请求", value: (day: Counts) => day.requests }
] as const;
type Metric = typeof metrics[number];
const metric = ref<Metric>(metrics[0]);
const pointerDay = ref("");
const focusDay = ref("");
const tickCount = 4;
const chartWidth = 1000;
const chartHeight = 180;

const axisStep = computed(() => {
  const max = Math.max(1, ...props.days.map(metric.value.value));
  const raw = max / tickCount;
  const power = 10 ** Math.floor(Math.log10(raw));
  const factor = [1, 2, 2.5, 5, 10].find(value => value >= raw / power) ?? 10;
  return Math.max(1, power * factor);
});
const ticks = computed(() => Array.from({ length: tickCount + 1 }, (_, index) => (tickCount - index) * axisStep.value));
const points = computed(() => props.days.map((item, index) => {
  const value = metric.value.value(item);
  return {
    day: item.day, value,
    x: chartWidth * (index + .5) / props.days.length,
    y: 4 + (chartHeight - 8) * (1 - value / ticks.value[0])
  };
}));
const path = computed(() => points.value.map(point => point.x + "," + point.y).join(" "));
const area = computed(() => {
  if (points.value.length < 2) return "";
  return points.value[0].x + "," + (chartHeight - 4) + " " + path.value + " " +
    points.value.at(-1)!.x + "," + (chartHeight - 4);
});
const highlighted = computed(() => points.value.find(point => point.day === (pointerDay.value || focusDay.value || props.selected)));
const labelInterval = computed(() => Math.ceil(props.days.length / 10));
const grid = computed(() => "repeat(" + props.days.length + ", minmax(" + (props.days.length > 14 ? 25 : 20) + "px, 1fr))");
const exact = (value: number) => new Intl.NumberFormat(locale.value).format(value);
const compact = (value: number) => new Intl.NumberFormat(locale.value, { notation: "compact", maximumFractionDigits: 1 }).format(value);
</script>

<template>
  <div class="usage-trend-chart">
    <div class="trend-controls">
      <div class="trend-metrics" role="group" :aria-label="t('每日用量')">
        <v-btn v-for="option in metrics" :key="option.id" size="small"
          :variant="metric.id === option.id ? 'tonal' : 'text'" :color="metric.id === option.id ? 'primary' : undefined"
          :aria-pressed="metric.id === option.id" @click="metric = option">{{ t(option.label) }}</v-btn>
      </div>
      <output class="trend-reading" aria-live="polite" v-if="highlighted">
        {{ highlighted.day }} · {{ t(metric.label) }} {{ exact(highlighted.value) }}
      </output>
    </div>
    <div class="trend-scroll">
      <div class="trend-grid" :style="days.length > 14 ? { minWidth: (days.length * 25 + 64) + 'px' } : undefined">
        <div class="trend-axis" aria-hidden="true">
          <span v-for="tick in ticks" :key="tick">{{ compact(tick) }}</span>
        </div>
        <div class="trend-plot">
          <svg class="trend-svg" :viewBox="'0 0 ' + chartWidth + ' ' + chartHeight" preserveAspectRatio="none" aria-hidden="true">
            <line v-for="(_, index) in ticks" :key="index" class="trend-rule" x1="0" :x2="chartWidth"
              :y1="4 + (chartHeight - 8) * index / tickCount" :y2="4 + (chartHeight - 8) * index / tickCount" />
            <polygon v-if="area" :key="`fill-${area}`" :points="area" class="trend-fill" />
            <polyline v-if="points.length > 1" :key="`line-${path}`" :points="path" class="trend-line" pathLength="1" />
            <line v-if="highlighted" class="trend-guide" :x1="highlighted.x" :x2="highlighted.x" y1="0" :y2="chartHeight" />
          </svg>
          <div class="trend-days" :style="{ gridTemplateColumns: grid }" @pointerleave="pointerDay = ''">
            <button v-for="(point, index) in points" :key="point.day" type="button" class="chart-day"
              :aria-pressed="selected === point.day" :aria-label="point.day + ' · ' + t(metric.label) + ' ' + exact(point.value)"
              @pointerenter="pointerDay = point.day" @focus="focusDay = point.day" @blur="focusDay = ''"
              @click="emit('select', point.day)">
              <span class="trend-point-space">
                <i v-if="points.length === 1 || highlighted?.day === point.day" class="trend-point" :style="{ top: (100 * point.y / chartHeight) + '%' }"></i>
              </span>
              <span class="trend-day-label" aria-hidden="true">
                {{ index % labelInterval === 0 || index === points.length - 1 ? point.day.slice(5) : '' }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.usage-trend-chart { --usage-trend-height: 180px; --rr-trend-duration: calc(var(--rr-duration-slow) * 2); display: grid; gap: 10px; margin-top: 10px; }
.trend-controls { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 10px; min-height: 30px; }
.trend-metrics { display: flex; flex-wrap: wrap; gap: 3px; }
.trend-reading, .trend-axis, .trend-day-label { color: var(--rr-muted); font-size: var(--rr-text-xs); font-variant-numeric: tabular-nums; }
.trend-scroll { overflow-x: auto; }
.trend-grid { display: grid; grid-template-columns: auto minmax(min-content, 1fr); gap: 8px; }
.trend-axis { height: var(--usage-trend-height); display: flex; flex-direction: column; justify-content: space-between; text-align: end; }
.trend-plot { position: relative; min-width: 0; }
.trend-svg { position: absolute; inset: 0 0 auto; width: 100%; height: var(--usage-trend-height); pointer-events: none; }
.trend-rule, .trend-guide { stroke: var(--rr-border); vector-effect: non-scaling-stroke; }
.trend-guide { stroke: var(--rr-muted); stroke-dasharray: 4 4; }
.trend-line { fill: none; stroke: var(--rr-accent-strong); stroke-width: 2.3; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; animation: rr-trend-draw var(--rr-trend-duration) var(--rr-ease-out) both; }
.trend-fill { fill: var(--rr-accent-strong); opacity: .12; animation: rr-trend-fill var(--rr-duration-base) var(--rr-ease-out) both; }
@keyframes rr-trend-draw { from { stroke-dasharray: 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1; stroke-dashoffset: 0; } }
@keyframes rr-trend-fill { from { opacity: 0; } to { opacity: .12; } }
.trend-days { position: relative; display: grid; }
.chart-day { min-width: 0; display: grid; grid-template-rows: var(--usage-trend-height) auto; padding: 0; }
.chart-day:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: -2px; border-radius: var(--rr-radius-s); }
.chart-day[aria-pressed="true"] .trend-day-label { color: var(--rr-accent-text); font-weight: var(--rr-weight-strong); }
.trend-point-space { position: relative; }
.trend-point { position: absolute; left: 50%; width: 9px; height: 9px; translate: -50% -50%; border: 2px solid var(--rr-surface);
  border-radius: 50%; background: var(--rr-accent-strong); box-shadow: 0 0 0 1px var(--rr-accent-strong); }
.trend-day-label { white-space: nowrap; padding-top: 4px; }
</style>
