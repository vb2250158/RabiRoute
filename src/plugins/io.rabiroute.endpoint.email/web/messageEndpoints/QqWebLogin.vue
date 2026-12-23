<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';

const props = defineProps<{ address: string; disabled: boolean }>();
const emit = defineEmits<{ open: [routeId: string]; change: [] }>();
const { t } = useI18n();
const available = computed(() => /^[1-9]\d{4,14}@qq\.com$/.test(props.address));
const state = ref('closed');
const busy = ref(false);
const feedback = ref('');
const current = ref('');
const pending = computed(() => ['starting', 'waiting', 'other-account'].includes(state.value));
let version = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function cancel() {
  version++;
  clearTimeout(timer);
  busy.value = false;
}
async function request(action: 'start' | 'status' | 'close') {
  cancel();
  const id = version;
  const account = props.address;
  if (!available.value) return;
  busy.value = action !== 'status';
  feedback.value = '';
  try {
    const response = await fetch('/api/message/email/webmail', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, account }) });
    const result = await response.json();
    if (version !== id || props.address !== account) return;
    const data = result.data;
    if (!response.ok || result.code !== 0 || !data?.state || data.account && data.account !== account) throw new Error();
    const before = state.value;
    state.value = data.state;
    current.value = data.state === 'ready' ? data.routeId : '';
    if (before !== state.value) emit('change');
    if (pending.value || current.value) timer = setTimeout(() => void request('status'), pending.value ? 1600 : 12000);
  } catch {
    if (version !== id) return;
    feedback.value = t('无法连接 QQ 邮箱窗口，请检查本机 Chrome 或 Edge。');
  } finally {
    if (version === id) busy.value = false;
  }
}
watch(() => props.address, () => {
  cancel();
  current.value = feedback.value = '';
  state.value = 'closed';
  if (available.value) timer = setTimeout(() => void request('status'), 220);
}, { immediate: true });
onScopeDispose(cancel);
</script>
<template>
  <p v-if="!available" class="text-body-2">{{ t('输入 QQ 号或数字开头的 QQ 邮箱地址。') }}</p>
  <template v-else-if="current">
    <div class="d-flex align-center justify-center ga-2 text-success text-body-2" role="status">
      <v-icon icon="mdi-check-circle-outline" size="18" />{{ t('网页版已连接 · 只读') }}
    </div>
    <v-btn block type="button" color="primary" prepend-icon="mdi-inbox-outline" :disabled="disabled || busy"
      @click="emit('open', current)">{{ t('查看邮件') }}</v-btn>
    <v-btn block type="button" variant="text" :disabled="disabled || busy" @click="request('close')">{{ t('断开并关闭邮箱窗口') }}</v-btn>
  </template>
  <template v-else-if="pending">
    <p role="status" class="text-body-2">
      {{ state === 'other-account' ? t('请在腾讯窗口切换到上方邮箱。') : t('请在独立窗口用手机 QQ 扫码或输入密码登录。') }}
    </p>
    <v-btn block variant="outlined" type="button" :disabled="disabled || busy" @click="request('close')">{{ t('取消登录') }}</v-btn>
  </template>
  <template v-else>
    <v-btn color="primary" type="button" height="40" prepend-icon="mdi-qrcode-scan"
      :disabled="disabled || busy" :loading="busy" @click="request('start')">{{ t('扫码或密码登录 QQ 邮箱') }}</v-btn>
  </template>
  <p class="text-body-2 text-medium-emphasis">{{ t('保留腾讯窗口即可翻页、查看摘要和搜索。发信和收信规则需要客户端授权码。') }}</p>
  <p v-if="feedback" class="text-body-2 text-error" role="alert">{{ feedback }}</p>
</template>
