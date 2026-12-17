<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import type { ComputerControlClient } from "./computerControlClient";
import type { ComputerTarget } from "./computerControlPresentation";
import { computerTargetKey } from "./computerControlPresentation";
import ComputerControlFiles from "./ComputerControlFiles.vue";

const props = defineProps<{ target: ComputerTarget; client: ComputerControlClient; disabled: boolean }>();
const { t } = useI18n();
const open = ref(false);
const busy = ref(false);
const visited = ref(false);
const identity = computed(() => computerTargetKey(props.target));

// A refresh can reassign the same display row. Never carry a selected file across targets.
watch(identity, () => { open.value = false; visited.value = false; busy.value = false; }, { flush: "sync" });
function showFiles() {
  if (props.disabled && !visited.value) return;
  visited.value = true;
  open.value = true;
}
</script>

<template>
  <v-btn class="device-card-file" prepend-icon="mdi-folder-outline" variant="outlined"
    :aria-label="t('文件') + ' · ' + target.name" :disabled="disabled && !visited" @click="showFiles">
    {{ t('文件') }}
  </v-btn>
  <v-dialog v-if="visited" v-model="open" eager max-width="540" :aria-label="t('文件传输') + ' · ' + target.name">
    <v-card>
      <v-card-title class="device-file-title">
        <v-icon icon="mdi-folder-outline" color="primary" size="22" />
        <span>{{ t('文件传输') }}</span>
        <v-spacer />
        <v-btn size="small" icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="open = false" />
      </v-card-title>
      <v-card-subtitle class="text-wrap" data-no-i18n>{{ target.name }}</v-card-subtitle>
      <v-card-text>
        <v-alert v-if="disabled" type="warning" variant="tonal" density="compact">{{ t('此电脑当前无法传输文件。') }}</v-alert>
        <ComputerControlFiles :key="identity" :disabled="disabled"
          :call="(body: Record<string, unknown>, signal?: AbortSignal) => client.action(target, body, signal)"
          @busy="busy = $event" />
        <p v-if="busy" class="device-file-hint" role="status">{{ t('关闭弹窗后传输会继续，请保留设备列表页面。') }}</p>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.device-file-title { display: flex; align-items: center; gap: 10px; }
.device-file-hint { color: var(--rr-muted); font-size: .84rem; }
</style>
