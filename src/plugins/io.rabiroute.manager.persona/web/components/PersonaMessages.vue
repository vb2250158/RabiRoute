<script setup lang="ts">
import { computed, defineAsyncComponent, onScopeDispose, shallowRef, watch } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import { registeredWebPages, onTrustedWebPageRegistrationChange } from "../../../../../ribiwebgui/src/pluginPages";
import { routesForPersona } from "../persona/personaMessageRoutes";

const routeConfigPageId = "route.adapters";
const page = shallowRef(registeredWebPages().find(item => item.routeId === routeConfigPageId));
onScopeDispose(onTrustedWebPageRegistrationChange(change => {
  if (change.registration.routeId !== routeConfigPageId) return;
  page.value = change.type === "registered" ? change.registration : undefined;
}));
const routeConfigPage = computed(() => page.value ? defineAsyncComponent(page.value.loader) : undefined);
const store = useGatewayStore();
const roles = useRoleStore();
const routes = computed(() => routesForPersona(store.gateways, roles.selectedRoleId, roles.sourceDeviceId));
const selected = computed(() => routes.value.length === 1 ? routes.value[0] : undefined);

void store.ensureRouteConfig();
watch([() => roles.selectedRoleId, () => roles.sourceDeviceId], () => store.discardEmptyRoleConnections());
watch([() => roles.ready, () => roles.selectedRoleId, () => roles.sourceDeviceId, () => store.loading, () => routes.value.length],
  ([ready, roleId, source, loading]) => {
    if (ready && !source && !loading && page.value) store.prepareRoleConnection(roleId);
  }, { immediate: true });
watch(page, current => {
  if (current && roles.ready && !roles.sourceDeviceId) store.prepareRoleConnection(roles.selectedRoleId);
});
onScopeDispose(() => store.discardEmptyRoleConnections());
</script>

<template>
  <section class="persona-messages">
    <component :is="routeConfigPage" v-if="selected && routeConfigPage" :key="selected.id" :connection-id="selected.id" embedded />
    <v-alert v-else-if="routes.length > 1" type="warning" variant="tonal">该角色有多条旧路由。请先合并旧配置，再编辑消息连接器。</v-alert>
    <v-alert v-else-if="!routeConfigPage" type="warning" variant="tonal">消息连接器暂不可用。</v-alert>
  </section>
</template>
