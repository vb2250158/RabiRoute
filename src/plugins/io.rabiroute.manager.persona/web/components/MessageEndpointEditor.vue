<script setup lang="ts">
import { computed, defineAsyncComponent, onScopeDispose, ref, shallowRef } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { messageEndpointCatalog, type MessageEndpointCatalogEntry } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import MessageEndpointPicker from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointPicker.vue';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { onTrustedWebPageRegistrationChange, registeredWebPages } from '../../../../../ribiwebgui/src/pluginPages';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';

const store = useGatewayStore();
const { t } = useI18n();
const catalog = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));
const configPage = shallowRef(registeredWebPages().find(item => item.routeId === 'route.adapters'));
onScopeDispose(onTrustedWebPageRegistrationChange(change => {
  if (change.registration.routeId === 'route.adapters') configPage.value = change.type === 'registered' ? change.registration : undefined;
}));
const configComponent = computed(() => configPage.value ? defineAsyncComponent(configPage.value.loader) : undefined);
const emit = defineEmits<{ saved: [routeId: string] }>();
const adding = ref(false);
const preparing = ref(false);
const editorOpen = ref(false);
const editorError = ref('');
const editing = ref<{ routeId: string; adapter: string; instanceId?: string; adding: boolean }>();
let previousRouteId = '';
let disposed = false;
onScopeDispose(() => {
  disposed = true;
  releaseEditor();
});

function openAdd() {
  editorError.value = "";
  adding.value = true;
}

async function prepareEdit(create: boolean, existing?: { gatewayId: string; adapter: string; instanceId?: string }, entry?: MessageEndpointCatalogEntry) {
  if (preparing.value || editorOpen.value || (create ? !entry : !existing)) return;
  preparing.value = true;
  editorError.value = '';
  try {
    await store.ensureRouteConfig();
    if (disposed) return;
    if (store.error) throw new Error(store.error);
    if (create && entry) editing.value = { routeId: store.prepareMessageEndpoint(t(entry.title)), adapter: entry.type, adding: true };
    else if (existing) editing.value = { routeId: existing.gatewayId, adapter: existing.adapter, instanceId: existing.instanceId, adding: false };
    if (!editing.value) return;
    previousRouteId = store.selectedGatewayId;
    store.selectGateway(editing.value.routeId);
    adding.value = false;
    editorOpen.value = true;
  } catch (cause) {
    adding.value = false;
    editorError.value = userFacingError(cause);
  } finally { preparing.value = false; }
}
function prepareCreate(type: string) {
  const entry = catalog.value.find(item => item.type === type);
  if (entry) return prepareEdit(true, undefined, entry);
}
function releaseEditor() {
  if (editing.value?.routeId === store.selectedGatewayId) store.selectGateway(previousRouteId);
  const current = editing.value;
  editing.value = undefined;
  if (current?.adding && !store.isSavedGateway(current.routeId)) store.discardMessageEndpointDraft(current.routeId);
  return current;
}
function closeEditor() {
  const current = releaseEditor();
  if (current?.adding && store.isSavedGateway(current.routeId)) emit('saved', current.routeId);
}

defineExpose({ openAdd, openSettings: (instance: { gatewayId: string; adapter: string; instanceId?: string }) => prepareEdit(false, instance), available: computed(() => Boolean(configComponent)) });
</script>

<template>
    <MessageEndpointPicker v-model="adding" :endpoints="catalog" :loading="preparing" :title="t('添加消息端')" @choose="prepareCreate" />
    <v-dialog v-model="editorOpen" max-width="680" :persistent="store.saving" @after-leave="closeEditor">
      <v-card v-if="editing">
        <v-card-title class="d-flex align-center justify-space-between">
          {{ t(editing.adding ? '添加消息端' : '连接配置') }}
          <v-btn icon="mdi-close" variant="text" :disabled="store.saving" :aria-label="t('关闭')" @click="editorOpen = false" />
        </v-card-title>
        <component :is="configComponent" :key="editing.routeId" :connection-id="editing.routeId" :message-endpoint="editing.adapter"
          :napcat-instance-id="editing.instanceId" :add-message-endpoint="editing.adding" external-message-endpoint-creation role-section="messages" embedded />
      </v-card>
    </v-dialog>
    <v-snackbar v-if="editorError" :model-value="true" @update:model-value="editorError = ''">{{ editorError }}</v-snackbar>
</template>
