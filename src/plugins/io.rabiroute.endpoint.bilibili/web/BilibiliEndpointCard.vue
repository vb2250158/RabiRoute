<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
import BilibiliInboxEndpointCard from "./BilibiliInboxEndpointCard.vue";
import BilibiliVideoSubmission from "./BilibiliVideoSubmission.vue";

const props = defineProps<{ context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
type Fields = { id: string; bilibiliLiveAppId?: string; bilibiliLiveCredentialRef?: string; bilibiliCreatorRef?: string };
const routeId = computed(() => props.context?.routeId || store.selectedGateway?.id || "");
const fields = computed(() => store.gateways.find(g => g.id === routeId.value) as Fields | undefined);
const saved = computed(() => store.isSavedGateway(routeId.value));
const live = computed(() => {
  const runtime = store.runtimeFor(routeId.value);
  return runtime.running && runtime.pid === runtime.gatewayStatus?.pid
    ? runtime.gatewayStatus?.messageAdapters?.bilibili?.live as { message?: string; roomId?: string; authenticated?: boolean } | undefined
    : undefined;
});
const section = ref("inbox");
const inboxUid = ref("");
const creatorRef = ref("");
const validRef = (s?: string) => /^[A-Z][A-Z0-9_]{0,47}$/.test(s?.trim() || "");
const changed = computed(() => store.isGatewayDirty(routeId.value));
const validLive = computed(() => {
  const id = fields.value?.bilibiliLiveAppId?.trim();
  const key = fields.value?.bilibiliLiveCredentialRef?.trim();
  return (!id && !key) || (/^[1-9][0-9]{0,18}$/.test(id || "") && validRef(key));
});
watch(routeId, () => { inboxUid.value = ""; section.value = "inbox"; }, { immediate: true });
watch(() => fields.value?.bilibiliCreatorRef, s => { creatorRef.value = s ?? ""; }, { immediate: true });
function saveCreator() {
  if (!fields.value || !props.context?.connectionReady || store.saving) return;
  fields.value.bilibiliCreatorRef = creatorRef.value.trim();
  store.touch();
  return props.context.connectionReady();
}
</script>

<template>
  <div v-if="fields" class="bili-settings" :key="routeId">
    <v-tabs v-model="section" density="compact" color="primary" show-arrows>
      <v-tab value="inbox">{{ t("私信与互动") }}</v-tab>
      <v-tab value="live">{{ t("直播弹幕") }}</v-tab>
      <v-tab value="video">{{ t("视频投稿") }}</v-tab>
    </v-tabs>
    <BilibiliInboxEndpointCard v-show="section === 'inbox'" :context="context" @account="inboxUid = $event" />
    <div v-show="section === 'live'" class="bili-pane">
      <p class="text-body-2">{{ t("填写直播开放平台的项目 ID。本机凭据应包含开发密钥和主播身份码。") }}</p>
      <v-text-field v-model.trim="fields.bilibiliLiveAppId" :label="t('直播项目 ID')" density="compact"
        hide-details="auto" inputmode="numeric" @update:model-value="store.touch()" />
      <v-text-field v-model.trim="fields.bilibiliLiveCredentialRef" :label="t('本机凭据引用')" placeholder="MY_ROOM"
        density="compact" hide-details="auto" @update:model-value="store.touch()" />
      <p class="text-caption">{{ t("使用同一账号的直播间。清空两项并保存可关闭直播接收。") }}</p>
      <div class="d-flex align-center flex-wrap ga-2">
        <v-btn v-if="context?.connectionReady" color="primary" variant="tonal" :loading="store.saving"
          :disabled="!changed || !validLive" @click="context.connectionReady()">{{ t("保存直播设置") }}</v-btn>
        <v-btn href="https://play-live.bilibili.com/" target="_blank" rel="noopener noreferrer" variant="text" size="small">
          {{ t("获取主播身份码") }}
        </v-btn>
      </div>
      <p v-if="live?.authenticated && live.roomId">{{ t("直播间") }} {{ live.roomId }}</p>
      <p v-if="live?.message" class="text-body-2" role="status">{{ live.message }}</p>
    </div>
    <div v-show="section === 'video'" class="bili-pane">
      <p class="text-body-2">{{ t("填写同一账号的开放平台凭据引用。投稿使用单独的授权，请核对投稿账号。") }}</p>
      <template v-if="context?.connectionReady">
        <v-text-field v-model.trim="creatorRef" :label="t('投稿账号引用')" placeholder="MY_ACCOUNT" density="compact" hide-details="auto" />
        <v-btn v-if="creatorRef !== (fields.bilibiliCreatorRef || '') || changed" color="primary" variant="tonal"
          :loading="store.saving" :disabled="!validLive || Boolean(creatorRef && !validRef(creatorRef))"
          @click="saveCreator">{{ t("保存投稿设置") }}</v-btn>
      </template>
      <v-text-field v-else v-model.trim="fields.bilibiliCreatorRef" :label="t('投稿账号引用')" placeholder="MY_ACCOUNT"
        density="compact" hide-details="auto" @update:model-value="store.touch()" />
      <BilibiliVideoSubmission v-if="saved && validRef(fields.bilibiliCreatorRef) && !changed && creatorRef === fields.bilibiliCreatorRef"
        :account-ref="fields.bilibiliCreatorRef!" :route-id="routeId" :inbox-uid="inboxUid" />
    </div>
  </div>
</template>

<style scoped>
.bili-settings { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.bili-pane { display: flex; flex-direction: column; gap: 12px; }
.bili-settings :deep(.v-tab) { min-width: 0; padding-inline: 10px; }
</style>
