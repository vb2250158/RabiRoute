<script setup lang="ts">
import { computed, provide, defineAsyncComponent, onActivated, onDeactivated, onMounted, onScopeDispose, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "../i18n/index";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { isWebPageRouteActive, onTrustedWebPageRegistrationChange, registeredWebPages, retainMountedTrustedWebPage } from "../pluginPages";
import AgentAdapterCapabilitiesDialog from "./components/AgentAdapterCapabilitiesDialog.vue";
import AgentEndDirectory from "./components/AgentEndDirectory.vue";
import AgentSessions from "./components/AgentSessions.vue";
import SharedAgentSessions from "./components/SharedAgentSessions.vue";
import { sharedDirectoryKey, useSharedDirectory } from "./state/sharedAgentWorkspaces";
import { provideAgentSessionDrafts } from "./state/agentWebChatDrafts";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const roleId = String(route.params.roleId || "");
const sourceDeviceId = String(route.query.source || "");
provideAgentSessionDrafts();

const topbar = shallowRef<HTMLElement | null>(null);
function attachToolbar() {
  topbar.value = document.getElementById("page-topbar-controls");
}
onMounted(attachToolbar);
onActivated(attachToolbar);
onDeactivated(() => { topbar.value = null; });

const canConfigure = computed(() => !!roleId && route.params.roleId === roleId
  && String(route.query.source || "") === sourceDeviceId && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.persona"));
function configureAgent(type: string) {
  if (!canConfigure.value) return;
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
  return value === "usage" || value === "agents" || value === "shared" ? value : "sessions";
});
const visible = shallowRef(true);
onActivated(() => { visible.value = true; });
onDeactivated(() => { visible.value = false; });
provide(sharedDirectoryKey, useSharedDirectory(() => visible.value && (tab.value === "sessions" || tab.value === "shared")));
function selectTab(value: unknown) {
  if ((value !== "sessions" && value !== "usage" && value !== "agents" && value !== "shared") || value === tab.value) return;
  void router.replace({ query: { ...route.query, tab: value === "sessions" ? undefined : value, agent: undefined, sharedThread: undefined, thread: undefined, sessionSource: undefined } });
}
function selectAgent(agent: string | undefined) {
  if (tab.value === "agents") void router.replace({ query: { ...route.query, agent } });
}
watch([tab, usageView], ([active, view], _, onCleanup) => {
  if (active === "usage" && view) onCleanup(retainMountedTrustedWebPage(usageRouteId));
}, { immediate: true, flush: "post" });
</script>

<template>
  <div class="page-shell agent-services-page" :class="{ 'agent-services-page--sessions': tab === 'sessions' || tab === 'shared' }">
    <Teleport :to="topbar || 'body'" :disabled="!topbar">
      <div class="agent-services-toolbar">
        <v-tabs :model-value="tab" color="primary" density="compact" :aria-label="t('Agent服务')" @update:model-value="selectTab">
          <v-tab id="agent-services-tab-sessions" value="sessions" aria-controls="agent-services-panel-sessions">{{ t('Agent 会话') }}</v-tab>
          <v-tab id="agent-services-tab-shared" value="shared" aria-controls="agent-services-panel-shared">{{ t('共享工作区') }}</v-tab>
          <v-tab id="agent-services-tab-usage" value="usage" aria-controls="agent-services-panel-usage">{{ t('用量统计') }}</v-tab>
          <v-tab id="agent-services-tab-agents" value="agents" aria-controls="agent-services-panel-agents">{{ t('Agent端列表') }}</v-tab>
        </v-tabs>
        <AgentAdapterCapabilitiesDialog :can-configure="canConfigure" @configure="configureAgent" />
      </div>
    </Teleport>
    <section v-if="tab === 'sessions'" id="agent-services-panel-sessions" class="agent-services-panel" role="tabpanel" aria-labelledby="agent-services-tab-sessions">
      <AgentSessions :role-id="roleId" :source-device-id="sourceDeviceId" :active="true" />
    </section>
    <section v-else-if="tab === 'shared'" id="agent-services-panel-shared" class="agent-services-panel" role="tabpanel" aria-labelledby="agent-services-tab-shared">
      <SharedAgentSessions />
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
.page-shell.agent-services-page--sessions {
  grid-template-rows: auto minmax(0, 1fr);
  gap: 0;
  padding-block: 0 8px;
  height: var(--rr-content-height, calc(100dvh - 64px));
  min-height: 0;
}
.agent-services-page--sessions .agent-services-panel { grid-row: 2; }
/* Let the shell measure the header, including a second row on small screens. */
:global(.shell-main:has(.agent-services-page--sessions)) { --rr-page-gutter: clamp(15px, 1.3vw, 24px); }
:global(.page-bar:has(.agent-services-toolbar)) { padding-block: 8px; }
:global(.page-bar:has(.agent-services-toolbar) .page-bar-title) { font-size: 19px; }
:global(.page-bar:has(.agent-services-toolbar) .page-bar-heading) { max-width: 24%; }
:global(.shell-main > div:has(> .page-bar .agent-services-toolbar)) { container: agent-header / inline-size; }
@container agent-header (max-width: 860px) {
  :global(.page-bar:has(.agent-services-toolbar)) { padding-block: 4px; row-gap: 0; }
  :global(.page-bar:has(.agent-services-toolbar) .page-bar-heading) { max-width: 48%; }
  :global(.topbar-page-controls:has(.agent-services-toolbar)) { order: 1; flex-basis: 100%; }
}
.agent-services-panel { min-width: 0; min-height: 0; }
.agent-services-toolbar {
  container: agent-toolbar / inline-size;
  display: flex;
  width: 100%;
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
