<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "../i18n/index";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { isWebPageRouteActive } from "../pluginPages";
import { webRenderersAt } from "../pluginRenderers";
import { roleMessageHistoryPath } from "../roleScopedNavigation";
import { routeScopedRuntimePath } from "../routeScopedNavigation";
import { useGatewayStore } from "../stores/gatewayStore";
import { useRoleStore } from "../stores/roleStore";

defineProps<{ activeTab: "runtime" | "calls" | "performance" | "messages" }>();
const router = useRouter();
const store = useGatewayStore();
const roles = useRoleStore();
const { t } = useI18n();
const hasPerformance = computed(() => webRenderersAt(pluginCatalogStore.statusRenderers.value, "diagnostics.performance").length > 0);
const hasMessages = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, "role.message-history"));

function selectTab(tab: unknown) {
  if (tab === "messages") {
    const source = roles.sourceDeviceId;
    void router.push({ path: roleMessageHistoryPath(roles.selectedRoleId), query: source ? { source } : {} });
    return;
  }
  if (tab === "runtime" || tab === "calls" || tab === "performance") {
    const routeKey = store.requestedRouteKey || (store.selectedGateway ? store.configNameFor(store.selectedGateway) : "");
    void router.push({ path: routeScopedRuntimePath(routeKey), query: tab === "runtime" ? {} : { tab } });
  }
}
</script>

<template>
  <v-tabs :model-value="activeTab" :aria-label="t('日志诊断')" color="primary" show-arrows @update:model-value="selectTab">
    <v-tab value="runtime">{{ t('运行日志') }}</v-tab>
    <v-tab value="calls">{{ t('调用记录') }}</v-tab>
    <v-tab v-if="hasPerformance" value="performance">{{ t('性能监控') }}</v-tab>
    <v-tab v-if="hasMessages" value="messages">{{ t('消息记录') }}</v-tab>
  </v-tabs>
</template>
