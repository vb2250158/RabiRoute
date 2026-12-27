<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";

type PerformanceChartSeries = {
  id: string;
  name: string;
  color: string;
  values: Array<{ time: string; value: number }>;
};

const { t } = useI18n();
const props = defineProps<{
  title: string;
  eyebrow: string;
  unit: string;
  series: PerformanceChartSeries[];
}>();

const gridPatternId = `performance-grid-${Math.random().toString(36).slice(2)}`;

const width = 760;
const height = 220;
const padding = { left: 42, right: 18, top: 24, bottom: 30 };
const values = computed(() => props.series.flatMap(item => item.values.map(point => point.value)).filter(Number.isFinite));
const maximum = computed(() => values.value.length ? Math.max(...values.value) : 0);
const scaleMaximum = computed(() => Math.max(1, maximum.value));
const times = computed(() => props.series.flatMap(item => item.values.map(point => Date.parse(point.time))).filter(Number.isFinite));
const minimumTime = computed(() => times.value.length ? Math.min(...times.value) : Date.now() - 60_000);
const maximumTime = computed(() => times.value.length ? Math.max(...times.value) : Date.now());

function pathFor(series: PerformanceChartSeries): string {
  return series.values.map((point, index) => {
    return `${index ? "L" : "M"}${xFor(point).toFixed(1)},${yFor(point).toFixed(1)}`;
  }).join(" ");
}

function xFor(point: { time: string }): number {
  const innerWidth = width - padding.left - padding.right;
  const duration = maximumTime.value - minimumTime.value;
  if (duration <= 0) return padding.left + innerWidth / 2;
  return padding.left + ((Date.parse(point.time) - minimumTime.value) / duration) * innerWidth;
}

function yFor(point: { value: number }): number {
  const innerHeight = height - padding.top - padding.bottom;
  return padding.top + innerHeight - (Math.max(0, point.value) / scaleMaximum.value) * innerHeight;
}

function displayValue(value: number): string {
  if (props.unit === "MB") return `${value.toFixed(value >= 100 ? 0 : 1)} MB`;
  if (props.unit === "%") return `${value.toFixed(1)}%`;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ms`;
}
</script>

<template>
  <section class="perf-chart">
    <header>
      <div>
        <span>{{ eyebrow }}</span>
        <h3>{{ title }}</h3>
      </div>
      <strong v-if="values.length"><small>{{ t("峰值") }}</small> {{ displayValue(maximum) }}</strong>
    </header>
    <div v-if="values.length" class="perf-chart-canvas">
      <svg :viewBox="`0 0 ${width} ${height}`" role="img" :aria-label="title">
        <defs>
          <pattern :id="gridPatternId" width="38" height="38" patternUnits="userSpaceOnUse">
            <path d="M 38 0 L 0 0 0 38" fill="none" stroke="var(--rr-grid-line)" stroke-width="1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" :fill="`url(#${gridPatternId})`" />
        <line :x1="padding.left" :x2="padding.left" :y1="padding.top" :y2="height - padding.bottom" class="axis" />
        <line :x1="padding.left" :x2="width - padding.right" :y1="height - padding.bottom" :y2="height - padding.bottom" class="axis" />
        <path
          v-for="item in series"
          :key="`${item.id}-${pathFor(item)}`"
          :d="pathFor(item)"
          fill="none"
          :stroke="item.color"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round"
          pathLength="1"
          class="perf-chart-line"
        />
        <g v-for="item in series" :key="`points-${item.id}`">
          <circle
            v-for="point in item.values"
            :key="point.time"
            :cx="xFor(point)"
            :cy="yFor(point)"
            r="3.5"
            :fill="item.color"
            class="data-point"
          />
        </g>
      </svg>
    </div>
    <RrEmptyState v-else class="perf-chart-empty" compact icon="mdi-chart-timeline-variant" title="等待性能样本" />
    <footer>
      <span v-for="item in series" :key="item.id"><i :style="{ background: item.color }" />{{ item.name }}</span>
    </footer>
  </section>
</template>

<style scoped>
.perf-chart { --rr-chart-duration: calc(var(--rr-duration-slow) * 2); min-width: 0; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); padding: 16px; background: var(--rr-surface); color: var(--rr-text); }
.perf-chart header { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px 14px; flex-wrap:wrap; margin-bottom: 10px; }
.perf-chart header span { display:none; }
.perf-chart h3 { margin: 0; font-family: var(--rr-font-sans); font-size: 16px; font-weight: 600; }
.perf-chart header strong small { color:var(--rr-muted); font-weight:400; font-size:13px; }
.perf-chart header strong { color: var(--rr-accent-text); font-size: 14px; font-variant-numeric: tabular-nums; }
.perf-chart-canvas { overflow: hidden; border-radius: var(--rr-radius-l); background: var(--rr-subtle); }
.perf-chart svg { display:block; width:100%; height:auto; max-height:246px; aspect-ratio:760/220; }
.axis { stroke: var(--rr-border); stroke-width: 1; }
.data-point { stroke: var(--rr-surface); stroke-width: 2; animation: rr-chart-point var(--rr-duration-base) var(--rr-ease-out) both; }
.perf-chart-line { animation: rr-chart-draw var(--rr-chart-duration) var(--rr-ease-out) both; }
@keyframes rr-chart-draw { from { stroke-dasharray: 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1; stroke-dashoffset: 0; } }
@keyframes rr-chart-point { from { opacity: 0; } to { opacity: 1; } }
.perf-chart-empty { height: 220px; align-content: center; }
.perf-chart footer { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; color: var(--rr-muted); font-size: 13px; }
.perf-chart footer span { display: inline-flex; align-items: center; gap: 6px; }
.perf-chart footer i { width: 14px; height: 3px; border-radius: 999px; }
</style>
