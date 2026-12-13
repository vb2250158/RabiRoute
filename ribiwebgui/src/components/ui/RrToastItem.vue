<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../../i18n/index";
import RrSuccessCheck from "./RrSuccessCheck.vue";
import type { RrToast } from "./toast";

const props = defineProps<{ toast: RrToast }>();
const emit = defineEmits<{ dismiss: [id: number] }>();
const { t } = useI18n();

const icons: Record<Exclude<RrToast["kind"], "success">, string> = {
  info: "mdi-information-outline",
  warning: "mdi-alert-outline",
  error: "mdi-alert-circle-outline",
  progress: "mdi-progress-clock"
};
const icon = computed(() => (props.toast.kind === "success" ? "" : icons[props.toast.kind]));
const paused = ref(false);
let timer = 0;
let remaining = props.toast.timeout;
let startedAt = 0;

function start(): void {
  if (props.toast.timeout <= 0) return;
  startedAt = Date.now();
  timer = window.setTimeout(() => emit("dismiss", props.toast.id), remaining);
}

function pause(): void {
  if (props.toast.timeout <= 0 || paused.value) return;
  paused.value = true;
  window.clearTimeout(timer);
  remaining = Math.max(0, remaining - (Date.now() - startedAt));
}

function resume(): void {
  if (!paused.value) return;
  paused.value = false;
  start();
}

onMounted(start);
onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
  <div class="rr-toast" :class="['rr-toast--' + toast.kind, { 'rr-toast--paused': paused }]" role="status" @pointerenter="pause" @pointerleave="resume" @focusin="pause" @focusout="resume">
    <RrSuccessCheck v-if="toast.kind === 'success'" class="rr-toast__icon" />
    <v-icon v-else :icon="icon" class="rr-toast__icon" aria-hidden="true" />
    <span class="rr-toast__message">{{ t(toast.message) }}</span>
    <button type="button" class="rr-toast__close" :aria-label="t('关闭')" @click="emit('dismiss', toast.id)">
      <v-icon icon="mdi-close" aria-hidden="true" />
    </button>
    <span v-if="toast.timeout > 0" class="rr-toast__progress" :style="{ animationDuration: toast.timeout + 'ms' }" aria-hidden="true" />
  </div>
</template>
