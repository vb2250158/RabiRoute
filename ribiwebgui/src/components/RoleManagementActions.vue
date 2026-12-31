<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "../i18n/index";
import { useRouter } from "vue-router";
import { useRoleStore, mutateRole, roleRequest, type RoleDetail } from "../stores/roleStore";
import { roleConfigPath } from "../roleScopedNavigation";
import { browserUuid } from "../browserUuid";
import { remotePersonaServicePath } from "../roleClient/remotePersonaReference";
const roles = useRoleStore();
const props = defineProps<{ createOnly?: boolean; hideCreate?: boolean; createUnavailable?: boolean }>();
const { t } = useI18n();
const router = useRouter();
const creating = ref(false);
const archiving = ref(false);
const title = ref("");
const roleId = ref("");
const busy = ref(false);
const error = ref("");
const target = ref<{ source: string; manager: string }>();
const targetUnavailable = computed(() => props.hideCreate || props.createUnavailable || !target.value?.manager
  || target.value.source !== roles.sourceDeviceId || target.value.manager !== roles.meta.managerInstanceId);
function openCreate() {
  const manager = roles.meta.managerInstanceId;
  if (!manager || props.hideCreate || props.createUnavailable || busy.value || creating.value) return;
  target.value = { source: roles.sourceDeviceId, manager };
  title.value = ""; roleId.value = `role-${browserUuid().slice(0, 8)}`; error.value = ""; creating.value = true;
}
defineExpose({ openCreate });
async function create() {
  if (!creating.value || !target.value || targetUnavailable.value || busy.value) return;
  busy.value = true; error.value = "";
  const { source } = target.value;
  try {
    const data = await roleRequest<RoleDetail>(source ? remotePersonaServicePath(source, "/api/roles") : "/api/roles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roleId: roleId.value, title: title.value }) });
    creating.value = false;
    if (targetUnavailable.value) return;
    await roles.loadCatalog(source);
    if (targetUnavailable.value) return;
    await router.push({ path: roleConfigPath(data.roleId), query: source ? { source } : {} });
  } catch (failure) { error.value = failure instanceof Error ? failure.message : String(failure); }
  finally { busy.value = false; }
}
const pendingArchive = ref<{
  roleId: string; revision: string; source: string; manager: string;
  routes: string[]; runningWork: number;
}>();
onBeforeUnmount(() => { pendingArchive.value = undefined; target.value = undefined; });
const currentArchive = computed(() => {
  const pending = pendingArchive.value;
  return !!pending && !roles.loading && !roles.archived && !roles.saving && !roles.dirty
    && pending.roleId === roles.selectedRoleId && pending.roleId === roles.detail?.roleId
    && pending.revision === roles.detail?.revision && pending.source === roles.sourceDeviceId
    && pending.manager === roles.meta.managerInstanceId;
});
function openArchive() {
  const detail = roles.detail;
  const manager = roles.meta.managerInstanceId;
  if (props.createOnly || !manager || !detail?.revision || busy.value || roles.loading || roles.archived || roles.dirty || roles.saving
      || detail.roleId !== roles.selectedRoleId) return;
  pendingArchive.value = {
    manager, source: roles.sourceDeviceId, roleId: detail.roleId, revision: detail.revision,
    routes: detail.routes.map(route => route.name), runningWork: detail.runningWork
  };
  archiving.value = true;
  error.value = "";
}
async function archive() {
  const target = pendingArchive.value;
  if (!archiving.value || !target || !currentArchive.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await mutateRole(target.roleId, "archive", { expectedRevision: target.revision }, target.source);
    archiving.value = false;
    if (!currentArchive.value) return;
    await roles.load();
    if (pendingArchive.value === target && target.manager === roles.meta.managerInstanceId && target.source === roles.sourceDeviceId) {
      await roles.loadCatalog(target.source);
    }
  } catch (failure) {
    if (currentArchive.value) error.value = failure instanceof Error ? failure.message : String(failure);
  } finally { busy.value = false; }
}
</script>
<template>
  <v-btn v-if="!createOnly && !hideCreate" prepend-icon="mdi-account-plus-outline" variant="tonal" :disabled="createUnavailable || !roles.meta.managerInstanceId" @click="openCreate">新建角色</v-btn>
  <v-btn v-if="!createOnly && roles.detail && !roles.archived" prepend-icon="mdi-archive-outline" variant="tonal" :disabled="roles.dirty || roles.loading || roles.saving || !roles.meta.managerInstanceId || !roles.detail.revision" @click="openArchive">归档角色</v-btn>
  <v-btn v-if="!createOnly && roles.archived" :to="{ path: '/settings/archived-roles', query: roles.sourceDeviceId ? { source: roles.sourceDeviceId } : {} }" variant="tonal">已归档角色</v-btn>
  <v-dialog v-if="!hideCreate" v-model="creating" max-width="520" :persistent="busy">
    <v-card title="新建角色">
      <v-card-text>
        <v-alert v-if="targetUnavailable" type="warning" variant="tonal" class="mb-3">{{ t("创建目标或插件状态已变，请重新打开「新建角色」。") }}</v-alert>
        <v-text-field v-model="title" label="角色名称" autofocus />
        <v-text-field v-model="roleId" label="角色 ID" hint="用于目录和引用，创建后保持不变。" persistent-hint />
        <v-alert v-if="error" type="error" class="mt-3">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions><v-spacer /><v-btn :disabled="busy" @click="creating = false">取消</v-btn><v-btn color="primary" :loading="busy" :disabled="targetUnavailable || !title.trim() || !roleId.trim()" @click="create">创建</v-btn></v-card-actions>
    </v-card>
  </v-dialog>
  <v-dialog v-model="archiving" max-width="620" :persistent="busy">
    <v-card title="归档角色">
      <v-card-text>
        <v-alert v-if="!currentArchive" type="warning" variant="tonal" class="mb-3">{{ t("角色或来源已更改，请重新确认归档。") }}</v-alert>
        <p v-if="pendingArchive?.source" class="mb-2">{{ t("来源电脑") }} · {{ pendingArchive.source }}</p>
        <p>归档 {{ pendingArchive?.roleId }} 后，将暂停新消息、定时任务和脚本。资料与路由引用保留，已经开始的任务允许完成。</p>
        <p class="mt-3">关联路由：{{ pendingArchive?.routes.join('、') || '无' }}</p>
        <p>运行中或待核对任务：{{ pendingArchive?.runningWork || 0 }}</p>
        <v-alert v-if="error" type="error" class="mt-3">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions><v-spacer /><v-btn :disabled="busy" @click="archiving = false">取消</v-btn><v-btn color="primary" :loading="busy" :disabled="!currentArchive" @click="archive">归档</v-btn></v-card-actions>
    </v-card>
  </v-dialog>
</template>
