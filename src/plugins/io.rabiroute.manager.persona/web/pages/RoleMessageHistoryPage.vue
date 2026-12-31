<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import PersonaMessageHistory from "../components/PersonaMessageHistory.vue";
import MessageServicesPage from "../../../../../ribiwebgui/src/messageServices/pages/MessageServicesPage.vue";
import { providePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";

const route = useRoute();
const { t } = useI18n();
const roleId = String(route.params.roleId || "");
const messageServices = computed(() => route.path.endsWith("/message-services"));
const service = providePersonaService(String(route.query.source || ""));
const version = ref(0);
const messageVersion = ref(0);
const catalogVersion = ref(0);
const captureVersion = ref(0);
const gatewayConnectionChange = ref<{ gatewayId: string }>();
const indexResult = ref<{ day: string; failed: boolean }>();
let events: EventSource | undefined;
let connected = false;
let routeConfigHash: string | undefined;
onMounted(() => {
  if (!roleId || messageServices.value) return;
  events = service.events("/api/events");
  events.addEventListener("ready", () => {
    if (connected) { version.value += 1; messageVersion.value += 1; catalogVersion.value += 1; captureVersion.value += 1; }
    connected = true;
  });
  events.addEventListener("role_catalog_changed", raw => {
    try {
      const data = JSON.parse((raw as MessageEvent).data);
      if (!data.roleId || data.roleId === roleId) catalogVersion.value += 1;
    } catch { /* Keep the current catalog for malformed events. */ }
  });
  events.addEventListener("plugin_catalog_changed", () => { catalogVersion.value += 1; });
  events.addEventListener("route_catalog_startup_changed", raw => {
    try {
      const { routeConfigHash: hash } = JSON.parse((raw as MessageEvent).data);
      if (typeof hash !== "string" || !hash || hash === routeConfigHash) return;
      routeConfigHash = hash;
      catalogVersion.value += 1;
    } catch { /* Keep the current catalog for malformed events. */ }
  });
  events.addEventListener("gateway_connection_changed", raw => {
    try {
      const { gatewayId } = JSON.parse((raw as MessageEvent).data);
      if (typeof gatewayId === "string" && gatewayId) gatewayConnectionChange.value = { gatewayId };
    } catch { /* Keep the current directory for malformed events. */ }
  });
  events.addEventListener("message_endpoint_history_changed", raw => {
    try {
      const data = JSON.parse((raw as MessageEvent).data);
      if (data.roleId === roleId) messageVersion.value += 1;
    } catch { /* Malformed invalidations do not alter the current conversation. */ }
  });
  events.addEventListener("all_day_recording", raw => {
    try {
      const data = JSON.parse((raw as MessageEvent).data);
      if (data.roleId !== roleId) return;
      if (typeof data.indexDay === "string") indexResult.value = { day: data.indexDay, failed: data.indexFailed === true };
      captureVersion.value += 1;
    } catch { /* Ignore malformed invalidations. */ }
  });
  events.addEventListener("persona_chat_history_changed", raw => {
    try {
      const data = JSON.parse((raw as MessageEvent).data);
      if (data.roleId === roleId) version.value += 1;
    } catch { /* Ignore malformed events; manual refresh remains available. */ }
  });
});
onBeforeUnmount(() => { events?.close(); });
</script>

<template>
  <MessageServicesPage v-if="messageServices" />
  <div v-else class="page-shell">
    <PersonaMessageHistory v-if="roleId" :key="roleId" :role-id="roleId" :version="version" :message-version="messageVersion"
      :catalog-version="catalogVersion" :capture-version="captureVersion" :gateway-connection-change="gatewayConnectionChange" :index-result="indexResult" />
    <v-alert v-else type="info" variant="tonal">{{ t('请选择或新建角色。') }}</v-alert>
  </div>
</template>

<style scoped>
.page-shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); height: var(--rr-content-height, calc(100dvh - 64px)); min-height: 0; padding-bottom: 16px; }
</style>
