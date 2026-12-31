<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { webPluginRecoverySnapshot } from "../pluginCatalogRecovery";
import { useRoute, useRouter } from "vue-router";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { alternateServiceLocation } from "../serviceNavigation";
import { isWebPageRouteActive } from "../pluginPages";
import { catalogRecovery, refreshWebPluginCatalog, webPluginPageLoading } from "../pluginModuleBootstrap";
import { useI18n } from "../i18n/index";

const route = useRoute();
const router = useRouter();
const refreshing = ref(false);
const { t } = useI18n();
const { recovering, denied } = catalogRecovery;
const loading = computed(() => refreshing.value || webPluginPageLoading(pluginCatalogStore.status.value));
const requestedPath = computed(() => {
  const value = typeof route.query.from === "string" ? route.query.from : "";
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/plugin-recovery") ? value : "/";
});

function recoveryTarget() {
  const requested = router.resolve(requestedPath.value);
  const alternate = alternateServiceLocation(requested, pluginCatalogStore.pages.value);
  const target = alternate ? router.resolve(alternate) : requested;
  const routeId = typeof target.meta.pluginRouteId === "string" ? target.meta.pluginRouteId : "";
  if (routeId && isWebPageRouteActive(pluginCatalogStore.pages.value, routeId)) return { target, routeId };
}

// An unchanged bundle can regain a page contribution without registering a second time.
// New registrations still use the router listener. A manual retry owns its own navigation.
watch(webPluginRecoverySnapshot, snapshot => {
  if (!snapshot?.retained.size || refreshing.value || denied.value || route.name !== "plugin-recovery"
    || pluginCatalogStore.status.value !== "ready" || pluginCatalogStore.lastRefreshError.value
    || pluginCatalogStore.currentCatalog() !== snapshot.presentation) return;
  const resolved = recoveryTarget();
  if (!resolved) return;
  const page = pluginCatalogStore.pages.value.pages.find(item => item.routeId === resolved.routeId);
  if (page && snapshot.retained.has(page.instanceId)) void router.replace(resolved.target.fullPath);
});

async function retry(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  const recoveryPath = route.fullPath;
  try {
    await refreshWebPluginCatalog();
    if (pluginCatalogStore.status.value !== "ready") return;
    if (route.fullPath !== recoveryPath) return;
    const resolved = recoveryTarget();
    if (resolved) await router.replace(resolved.target.fullPath);
  } finally {
    refreshing.value = false;
  }
}
</script>

<template>
  <div class="page-shell">
    <v-card class="app-card glass-card section-card plugin-recovery-card">
      <div v-if="loading && !recovering" role="status" aria-busy="true">
        <v-progress-linear indeterminate color="primary" />
        <h1 class="page-title">{{ t("页面已切换，正在加载内容") }}</h1>
      </div>
      <template v-else>
        <div role="status" aria-live="polite" aria-atomic="true">
          <h1 class="page-title">{{ t(recovering ? "正在恢复插件页面" : "插件页面暂不可用") }}</h1>
          <p v-if="recovering" class="page-subtitle">{{ t("正在自动重试。恢复后会打开你刚才访问的页面。") }}</p>
          <p v-else-if="denied" class="page-subtitle">{{ t("请检查登录状态和访问权限，然后重试。") }}</p>
          <p v-else-if="pluginCatalogStore.status.value === 'ready' && !pluginCatalogStore.lastRefreshError?.value" class="page-subtitle">{{ t("请先重试。如果仍然打不开，请在插件管理中检查启用状态。") }}</p>
          <p v-else class="page-subtitle">{{ t("暂时无法读取插件目录，请稍后重试。") }}</p>
        </div>
        <v-btn color="primary" prepend-icon="mdi-refresh" :loading="loading" :disabled="loading" @click="retry">
          {{ t(recovering ? "立即重试" : "重新读取插件目录") }}
        </v-btn>
      </template>
    </v-card>
  </div>
</template>

<style scoped>
.plugin-recovery-card {
  width: min(100%, 460px);
  margin: clamp(16px, 6vh, 56px) auto;
}
.plugin-recovery-card .page-subtitle {
  margin: 8px 0 20px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
</style>
