<script setup lang="ts">
import { computed } from "vue";
import type { AgentAdapterCardContext } from "../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import { useI18n } from "../../../../ribiwebgui/src/i18n";

const props = defineProps<{ context: AgentAdapterCardContext }>();
const { t } = useI18n();
const executable = computed(() =>
  props.context.scanState.agents.minimaxCode?.installCandidates?.find(candidate => candidate.path)?.path);
</script>

<template>
  <div v-if="executable" class="status-row compact-status-row">
    <span>{{ t('CLI 可执行路径') }}</span>
    <code class="text-break" data-no-i18n>{{ executable }}</code>
  </div>
</template>
