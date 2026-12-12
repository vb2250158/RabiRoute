<script setup lang="ts">
import PersonaChatHistory from "../../../io.rabiroute.manager.persona/web/components/PersonaChatHistory.vue";
import { providePersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";

const props = defineProps<{ roleId: string; source: string; title: string }>();
providePersonaService(props.source);
</script>

<template>
  <PersonaChatHistory :role-id="roleId" :title="title" :version="0" conversation />
</template>
