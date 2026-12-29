<script setup lang="ts">
import { computed, inject, ref, watch, type VNodeRef } from "vue";
import { useRoute, useRouter } from "vue-router";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import HistoryConversationLayout from "../../../io.rabiroute.manager.persona/web/components/HistoryConversationLayout.vue";
import RoleChatConversation from "./RoleChatConversation.vue";
import { useRoleChatDrafts } from "./roleChatDraft";
import RoleDeviceTag from "./RoleDeviceTag.vue";

type ChatRole = {
  key: string; roleId: string; title: string; avatarUrl?: string;
  source: string; device: string; status: string; unavailable: string;
};
const props = defineProps<{ roles: readonly ChatRole[]; loading: boolean }>();
const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const search = ref("");
const detailOpen = ref(false);
const requestedRole = computed(() => typeof route.query.role === "string" ? route.query.role : "");
const requestedDevice = computed(() => typeof route.query.device === "string" ? route.query.device : "");
const selected = computed(() => requestedRole.value
  ? props.roles.find(role => role.roleId === requestedRole.value && role.source === requestedDevice.value)
  : props.roles.find(role => !role.unavailable) ?? props.roles[0]);
const profile = inject<{ accountId?: string | null } | null>("rr-chat-profile", null);
const draft = useRoleChatDrafts(() => props.roles, () => selected.value?.key, () => profile?.accountId);
const filtered = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  return query ? props.roles.filter(role =>
    [role.title, role.roleId, role.device].some(value => value.toLocaleLowerCase().includes(query))
  ) : props.roles;
});
watch(requestedRole, id => { detailOpen.value = Boolean(id); }, { immediate: true });

function select(role: ChatRole) {
  detailOpen.value = true;
  void router.replace({ path: route.path, query: { ...route.query, role: role.roleId, device: role.source || undefined } });
}
</script>

<template>
  <HistoryConversationLayout :items="[]" :selected="selected?.key || ''" :loading="loading"
    :conversation-count="filtered.length" list-label="角色列表" search-label="搜索角色" count-label="个角色"
    v-model:search="search" v-model:detail-open="detailOpen">
    <template #list-notice><div class="role-alerts"><slot name="notice" /></div></template>
    <template #list>
      <v-virtual-scroll :items="filtered" item-key="key" :item-height="44" renderless>
        <template #default="{ item: role, itemRef }: { item: ChatRole; itemRef?: VNodeRef }">
          <v-list-item :ref="itemRef" class="role-chat-row" :active="selected?.key === role.key" @click="select(role)">
            <template #prepend><PersonaAvatar :role-id="role.title || role.roleId" :avatar-url="role.avatarUrl" :size="32" class="me-2" /></template>
            <template #title>
              <span class="role-chat-identity">
                <span class="role-chat-name" :title="role.title" data-no-i18n>{{ role.title }}</span>
                <RoleDeviceTag :name="role.device" :status="role.status" />
              </span>
            </template>
          </v-list-item>
        </template>
      </v-virtual-scroll>
      <div v-if="!filtered.length && !loading" class="pa-4 text-medium-emphasis">{{ t(search.trim() ? "没有匹配的角色" : "暂无角色") }}</div>
    </template>
    <RoleChatConversation v-if="selected && !selected.unavailable && draft" :key="draft.key" :draft="draft"
      :role-id="selected.roleId" :source="selected.source" :device="selected.device" :title="selected.title" :avatar-url="selected.avatarUrl" />
    <v-alert v-else-if="selected" type="info" variant="tonal" class="ma-4">
      <span data-no-i18n>{{ selected.device }}</span> · {{ t(selected.unavailable) }}
    </v-alert>
    <div v-else-if="!loading" class="pa-4 text-medium-emphasis">
      {{ t(requestedRole ? "角色不可用" : "请选择角色") }}
    </div>
  </HistoryConversationLayout>
</template>

<style scoped>
.role-alerts { flex:none; max-height:min(25%, 9rem); overflow:auto; }
.role-alerts :deep(.v-alert) { padding:8px 10px; font-size:13px; overflow-wrap:anywhere; }
.role-alerts :deep(.v-alert__prepend) { margin-inline-end:6px; }
:deep(.history-scroll-content) { height:100%; }
@media (max-width: 760px) and (max-height: 620px) {
  /* Only a mounted conversation reserves room for the shared back button. */
  :deep(.history-detail:has(.role-chat)) { position:relative; }
  :deep(.history-detail:has(.role-chat) .history-mobile-actions) {
    position:absolute; inset-block-start:0; inset-inline-start:0; width:48px; z-index:2; background:transparent;
  }
}
.role-chat-row.v-list-item { min-height:44px; height:44px; padding-inline:10px; }
.role-chat-row.v-list-item--active { background:var(--rr-accent-surface); color:var(--rr-accent-text); }
.role-chat-row.v-list-item--active::before {
  content:""; position:absolute; inset-block:9px; inset-inline-start:0; width:3px;
  border-radius:var(--rr-radius-s); background:var(--rr-accent);
}
.role-chat-row :deep(.role-device-tag) { max-width:48%; margin-inline-start:auto; font-size:12px; }
.role-chat-identity {
  display: flex;
  align-items: center;
  gap: 6px;
}
.role-chat-name {
  min-width: 0;
  font-size: var(--rr-text-md);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
