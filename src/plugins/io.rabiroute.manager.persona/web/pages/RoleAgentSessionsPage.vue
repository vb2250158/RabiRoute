<script setup lang="ts">
import { computed, defineAsyncComponent, onScopeDispose, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { isWebPageRouteActive, onTrustedWebPageRegistrationChange, registeredWebPages, retainMountedTrustedWebPage } from "../../../../../ribiwebgui/src/pluginPages";
import AgentAdapterCapabilitiesDialog from "../components/AgentAdapterCapabilitiesDialog.vue";
import AgentEndDirectory from "../components/AgentEndDirectory.vue";
import PersonaAgentSessions from "../components/PersonaAgentSessions.vue";
import { provideAgentSessionDrafts } from "../persona/agentWebChatDrafts";
import { providePersonaService } from "../persona/personaServiceClient";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const roleId = String(route.params.roleId || "");
providePersonaService(String(route.query.source || ""));
provideAgentSessionDrafts();

function configureAgent(type: string) {
  void router.push({
    path: `/roles/${encodeURIComponent(roleId)}/config`,
    query: { tab: "automation", hookAgent: type, source: route.query.source },
  });
}

const usageRouteId = "global.agent-usage";
const usagePage = shallowRef(registeredWebPages().find(item => item.routeId === usageRouteId));
onScopeDispose(onTrustedWebPageRegistrationChange(change => {
  if (change.registration.routeId === usageRouteId) {
    usagePage.value = change.type === "registered" ? change.registration : undefined;
  }
}));
const usageView = computed(() => {
  const page = usagePage.value;
  if (page && isWebPageRouteActive(pluginCatalogStore.pages.value, usageRouteId)) {
    return defineAsyncComponent(page.loader);
  }
});
const tab = computed(() => {
  const value = route.query.tab;
  return value === "usage" || value === "agents" ? value : "sessions";
});
function selectTab(value: unknown) {
  if ((value !== "sessions" && value !== "usage" && value !== "agents") || value === tab.value) return;
  void router.replace({ query: { ...route.query, tab: value === "sessions" ? undefined : value, agent: undefined } });
}
function selectAgent(agent: string | undefined) {
  if (tab.value === "agents") void router.replace({ query: { ...route.query, agent } });
}
watch([tab, usageView], ([active, view], _, onCleanup) => {
  if (active === "usage" && view) onCleanup(retainMountedTrustedWebPage(usageRouteId));
}, { immediate: true, flush: "post" });
</script>

<template>
  <div class="page-shell agent-services-page" :class="{ 'agent-services-page--sessions': tab === 'sessions' }">
    <div class="agent-services-toolbar">
      <v-tabs :model-value="tab" color="primary" :aria-label="t('Agent服务')" @update:model-value="selectTab">
        <v-tab id="agent-services-tab-sessions" value="sessions" aria-controls="agent-services-panel-sessions">{{ t('Agent 会话') }}</v-tab>
        <v-tab id="agent-services-tab-usage" value="usage" aria-controls="agent-services-panel-usage">{{ t('用量统计') }}</v-tab>
        <v-tab id="agent-services-tab-agents" value="agents" aria-controls="agent-services-panel-agents">{{ t('Agent端列表') }}</v-tab>
      </v-tabs>
      <AgentAdapterCapabilitiesDialog :can-configure="!!roleId" @configure="configureAgent" />
    </div>
    <section v-if="tab === 'sessions'" id="agent-services-panel-sessions" class="agent-services-panel" role="tabpanel" aria-labelledby="agent-services-tab-sessions">
      <PersonaAgentSessions v-if="roleId" :role-id="roleId" :active="true" />
      <v-alert v-else type="info" variant="tonal">{{ t('请选择或新建角色。') }}</v-alert>
    </section>
    <section v-else-if="tab === 'usage'" id="agent-services-panel-usage" class="agent-services-panel" role="tabpanel" aria-labelledby="agent-services-tab-usage">
      <component :is="usageView" v-if="usageView" embedded />
      <v-progress-linear v-else-if="pluginCatalogStore.status.value === 'loading'" indeterminate color="primary" />
      <v-alert v-else type="info" variant="tonal">{{ t('用量统计暂不可用。') }}</v-alert>
    </section>
    <section v-else id="agent-services-panel-agents" class="agent-services-panel" role="tabpanel" aria-labelledby="agent-services-tab-agents">
      <AgentEndDirectory :selected-agent="typeof route.query.agent === 'string' ? route.query.agent : undefined" @select-agent="selectAgent" />
    </section>
  </div>
</template>

<style scoped>
.agent-services-page {
  grid-template-columns: minmax(0, 1fr);
  padding-bottom: 16px;
}
.agent-services-page--sessions {
  grid-template-rows: auto minmax(0, 1fr);
  height: var(--rr-content-height, calc(100dvh - 64px));
  min-height: 0;
}
.agent-services-panel { min-width: 0; min-height: 0; }
.agent-services-toolbar {
  container: agent-toolbar / inline-size;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.agent-services-toolbar > .v-tabs { min-width: 0; }
@container agent-toolbar (max-width: 560px) {
  .agent-services-toolbar > .v-tabs { flex: 1 1 auto; }
  .agent-services-toolbar :deep(.v-slide-group__content) {
    flex: 1 1 100%;
    min-width: 0;
  }
  .agent-services-toolbar :deep(.v-tab) {
    flex: 1 1 auto;
    min-width: 0;
    padding-inline: 4px;
    font-size: .8125rem;
    letter-spacing: 0;
  }
  .agent-services-toolbar :deep(.v-btn__content) {
    white-space: normal;
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
}
</style>
