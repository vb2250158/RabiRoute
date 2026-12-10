<script setup lang="ts">
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import PersonaAgentSessions from "../components/PersonaAgentSessions.vue";
import { providePersonaService } from "../persona/personaServiceClient";

const route = useRoute();
const { t } = useI18n();
const roleId = String(route.params.roleId || "");
providePersonaService(String(route.query.source || ""));
</script>

<template>
  <div class="page-shell">
    <PersonaAgentSessions v-if="roleId" :role-id="roleId" :active="true" />
    <v-alert v-else type="info" variant="tonal">{{ t('请选择或新建角色。') }}</v-alert>
  </div>
</template>

<style scoped>
.page-shell {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  height: var(--rr-content-height, calc(100dvh - 64px));
  min-height: 0;
  padding-bottom: 16px;
}
</style>
