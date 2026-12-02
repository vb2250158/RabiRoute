<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { browserUuid } from '../../../../../ribiwebgui/src/browserUuid';
import { automaticInstructionRequestId, deviceInstructions, instructionExample, instructionAvailability, type Instruction, type InstructionContract, type InstructionTarget } from './deviceInstructionCatalog';

const { t } = useI18n();
const versionOperations = ['manager.device-control.execute', 'manager.route-control.link-home.device.phone-files.execute', 'manager.lan-agent.terminals.execute', 'manager.device-control.vision.execute'];
const targets = ref<InstructionTarget[]>([]);
const instructions = ref<Instruction[]>([]);
const targetKey = ref<string>();
const target = computed(() => targets.value.find(item => item.key === targetKey.value));
const query = ref('');
const selectedKey = ref('');
const params = ref('');
const result = ref<Record<string, unknown>>();
const screenshot = computed(() => {
  const data = result.value as { capture?: { data?: unknown; mimeType?: unknown }; data?: unknown; mimeType?: unknown } | undefined;
  const image = data?.capture ?? data;
  return image?.mimeType === 'image/png' && typeof image.data === 'string' ? `data:image/png;base64,${image.data}` : undefined;
});
const loading = ref(false);
const running = ref(false);
const error = ref('');
const runError = ref('');
const controller = new AbortController();
const webSessionId = browserUuid();
const visible = computed(() => instructions.value.filter(item => (!target.value || target.value.target.kind === item.kind)
  && query.value.trim().toLowerCase().split(/\s+/).every(term => `${item.action} ${t(item.title)} ${t(item.category)}`.toLowerCase().includes(term))));
const categories = computed(() => [...new Set(visible.value.map(item => item.category))]);
const selected = computed(() => visible.value.find(item => item.key === selectedKey.value));
const unavailable = computed(() => selected.value ? instructionAvailability(selected.value, target.value) : '');
const formatJson = (body: unknown) => JSON.stringify(body, (key, value) => key === 'data' && typeof value === 'string' && value.length > 500 ? '[…]' : value, 2);

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, signal: controller.signal, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok || body.code && body.code !== 0) throw Error([body.message, body.errorCode, body.repair].filter(Boolean).join(' · ') || `HTTP ${response.status}`);
  return body.data ?? body;
}

async function load() {
  loading.value = true;
  error.value = '';
  const [directory, ...contracts] = await Promise.allSettled([
    json<{ targets: Omit<InstructionTarget, 'key'>[] }>('/api/device-control/targets'),
    ...versionOperations.map(id => json<{ operation: InstructionContract }>(`/api/agent/operations/${encodeURIComponent(id)}`)),
  ] as const);
  if (controller.signal.aborted) return;
  if (directory.status === 'fulfilled') targets.value = directory.value.targets.map(item => ({ ...item, key: JSON.stringify(item.target) }));
  else error.value = userFacingError(directory.reason);
  instructions.value = contracts.flatMap(reply => reply.status === 'fulfilled' && 'operation' in reply.value ? deviceInstructions(reply.value.operation) : []);
  const missing = contracts.find(reply => reply.status === 'rejected');
  if (missing?.status === 'rejected') error.value ||= userFacingError(missing.reason);
  if (targets.value.length === 1) targetKey.value = targets.value[0].key;
  loading.value = false;
}

watch(selected, item => {
  params.value = item ? JSON.stringify(instructionExample(item), null, 2) : '';
  result.value = undefined;
  runError.value = '';
});

async function run() {
  const item = selected.value, device = target.value;
  if (!item || !device || unavailable.value || running.value) return;
  running.value = true;
  runError.value = '';
  result.value = undefined;
  try {
    const body = JSON.parse(params.value);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error(t('参数须为 JSON 对象'));
    const command: Record<string, unknown> = { ...body, action: item.action };
    if (automaticInstructionRequestId(item)) command.requestId ??= browserUuid();
    if (device.target.kind === 'computer' && (item.transport === 'device' || item.transport === 'vision')) command.webSessionToken = webSessionId;
    let path = item.path;
    if (item.transport === 'device' || item.transport === 'vision') command.target = device.target;
    if (item.transport === 'phone-files') {
      path = item.path.replace(':deviceId', encodeURIComponent(String(device.target.deviceId)));
      command.targetGuid = device.target.guid;
    }
    if (item.transport === 'terminal') {
      const relative = item.path.replace(':instanceId', encodeURIComponent(String(device.target.instanceId)));
      path = peerManagerPath(String(device.target.ownerDeviceId || ''), relative);
    }
    const data = await json<Record<string, unknown>>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) });
    if (item.key === selected.value?.key && device.key === target.value?.key) result.value = data;
  } catch (reason) {
    if (!controller.signal.aborted) runError.value = userFacingError(reason);
  } finally { running.value = false; }
}

onMounted(load);
onScopeDispose(() => controller.abort());
</script>

<template>
  <section class="instruction-catalog" :aria-label="t('操控指令列表')">
    <div class="instruction-filters">
      <v-autocomplete v-model="targetKey" :items="targets" item-title="name" item-value="key" clearable variant="outlined" density="compact" hide-details :label="t('选择设备')" />
      <v-text-field v-model="query" prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details :label="t('搜索操控指令')" />
      <v-btn variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="load">{{ t('刷新') }}</v-btn>
    </div>
    <v-alert v-if="error" type="warning" variant="tonal">{{ error }}</v-alert>
    <div class="instruction-columns">
      <nav :aria-label="t('操控指令列表')">
        <p v-if="!loading && !visible.length" class="text-medium-emphasis">{{ t('没有匹配的操控指令') }}</p>
        <div v-for="category in categories" :key="category">
          <h2>{{ t(category) }}</h2>
          <v-list density="compact" background="transparent">
            <v-list-item v-for="item in visible.filter(row => row.category === category)" :key="item.key"
              :active="item.key === selectedKey" :title="t(item.title)" :subtitle="item.action" @click="selectedKey = item.key" />
          </v-list>
        </div>
      </nav>
      <v-card v-if="selected" class="app-card" variant="flat">
        <v-card-title>{{ t(selected.title) }}</v-card-title>
        <v-card-subtitle><code>{{ selected.action }}</code></v-card-subtitle>
        <v-card-text>
          <p v-if="selected.description" class="mb-3">{{ selected.description }}</p>
          <details class="mb-4">
            <summary>{{ t('参数与批量格式') }}</summary>
            <pre>{{ formatJson({ required: selected.required, parameters: selected.parameters }) }}</pre>
          </details>
          <v-textarea v-model="params" variant="outlined" :label="t('调用参数示例')" :rows="7" spellcheck="false" class="instruction-json" />
          <p v-if="unavailable" class="text-medium-emphasis mb-3">{{ t(unavailable) }}</p>
          <v-btn color="primary" prepend-icon="mdi-play" :disabled="!!unavailable" :loading="running" @click="run">{{ t('试运行') }}</v-btn>
          <v-alert v-if="runError" type="error" variant="tonal" class="mt-3">{{ runError }}</v-alert>
          <section v-if="result" class="mt-4" aria-live="polite">
            <h2>{{ t('执行结果') }}</h2>
            <img v-if="screenshot" :src="screenshot" :alt="t('截取画面')" />
            <pre>{{ formatJson(result) }}</pre>
          </section>
        </v-card-text>
      </v-card>
      <p v-else class="text-medium-emphasis pa-4">{{ t('选择一条指令查看参数') }}</p>
    </div>
  </section>
</template>

<style scoped>
.instruction-catalog { display: grid; gap: 16px; }
.instruction-filters { display: grid; grid-template-columns: minmax(12rem, 20rem) minmax(12rem, 1fr) auto; align-items: center; gap: 12px; }
.instruction-columns { display: grid; grid-template-columns: minmax(12rem, 22%) minmax(0, 1fr); align-items: start; gap: 16px; }
nav { max-height: 70dvh; overflow: auto; background: var(--rr-surface); border: 1px solid var(--rr-divider); border-radius: 8px; }
h2 { font-size: 1rem; margin-block: 6px; }
nav h2 { padding-inline: 16px; margin-block-start: 12px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 18rem; overflow: auto; margin-block-start: 8px; }
img { display: block; max-width: 100%; max-height: 55dvh; }
.instruction-json :deep(textarea) { font-family: monospace; }
@media (max-width: 700px) {
  .instruction-filters, .instruction-columns { grid-template-columns: minmax(0, 1fr); }
  nav { max-height: 30dvh; }
}
</style>
