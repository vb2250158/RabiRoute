<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { translateText as t } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { roleRequest, type RoleSummary } from "../../../../../ribiwebgui/src/stores/roleStore";
import { bootstrapRemotePersonaService, remotePersonaClient, remotePersonaServicePath, type PersonaSourceDevice } from "../../../../../ribiwebgui/src/roleClient/remotePersonaReference";
const store = useGatewayStore();
const gateway = computed(() => store.selectedGateway);
const localRoles = computed(() => pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.persona"));
const canRead = computed(() => !!gateway.value?.agentRoleDeviceId || localRoles.value);
const catalog = ref<RoleSummary[]>([]);
const devices = ref<PersonaSourceDevice[]>([]);
const error = ref("");
const deviceError = ref(false);
const saving = ref(false);
const saveError = ref("");
const needsRole = computed(() => !!gateway.value?.agentRoleDeviceId && !gateway.value.agentRoleId);
const changed = computed(() => !!gateway.value && store.isGatewayDirty(gateway.value.id));
const canSave = computed(() => changed.value && !needsRole.value && !saving.value && !store.loading && !store.saving);
let saveRevision = 0;

async function saveConnection() {
  const id = gateway.value?.id;
  if (!id || !canSave.value) return;
  const run = ++saveRevision;
  saveError.value = "";
  saving.value = true;
  try {
    await store.save(id);
  } catch (cause) {
    if (run === saveRevision) saveError.value = cause instanceof Error ? cause.message : t("保存失败，当前修改已保留。");
  } finally {
    if (run === saveRevision) saving.value = false;
  }
}
const loading = ref(false);
const loaded = ref(false);
const loadingDevices = ref(false);
let reading: AbortController | undefined;
let deviceVersion = 0;
const sources = computed(() => {
  const items = [{ title: "本机", value: "" }, ...devices.value.map(device => ({ title: device.name, value: device.deviceId }))];
  const saved = gateway.value?.agentRoleDeviceId;
  if (saved && !items.some(item => item.value === saved)) items.push({ title: saved, value: saved });
  return items;
});
const options = computed(() => {
  const items = [{ title: t("无角色"), value: "", props: { disabled: false } }, ...catalog.value.map(role => ({ title: `${role.title} · ${role.roleId}`, value: role.roleId, props: { disabled: !!role.error } }))];
  const saved = gateway.value?.agentRoleId || "";
  if (saved && !items.some(item => item.value === saved)) {
    const status = loading.value ? t("正在加载") : loaded.value ? t("已归档或不可用") : t("状态待确认");
    items.push({ title: `${saved} · ${t("已保存的引用")} · ${status}`, value: saved, props: { disabled: true } });
  }
  return items;
});
function resetDevices() {
  deviceVersion++;
  loadingDevices.value = false;
  deviceError.value = false;
  devices.value = [];
}
function reset() {
  reading?.abort();
  reading = undefined;
  loading.value = false; loaded.value = false; error.value = ""; catalog.value = [];
}
async function load() {
  if (!gateway.value || !canRead.value || loading.value || loaded.value) return;
  reading = new AbortController();
  const { signal } = reading;
  const source = gateway.value?.agentRoleDeviceId || "";
  loading.value = true; error.value = ""; catalog.value = [];
  try {
    if (source) await bootstrapRemotePersonaService(source, AbortSignal.any([
      signal, AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000))
    ]));
    if (signal.aborted) return;
    let cursor = "";
    const collected: RoleSummary[] = [];
    const seen = new Set<string>();
    do {
      const path = `/api/roles?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await roleRequest<{ roles: RoleSummary[]; nextCursor: string | null }>(source ? remotePersonaServicePath(source, path) : path, { signal });
      if (signal.aborted) return;
      cursor = page.nextCursor || "";
      if (cursor && seen.has(cursor)) throw new Error(t("角色目录未能继续加载，请重试。"));
      if (cursor) seen.add(cursor);
      collected.push(...page.roles);
      catalog.value = [...collected];
    } while (cursor);
    loaded.value = true;
  } catch (failure) {
    if (signal.aborted) return;
    const status = (failure as { status?: number })?.status;
    if (status === 401 || status === 403) catalog.value = [];
    error.value = failure instanceof Error ? failure.message : String(failure);
  }
  finally { if (!signal.aborted) { loading.value = false; reading = undefined; } }
}
async function loadDevices(open: boolean) {
  if (!open || loadingDevices.value || devices.value.length) return;
  const version = ++deviceVersion;
  loadingDevices.value = true;
  deviceError.value = false;
  try {
    const known = await remotePersonaClient.devices();
    if (version === deviceVersion) devices.value = known;
  } catch { if (version === deviceVersion) deviceError.value = true; }
  finally { if (version === deviceVersion) loadingDevices.value = false; }
}
function sourceChanged(value: unknown) {
  if (typeof value !== "string" || !gateway.value || value === (gateway.value.agentRoleDeviceId || "")) return;
  if (value && !devices.value.some(device => device.deviceId === value)) return;
  store.updateGatewayField("agentRoleDeviceId", value || undefined);
  store.updateGatewayField("agentRoleId", "");
}
function roleChanged(value: unknown) {
  if (typeof value !== "string" || !gateway.value || value === (gateway.value.agentRoleId || "")) return;
  if (value && (!canRead.value || !catalog.value.some(role => role.roleId === value && !role.error))) return;
  store.updateGatewayField("agentRoleId", value);
}
watch([() => gateway.value?.id, () => gateway.value?.agentRoleDeviceId, canRead], reset, { flush: "sync" });
watch([() => gateway.value?.id, () => store.meta.managerInstanceId], () => {
  saveRevision++;
  saving.value = false;
  saveError.value = "";
}, { flush: "sync" });
watch([() => gateway.value?.agentRoleDeviceId, () => gateway.value?.agentRoleId, () => gateway.value?.agentRoleFile],
  () => { saveError.value = ""; });
watch(() => store.meta.managerInstanceId, () => { resetDevices(); reset(); }, { flush: "sync" });
onBeforeUnmount(() => { resetDevices(); reset(); });
</script>
<template>
  <v-card v-if="gateway" class="app-card glass-card section-card my-4">
    <div class="d-flex align-center flex-wrap ga-2">
      <div class="section-title">{{ t("关联角色") }}</div>
      <v-spacer />
      <v-btn v-if="changed" color="primary" variant="tonal" size="small" :loading="saving"
        :disabled="!canSave" @click="saveConnection">{{ t("保存当前连接") }}</v-btn>
    </div>
    <div class="form-grid mt-3">
      <v-autocomplete :model-value="gateway.agentRoleDeviceId || ''" :items="sources" :label="t('角色来源 PC')" :disabled="saving"
        :loading="loadingDevices" @update:menu="loadDevices" @update:model-value="sourceChanged" />
      <v-autocomplete :model-value="gateway.agentRoleId || ''" :items="options" :label="t('绑定角色')" :loading="loading" :disabled="saving"
        :hint="canRead ? '' : t('本机角色插件暂不可用，可保留已有绑定或选择其他电脑。')" :persistent-hint="!canRead"
        @update:menu="open => open && load()" @update:model-value="roleChanged" />
      <v-text-field v-if="gateway.agentRoleId" :model-value="gateway.agentRoleFile || 'persona.md'" :label="t('角色文件名')" :disabled="saving" @update:model-value="value => store.updateGatewayField('agentRoleFile', String(value || 'persona.md'))" />
    </div>
    <p v-if="needsRole" class="text-body-2 text-medium-emphasis">{{ t("请选择这台电脑上的角色，再保存连接。") }}</p>
    <v-alert v-if="deviceError" type="warning" density="compact">{{ t("暂时无法读取电脑列表，已保留原有选择。") }}
      <v-btn variant="text" :loading="loadingDevices" @click="loadDevices(true)">{{ t("重试") }}</v-btn>
    </v-alert>
    <v-alert v-if="saveError" type="error" density="compact">{{ t(saveError) }}</v-alert>
    <v-alert v-if="error" type="error">{{ error }} <v-btn variant="text" @click="load()">重试</v-btn></v-alert>
  </v-card>
</template>
