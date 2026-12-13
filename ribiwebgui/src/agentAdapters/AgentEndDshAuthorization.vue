<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { createDshConnectionClient, dshConnectionLabel, isLocalDshSetupPage, type DshConnection } from '../dshConnectionClient';
import { useI18n } from '../i18n';

const { t } = useI18n();
const emit = defineEmits<{ authorized: [baseUrl: string] }>();
const client = createDshConnectionClient();
const localSetup = isLocalDshSetupPage(window.location);
const connections = ref<DshConnection[]>([]);
const selected = ref('');
const launchUrl = ref('');
const showLink = ref(false);
const busy = ref(false);
const error = ref('');
const confirmation = ref('');
const connection = computed(() => connections.value.find(row => row.baseUrl === selected.value));

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try { await action(); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : t('无法读取连接状态。'); }
  finally { busy.value = false; }
}
function refresh() {
  return run(async () => {
    const rows = await client.list();
    connections.value = rows;
    if (!selected.value && rows.length === 1) selected.value = rows[0].baseUrl;
    if (selected.value && rows.some(row => row.baseUrl === selected.value)) {
      const status = await client.status(selected.value);
      connections.value = rows.map(row => row.baseUrl === status.baseUrl ? status : row);
      if (status.state === 'connected') emit('authorized', status.baseUrl);
    }
  });
}
function authorize() {
  if (!localSetup || !(selected.value || launchUrl.value.trim())) return;
  void run(async () => {
    try {
      const status = await client.connect(launchUrl.value.trim() ? { launchUrl: launchUrl.value.trim() } : { baseUrl: selected.value });
      selected.value = status.baseUrl;
      connections.value = [...connections.value.filter(row => row.baseUrl !== status.baseUrl), status];
      showLink.value = false;
      if (status.state === 'connected') emit('authorized', status.baseUrl);
    } finally { launchUrl.value = ''; }
  });
}
function disconnect() {
  if (!localSetup || !selected.value || confirmation.value !== selected.value) return;
  const address = selected.value;
  void run(async () => {
    await client.disconnect(address);
    connections.value = connections.value.filter(row => row.baseUrl !== address);
    confirmation.value = '';
  });
}
onMounted(refresh);
</script>

<template>
  <v-card variant="outlined">
    <v-card-title class="text-body-1">{{ t('DSH 授权') }}</v-card-title>
    <v-card-text>
      <p class="mb-3">{{ t('授权保存在所属电脑上；不会新增或更改角色绑定。') }}</p>
      <v-combobox v-if="localSetup || connections.length" v-model="selected" :items="connections.map(row => row.baseUrl)" :label="t('DSH 地址')" :readonly="!localSetup" :disabled="busy" @update:model-value="confirmation = ''" />
      <p v-if="selected" class="mb-3">{{ t(dshConnectionLabel(connection?.state)) }}</p>
      <template v-if="localSetup">
        <v-text-field v-if="showLink" v-model="launchUrl" :label="t('DSH 登录链接')" type="password" autocomplete="off" :spellcheck="false" :disabled="busy" @keydown.enter.prevent="authorize" />
        <v-btn v-if="connection?.state !== 'connected' || showLink" variant="tonal" color="primary" :disabled="busy || !(selected || launchUrl.trim())" @click="authorize">{{ t('验证并保存授权') }}</v-btn>
        <v-btn variant="text" :disabled="busy" @click="showLink = !showLink; launchUrl = ''">{{ t(showLink ? '收起登录链接' : '使用登录链接连接') }}</v-btn>
        <v-btn v-if="connection" variant="text" :disabled="busy" @click="confirmation = selected">{{ t('移除保存的授权') }}</v-btn>
        <v-alert v-if="confirmation" type="warning" variant="tonal" class="mt-2">
          {{ t('只移除此地址的授权，不会删除会话或角色绑定。') }}
          <v-btn variant="text" :disabled="busy" @click="disconnect">{{ t('确认移除') }}</v-btn>
          <v-btn variant="text" @click="confirmation = ''">{{ t('取消') }}</v-btn>
        </v-alert>
      </template>
      <v-alert v-else type="info" variant="tonal">{{ t('请在运行 RabiRoute 的电脑上打开本机控制台，完成 DSH 授权。') }}</v-alert>
      <v-btn variant="text" :loading="busy" @click="refresh">{{ t('刷新连接状态') }}</v-btn>
      <v-alert v-if="error" type="warning" variant="tonal" density="compact" role="alert">{{ error }}</v-alert>
    </v-card-text>
  </v-card>
</template>
