<script setup lang="ts">
import PersonalAccountCard from "../../../../ribiwebgui/src/messageEndpoints/PersonalAccountCard.vue";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
defineProps<{ context?: MessageEndpointCardContext }>();
</script>

<template>
  <PersonalAccountCard platform="xiaohongshu" :context="context" />
</template>
