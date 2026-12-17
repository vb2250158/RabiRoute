<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ kind?: "phone" | "display" | "glasses" | "computer"; icon: string; node?: boolean }>();
const mobile = computed(() => props.kind === "phone" || props.kind === "display");
const studio = computed(() => !mobile.value && props.icon === "mdi-apple");
const indigo = computed(() => !studio.value && ((props.node && props.icon !== "mdi-linux") || props.kind === "glasses"));
</script>

<template>
  <svg class="device-art" aria-hidden="true" viewBox="0 0 340 135" preserveAspectRatio="xMidYMid slice"
    :class="{ 'device-art--studio': studio, 'device-art--indigo': indigo }">
    <rect width="340" height="135" fill="var(--art-sky)" />
    <g v-if="studio">
      <circle cx="220" cy="50" r="33" fill="var(--rr-warning-surface)" />
      <path d="M0 75 50 58 78 66 135 45 221 88 280 62 340 71V135H0Z" fill="var(--art-far)" />
      <path d="M0 90 58 77 96 96 145 77 224 100 299 81 340 82V135H0Z" fill="var(--art-mid)" />
      <path d="M0 87 91 112 194 92 278 123 340 109V135H0Z" fill="var(--art-near)" />
    </g>
    <g v-else-if="indigo">
      <path d="M0 119Q60 -22 182 65T340 14V135H0Z" fill="var(--art-far)" />
      <path d="M0 95Q140 0 195 95T340 45V135H0Z" fill="var(--art-mid)" />
      <path d="M0 105Q87 47 206 120T340 56V135H0Z" fill="var(--art-near)" />
    </g>
    <g v-else>
      <path d="M0 130Q65 6 188 54T340 0V135H0Z" fill="var(--art-far)" />
      <path d="M13 135Q56 25 178 63T340 13V135Z" fill="var(--art-mid)" />
      <path d="M50 135Q135 20 230 79T340 48V135Z" fill="var(--art-near)" />
    </g>
    <g v-if="mobile">
      <rect x="143" y="7" width="57" height="121" rx="10" fill="var(--art-terminal)" />
      <rect x="146" y="10" width="51" height="115" rx="8" fill="var(--rr-accent-surface)" />
      <rect x="163" y="11" width="17" height="4" rx="2" fill="var(--art-terminal)" />
      <circle cx="171" cy="45" r="15" fill="var(--art-mint)" />
      <path d="M151 97Q160 67 170 86T193 68V115H151Z" fill="var(--art-far)" />
    </g>
    <g v-else-if="kind === 'glasses'" stroke="var(--art-terminal)" stroke-width="6" stroke-linejoin="round">
      <path d="M85 50 108 33H142 M255 50 232 33H198 M159 59Q170 53 181 59" fill="none" />
      <g fill="var(--rr-info-surface)">
        <path d="M85 50Q124 44 159 52L156 75Q151 94 125 94H115Q94 94 89 72Z" />
        <path d="M255 50Q216 44 181 52L184 75Q189 94 215 94H225Q246 94 251 72Z" />
      </g>
      <path d="m110 71 9-10m-1 18 17-18m67 10 9-10m-1 18 17-18" stroke="var(--art-mint)" stroke-width="3" stroke-linecap="round" />
    </g>
    <g v-else>
      <g v-if="studio">
        <rect x="112" y="23" width="119" height="86" rx="5" fill="var(--rr-surface)" />
        <rect x="116" y="33" width="28" height="73" rx="3" fill="var(--rr-subtle)" />
        <circle cx="181" cy="60" r="16" fill="var(--art-far)" />
        <path d="M155 92Q166 57 182 79T218 57V92Z" fill="var(--art-violet)" />
      </g>
      <g v-else>
        <rect x="96" y="22" width="154" height="87" rx="5" fill="var(--art-terminal)" />
        <rect x="98" y="33" width="30" height="74" fill="var(--art-sky)" opacity=".09" />
        <rect v-for="(w, i) in [14, 51, 22, 59, 30, 67, 38, 75, 46]" :key="i"
          :x="138 + (i % 3) * 4" :y="47 + i * 6" :width="w" height="2" rx="1"
          :fill="['var(--art-sky)', 'var(--art-mint)', 'var(--art-coral)'][i % 3]" />
      </g>
      <circle cx="119" cy="28" r="2" fill="var(--art-coral)" />
      <circle cx="125" cy="28" r="2" fill="var(--rr-warning-border)" />
      <circle cx="131" cy="28" r="2" fill="var(--art-mint)" />
    </g>
  </svg>
</template>

<style scoped>
.device-art {
  --art-sky: color-mix(in srgb, var(--rr-accent-border), var(--rr-info-border) 38%);
  --art-far: color-mix(in srgb, var(--rr-info-text), var(--rr-info-border) 32%);
  --art-mid: color-mix(in srgb, var(--rr-heading), var(--art-far) 66%);
  --art-near: color-mix(in srgb, var(--rr-heading), var(--art-far) 36%);
  --art-terminal: color-mix(in srgb, var(--rr-text), var(--rr-heading) 54%);
  --art-mint: color-mix(in srgb, var(--rr-accent), var(--rr-success-border) 57%);
  --art-coral: color-mix(in srgb, var(--rr-illustration-peach), var(--rr-illustration-sun) 34%);
  --art-violet: color-mix(in oklch, var(--rr-info-text), var(--rr-error-text) 38%);
  width: 100%;
  height: 100%;
  display: block;
}
.device-art--studio {
  --art-sky: color-mix(in srgb, var(--art-coral), var(--rr-warning-surface) 58%);
  --art-far: color-mix(in srgb, var(--art-coral), var(--rr-error-text) 30%);
  --art-mid: color-mix(in srgb, var(--art-far), var(--art-near) 55%);
  --art-near: color-mix(in srgb, var(--art-violet), var(--rr-error-text) 40%);
}
.device-art--indigo {
  --art-sky: color-mix(in srgb, var(--rr-info-border), var(--art-violet) 30%);
  --art-far: color-mix(in srgb, var(--art-violet), var(--rr-info-surface) 28%);
  --art-mid: var(--art-violet);
  --art-near: color-mix(in srgb, var(--rr-heading), var(--art-violet) 54%);
}
</style>
