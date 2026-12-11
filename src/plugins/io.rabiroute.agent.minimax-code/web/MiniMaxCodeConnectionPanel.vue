<script setup lang="ts">
import { useRoute } from "vue-router";
import type { AgentAdapterCardContext } from "../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import MiniMaxCodeCard from "./MiniMaxCodeCard.vue";

defineProps<{ context: AgentAdapterCardContext }>();
const route = useRoute();
</script>

<template>
  <MiniMaxCodeCard v-if="route.path.startsWith('/roles/') && route.query.tab === 'messages'" :context="context" />
</template>
