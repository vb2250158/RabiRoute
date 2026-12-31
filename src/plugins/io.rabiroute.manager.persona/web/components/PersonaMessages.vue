<script setup lang="ts">
import { computed, defineAsyncComponent, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import { registeredWebPages, onTrustedWebPageRegistrationChange } from "../../../../../ribiwebgui/src/pluginPages";
import { routesForPersona } from "../persona/personaMessageRoutes";
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import MessageEndpointEditor from "../../../../../ribiwebgui/src/messageServices/components/MessageEndpointEditor.vue";

const props = defineProps<{ primaryOnly?: boolean; endpoint?: string }>();
const route = useRoute();
const { t } = useI18n();
const endpointEditor = ref<InstanceType<typeof MessageEndpointEditor>>();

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
const roleRoutes = computed(() => routes.value.filter(item => !item.messageServiceConnection));
const selected = computed(() => roleRoutes.value.length === 1 ? roleRoutes.value[0] : undefined);
const linkOpen = ref(false), linkChoice = ref(''), linkError = ref('');
const canManageEndpoints = computed(() => !props.primaryOnly && !roles.sourceDeviceId && Boolean(roles.selectedRoleId));
// Creating an instance belongs to Message services; a role only links one that
// already exists, so both directions stay independent.
const canCreateInMessageServices = computed(() => canManageEndpoints.value && endpointEditor.value?.available !== false);
const linkOptions = computed(() => store.gateways
  .filter(item => store.isSavedGateway(item.id) && !item.agentRoleId && !item.agentRoleDeviceId && store.gatewayAdapterTypes(item).length)
  .map(item => ({ title: item.name || item.configName || item.id, value: item.id, subtitle: store.gatewayAdapterTypes(item).join(" · ") })));
const linked = computed(() => routes.value.filter(item => item.messageServiceConnection && store.isSavedGateway(item.id)));
function openLink(routeId = '') {
  linkChoice.value = routeId;
  linkError.value = '';
  linkOpen.value = true;
}
async function linkEndpoint() {
  linkError.value = '';
  try {
    await store.associateMessageEndpoint(linkChoice.value, roles.selectedRoleId);
    linkOpen.value = false;
    linkChoice.value = '';
  } catch (cause) { linkError.value = cause instanceof Error ? cause.message : String(cause); }
}

void store.ensureRouteConfig();
watch([() => roles.selectedRoleId, () => roles.sourceDeviceId], () => store.discardEmptyRoleConnections());
watch([() => roles.ready, () => roles.selectedRoleId, () => roles.sourceDeviceId, () => store.loading, () => routes.value.length],
  ([ready, roleId, source, loading]) => {
    if (!props.primaryOnly && ready && !source && !loading && page.value) store.prepareRoleConnection(roleId);
  }, { immediate: true });
watch(page, current => {
  if (!props.primaryOnly && current && roles.ready && !roles.sourceDeviceId) store.prepareRoleConnection(roles.selectedRoleId);
});
onScopeDispose(() => store.discardEmptyRoleConnections());
</script>

<template>
  <section :class="{ 'persona-messages': !primaryOnly }">
    <component :is="routeConfigPage" v-if="selected && routeConfigPage" :key="selected.id"
      :connection-id="selected.id" :role-section="primaryOnly ? 'primary' : 'messages'" :message-endpoint="endpoint"
      :external-message-endpoint-creation="canManageEndpoints" embedded>
      <template v-if="canManageEndpoints" #message-endpoint-actions>
        <v-btn variant="tonal" size="small" prepend-icon="mdi-link-plus" @click="openLink()">{{ t('关联消息端') }}</v-btn>
      </template>
      <template v-if="linked.length" #message-endpoint-links>
        <div class="message-linked">
          <v-chip v-for="item in linked" :key="item.id">{{ item.name || item.configName || item.id }}</v-chip>
        </div>
      </template>
    </component>
    <v-alert v-else-if="roleRoutes.length > 1" type="warning" variant="tonal" density="compact">该角色有多条旧路由。请先合并旧配置，再编辑消息连接器。</v-alert>
    <v-alert v-else-if="!routeConfigPage" type="warning" variant="tonal" density="compact">消息连接器暂不可用。</v-alert>
    <v-btn v-else-if="primaryOnly && !store.loading" variant="tonal" size="small" :to="{ query: { ...route.query, tab: 'messages' } }">前往消息连接器添加 Agent</v-btn>
    <template v-if="canManageEndpoints">
      <MessageEndpointEditor :key="roles.selectedRoleId" ref="endpointEditor" @saved="openLink" />
      <div v-if="!selected || !routeConfigPage" class="message-linked px-4 pb-4">
        <v-btn variant="tonal" size="small" prepend-icon="mdi-link-plus" @click="openLink()">{{ t('关联消息端') }}</v-btn>
        <v-chip v-for="item in linked" :key="item.id">{{ item.name || item.configName || item.id }}</v-chip>
      </div>
      <div v-if="canCreateInMessageServices" class="message-link-help">
        <p class="text-caption text-medium-emphasis mb-0">{{ t('新的消息端在「消息服务」中添加，添加后回到这里关联角色。') }}</p>
        <v-btn variant="text" size="small" prepend-icon="mdi-open-in-new" :to="{ path: '/message-services' }">{{ t('前往消息服务') }}</v-btn>
      </div>
      <v-dialog v-model="linkOpen" max-width="520" :aria-label="t('关联消息端')" :persistent="store.saving">
        <v-card class="app-card message-link-card" :title="t('关联消息端')" prepend-icon="mdi-link-variant">
          <v-card-text>
            <v-autocomplete v-model="linkChoice" :items="linkOptions" :label="t('本机已添加的消息端')"
              :no-data-text="t('暂无可关联的消息端')" variant="outlined" hide-details />
            <p v-if="linkError" class="text-error mt-2" role="alert">{{ linkError }}</p>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn variant="text" :disabled="store.saving" @click="linkOpen = false">{{ t('取消') }}</v-btn>
            <v-btn variant="tonal" color="secondary" :disabled="!linkChoice" :loading="store.saving" @click="linkEndpoint">{{ t('关联') }}</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
    </template>
  </section>
</template>

<style scoped>
.message-linked { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
.message-linked :deep(.v-chip__content) { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.message-link-help {
  display:flex; align-items:center; flex-wrap:wrap; gap:6px 16px; margin:12px 16px; padding:12px 14px;
  border-radius:var(--rr-radius-m); background:var(--rr-subtle);
}
.message-link-help p { flex:1 1 220px; }
.message-link-help .v-btn, .message-link-card :deep(.v-card-item__prepend) { color:var(--rr-accent-text); }
</style>
