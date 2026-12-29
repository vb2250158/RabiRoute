<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { pluginCatalogStore } from "../pluginCatalogStore";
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

async function retry(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  const recoveryPath = route.fullPath;
  try {
    await refreshWebPluginCatalog();
    if (pluginCatalogStore.status.value !== "ready") return;
    if (route.fullPath !== recoveryPath) return;
    const target = router.resolve(requestedPath.value);
    const routeId = typeof target.meta.pluginRouteId === "string" ? target.meta.pluginRouteId : "";
    if (routeId && isWebPageRouteActive(pluginCatalogStore.pages.value, routeId)) {
      await router.replace(target.fullPath);
    }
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
          <p v-else-if="pluginCatalogStore.status.value === 'ready' && !pluginCatalogStore.lastRefreshError?.value" class="page-subtitle">{{ t("请确认对应的插件已启用，然后重试。") }}</p>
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
