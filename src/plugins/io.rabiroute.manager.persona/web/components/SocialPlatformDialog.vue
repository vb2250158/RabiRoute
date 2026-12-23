<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import MessageEndpointIcon from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointIcon.vue';
import { dataLabels, publishingLabel, type SocialChoice } from '../persona/socialPlatforms';
import type { LoginInstance } from '../persona/messageLogins';

const props = defineProps<{ choice: SocialChoice; instances: LoginInstance[]; fromPicker: boolean }>();
const emit = defineEmits<{ close: []; back: []; configure: [type: string, instance?: LoginInstance] }>();
const { t } = useI18n();
const platform = computed(() => props.choice.platform);
const connections = computed(() => props.choice.endpoints.map(endpoint => ({
  endpoint, accounts: props.instances.filter(item => item.adapter === endpoint.type)
})));
function publishTarget(account?: string) {
  return { path: '/social-publish', query: { platform: platform.value.id, account } };
}
</script>

<template>
  <v-dialog :model-value="true" width="560" :aria-label="t(choice.title)" @update:model-value="!$event && emit('close')">
    <v-card class="platform-detail" rounded="xl">
      <v-card-title class="d-flex align-center ga-3">
        <v-btn v-if="fromPicker" icon="mdi-arrow-left" density="comfortable" variant="text"
          :aria-label="t('返回平台列表')" @click="emit('back')" />
        <MessageEndpointIcon :endpoint="choice.brand" :fallback="choice.icon" :size="30" />
        <span class="text-truncate">{{ t(choice.title) }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" density="comfortable" variant="text" :aria-label="t('关闭')" @click="emit('close')" />
      </v-card-title>
      <v-card-text>
        <section v-for="{ endpoint, accounts } in connections" :key="endpoint.type">
          <div class="platform-row">
            <h3>{{ endpoint.title === choice.title ? t('消息接入') : t(endpoint.title) }}</h3>
            <v-btn variant="tonal" color="secondary" prepend-icon="mdi-plus" size="small"
              @click="emit('configure', endpoint.type)">{{ t('添加账号') }}</v-btn>
          </div>
          <p>{{ t(endpoint.note) }}</p>
          <v-btn v-if="accounts.length" class="mt-2" variant="text" prepend-icon="mdi-cog-outline"
            @click="emit('configure', endpoint.type, accounts[0])">{{ t('管理已添加的账号') }} ({{ accounts.length }})</v-btn>
        </section>
        <section v-if="platform.kinds.length">
          <div class="platform-row">
            <h3>{{ t('投稿') }} · {{ publishingLabel(platform, t) }}</h3>
            <v-btn color="primary" variant="flat" size="small" :to="publishTarget()" prepend-icon="mdi-pencil-outline">
              {{ t('登录与投稿') }}
            </v-btn>
          </div>
          <p v-if="connections.length">{{ t('投稿和消息分别授权，请在投稿前核对账号。') }}</p>
          <p v-else>{{ t('此平台暂未接入私信。') }}</p>
          <v-list v-if="platform.accounts.length" density="compact" class="pa-0 mt-2">
            <v-list-item v-for="account in platform.accounts" :key="account" :to="publishTarget(account)"
              prepend-icon="mdi-account-outline" append-icon="mdi-chevron-right">
              <v-list-item-title data-no-i18n>{{ account }}</v-list-item-title>
              <v-list-item-subtitle>{{ t('已保存的投稿别名') }}</v-list-item-subtitle>
            </v-list-item>
          </v-list>
        </section>
        <section v-if="platform.data.length">
          <h3>{{ t('数据查询') }}</h3>
          <p>{{ dataLabels(platform, t) }}</p>
          <p>{{ t('可让 Agent 查询平台数据，部分查询需要另行授权。') }}</p>
        </section>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.platform-detail .v-card-text { overflow: auto; padding-block: 0 20px; }
.platform-detail .v-card-title { padding: 16px; }
.platform-detail section { padding-block: 16px; border-top: 1px solid var(--rr-border); }
.platform-detail section:last-child { padding-bottom: 0; }
.platform-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.platform-detail h3 { font-size: 1rem; font-weight: 600; }
.platform-detail p { font-size: .9rem; line-height: 1.55; margin-top: 6px; color: var(--rr-muted); }
</style>
