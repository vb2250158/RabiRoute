<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useRoleStore, roleRequest, mutateRole, type RoleSummary, type RoleDetail } from "../../../../../ribiwebgui/src/stores/roleStore";
import { bootstrapRemotePersonaService, remotePersonaServicePath } from "../../../../../ribiwebgui/src/roleClient/remotePersonaReference";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
const roles = useRoleStore();
const { t } = useI18n();
const items = ref<RoleSummary[]>([]);
const query = ref("");
const cursor = ref<string | null>(null);
const loading = ref(false);
const error = ref("");
const selected = ref<RoleDetail | null>(null);
const references = ref<string[]>([]);
const confirmation = ref("");
const dialog = ref(false);
const action = ref<"inspect" | "restore" | "delete">("inspect");
const route = useRoute();
// Keep an explicit device link on that device. An ambiguous link has no local fallback.
const source = computed(() => {
  const value = route.query.source;
  if (value === undefined) return roles.sourceDeviceId;
  // Existing bookmarks use ?source= for this computer, even if a peer was selected.
  return typeof value === "string" && value.trim() === value ? value : null;
});
const available = computed(() => source.value !== null
  && (!!source.value || pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.persona")));
const loadedQuery = ref("");
let view: AbortController | undefined;
function startRead() {
  view?.abort();
  view = new AbortController();
  loading.value = true;
  error.value = "";
  return view.signal;
}
function clearView() {
  // Aborting a read invalidates its view. A write already submitted keeps its original receipt.
  view?.abort();
  view = undefined;
  items.value = [];
  cursor.value = null;
  selected.value = null;
  dialog.value = false;
  confirmation.value = "";
  references.value = [];
  error.value = "";
  loading.value = false;
}
function url(device: string, path: string) {
  return device ? remotePersonaServicePath(device, path) : path;
}
async function load(more = false) {
  const device = source.value;
  if (!available.value || device === null || dialog.value) return;
  const search = query.value;
  const page = more && loadedQuery.value === search ? cursor.value : null;
  const signal = startRead();
  try {
    if (device) await bootstrapRemotePersonaService(device);
    if (signal.aborted) return;
    const params = new URLSearchParams({ scope: "archived", limit: "50", query: search });
    if (page) params.set("cursor", page);
    const result = await roleRequest<{ roles: RoleSummary[]; nextCursor: string | null }>(
      url(device, "/api/roles?" + params), { signal });
    if (signal.aborted) return;
    items.value = page ? [...items.value, ...result.roles] : result.roles;
    cursor.value = result.nextCursor;
    loadedQuery.value = search;
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure);
  } finally { if (!signal.aborted) loading.value = false; }
}
async function inspect(item: RoleSummary, requested: typeof action.value) {
  const device = source.value;
  if (device === null || !available.value || loading.value || dialog.value || item.error || !items.value.includes(item)) return;
  const signal = startRead();
  confirmation.value = "";
  try {
    const base = "/api/roles/" + encodeURIComponent(item.roleId);
    const [detail, impact] = await Promise.all([
      roleRequest<RoleDetail>(url(device, base + "/configuration"), { signal }),
      roleRequest<{ references: string[] }>(url(device, base + "/references"), { signal })
    ]);
    if (signal.aborted) return;
    if (detail.roleId !== item.roleId || !detail.revision || !Array.isArray(impact.references)) {
      error.value = t("归档信息已更改，请重新查询。");
      return;
    }
    selected.value = detail;
    references.value = impact.references;
    action.value = requested;
    dialog.value = true;
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure);
  } finally { if (!signal.aborted) loading.value = false; }
}
const canSubmit = computed(() => dialog.value && !loading.value && available.value
  && !!roles.meta.managerInstanceId && !!selected.value?.archivedAt && (action.value === "restore"
    || (action.value === "delete" && confirmation.value === selected.value.roleId
      && !references.value.length && selected.value.runningWork === 0)));
async function submit() {
  const device = source.value, signal = view?.signal, role = selected.value;
  if (!canSubmit.value || !signal || signal.aborted || device === null || !role || action.value === "inspect") return;
  loading.value = true;
  error.value = "";
  try {
    await mutateRole(role.roleId, action.value, { expectedRevision: role.revision, confirmationId: confirmation.value }, device);
    if (signal.aborted) return;
    dialog.value = false;
    items.value = [];
    cursor.value = null;
    await roles.loadCatalog(device);
    if (!signal.aborted) await load();
  } catch (failure) {
    if (!signal.aborted) error.value = failure instanceof Error ? failure.message : String(failure);
  } finally { if (!signal.aborted) loading.value = false; }
}
watch([source, available, () => roles.meta.managerInstanceId], () => {
  clearView();
  if (available.value) void load();
}, { immediate: true, flush: "sync" });
onBeforeUnmount(clearView);
</script>
<template>
  <div class="page-shell">
    <div class="page-header"><h1 class="page-title">已归档角色</h1><v-btn to="/settings" variant="tonal" prepend-icon="mdi-arrow-left">返回设置</v-btn></div>
    <v-alert v-if="!available" type="info" variant="tonal" class="my-4">
      {{ t(source === null ? "请重新选择来源电脑。" : "本机角色插件暂不可用，恢复后可查看归档。") }}
    </v-alert>
    <template v-else>
      <v-alert v-if="source" type="info">来源 PC：{{ source }}</v-alert>
      <div class="d-flex ga-3 my-4"><v-text-field v-model="query" label="搜索角色名称或 ID" hide-details @keyup.enter="load()" /><v-btn :loading="loading" @click="load()">搜索</v-btn></div>
      <v-alert v-if="error" type="error" class="mb-3">{{ error }}</v-alert>
      <v-card v-for="item in items" :key="item.roleId" class="app-card section-card mb-3">
        <div class="d-flex align-center ga-3 flex-wrap">
          <div class="flex-grow-1"><strong>{{ item.title }}</strong><div>{{ item.roleId }} · {{ item.archivedAt ? new Date(item.archivedAt).toLocaleString() : t("状态待核对") }}</div><div v-if="item.error">{{ item.error }}</div></div>
          <v-btn variant="text" :disabled="loading || !!item.error" @click="inspect(item, 'inspect')">查看</v-btn>
          <v-btn variant="tonal" :disabled="loading || !!item.error" @click="inspect(item, 'restore')">恢复</v-btn>
          <v-btn color="error" variant="text" :disabled="loading || !!item.error" @click="inspect(item, 'delete')">彻底删除</v-btn>
        </div>
      </v-card>
      <p v-if="!loading && !items.length && !error">暂无已归档角色</p>
      <v-btn v-if="cursor && loadedQuery === query" :loading="loading" @click="load(true)">加载更多</v-btn>
      <v-dialog v-model="dialog" max-width="680" :persistent="loading">
        <v-card :title="action === 'delete' ? '彻底删除角色' : action === 'restore' ? '恢复角色' : '已归档角色'">
          <v-card-text v-if="selected">
            <p>{{ selected.roleId }} · {{ selected.archivedAt ? new Date(selected.archivedAt).toLocaleString() : t("状态待核对") }}</p>
            <v-alert v-if="!selected.archivedAt" type="warning" variant="tonal" class="my-3">{{ t("归档信息已更改，请重新查询。") }}</v-alert>
            <p class="mt-3">关联路由：{{ selected.routes.map(route => route.name).join('、') || '无' }}</p>
            <p>运行中或待核对任务：{{ selected.runningWork }}</p>
            <v-alert v-if="action === 'restore'" type="info" class="mt-3">原先启用的路由和自动化将恢复接收新任务；归档期间错过的任务不会自动补发。</v-alert>
            <template v-if="action === 'delete'">
              <v-alert type="warning" class="my-3">将永久删除角色目录中的配置、正文、计划、记忆、聊天记录、专属附件和备份，无法撤销。外部会话、共享资源及外部备份保留。</v-alert>
              <v-alert v-if="references.length" type="error" class="mb-3">请先解除引用：{{ references.join('；') }}</v-alert>
              <v-text-field v-model="confirmation" :label="`输入角色 ID：${selected.roleId}`" />
            </template>
            <v-alert v-if="error" type="error">{{ error }}</v-alert>
          </v-card-text>
          <v-card-actions><v-spacer /><v-btn :disabled="loading" @click="dialog = false">关闭</v-btn><v-btn v-if="action !== 'inspect'" :color="action === 'delete' ? 'error' : 'primary'" :loading="loading" :disabled="!canSubmit" @click="submit">{{ action === 'delete' ? '彻底删除' : '恢复' }}</v-btn></v-card-actions>
        </v-card>
      </v-dialog>
    </template>
  </div>
</template>
