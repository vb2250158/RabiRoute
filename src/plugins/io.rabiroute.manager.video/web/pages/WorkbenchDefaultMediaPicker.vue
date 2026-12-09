<script setup lang="ts">
import { computed, ref, watchEffect } from "vue";
import ComputerModelPicker from "../../../../../ribiwebgui/src/components/ComputerModelPicker.vue";
import { cachedWorkbenchMediaTitle, refreshWorkbenchMediaPreview, restoreWorkbenchMediaPreview } from "./workbenchReadPreviews";

type PickerProps = InstanceType<typeof ComputerModelPicker>["$props"];
const props = defineProps<{
  label: string;
  deviceId: string;
  modelId?: string;
  computers: PickerProps["computers"];
  loadModels: PickerProps["loadModels"];
  choose: PickerProps["choose"];
}>();
const open = ref(false);
const received = ref(0);
watchEffect(() => {
  if (!open.value) return;
  for (const computer of props.computers.options) restoreWorkbenchMediaPreview(props.label, computer.value);
});
const modelLabel = computed(() => {
  void received.value;
  return cachedWorkbenchMediaTitle(props.label, props.deviceId, props.modelId) || props.modelId;
});
async function loadModels(deviceId: string, signal: AbortSignal) {
  try { return await refreshWorkbenchMediaPreview(props.label, deviceId, signal, props.loadModels); }
  finally { if (!signal.aborted) received.value++; }
}
</script>

<template>
  <ComputerModelPicker v-model:open="open" :label="label" :device-id="deviceId" :model-id="modelId"
    :model-label="modelLabel" :computers="computers" :load-models="loadModels" :choose="choose" />
</template>
