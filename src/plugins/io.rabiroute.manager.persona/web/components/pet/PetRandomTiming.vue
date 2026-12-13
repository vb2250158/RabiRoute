<script setup lang="ts">
import { computed } from "vue";
import { petRandomRule } from "./petMotion";
import { usePetStudio } from "./petStudioContext";

const props = defineProps<{ zoneKey: string; allowRotate?: boolean }>();
const studio = usePetStudio();
const rule = computed(() => petRandomRule(studio.config.value, props.zoneKey));
const units = computed(() => [
  { title: "随机时间", value: "seconds" },
  { title: "随机动画次数", value: "loops" },
  ...(props.allowRotate ? [{ title: "每轮抽选", value: "rotate" }] : [])
]);
const byCount = computed(() => rule.value?.unit === "loops");
</script>

<template>
  <div v-if="rule" class="pet-timing">
    <div class="pet-timing__inputs">
      <v-autocomplete :model-value="rule.unit" :items="units" label="随机方式" density="compact" variant="outlined" hide-details
        @update:model-value="studio.setRandomUnit(zoneKey, $event)" />
      <template v-if="rule.unit !== 'rotate'">
        <v-number-input :model-value="rule.min" :label="byCount ? '最少次数' : '最短等待（秒）'" :min="byCount ? 1 : 5" :max="rule.max"
          density="compact" variant="outlined" hide-details @update:model-value="studio.setRandomBound(zoneKey, 'min', $event)" />
        <v-number-input :model-value="rule.max" :label="byCount ? '最多次数' : '最长等待（秒）'" :min="rule.min" :max="3600"
          density="compact" variant="outlined" hide-details @update:model-value="studio.setRandomBound(zoneKey, 'max', $event)" />
      </template>
    </div>
    <p class="pet-timing__text">
      <template v-if="!rule.enabled">随机播放已关闭。</template>
      <template v-else-if="rule.unit === 'rotate'">待机每轮播完时，从这些动作里随机选一个播放。</template>
      <template v-else-if="byCount">待机动画播完 <strong>{{ rule.min }}～{{ rule.max }} 次</strong>后，从这些动作里随机选一个播放。</template>
      <template v-else>待机 <strong>{{ rule.min }}～{{ rule.max }} 秒</strong>后，从这些动作里随机选一个播放。</template>
    </p>
  </div>
</template>

<style scoped>
.pet-timing { display: grid; gap: 8px; margin-top: 10px; }
.pet-timing__inputs { display: flex; flex-wrap: wrap; gap: 8px; }
.pet-timing__inputs > .v-input { flex: 1 1 150px; max-width: 220px; margin: 0; }
.pet-timing__text { margin: 0; color: var(--rr-text); font-size: 13px; line-height: 1.6; }
.pet-timing__text strong { color: var(--rr-heading); }
</style>
