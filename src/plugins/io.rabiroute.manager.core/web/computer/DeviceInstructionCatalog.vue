<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { browserUuid } from '../../../../../ribiwebgui/src/browserUuid';
import { automaticInstructionRequestId, deviceInstructions, instructionSection, instructionExample, instructionAvailability, instructionFields, type Instruction, type InstructionContract, type InstructionTarget } from './deviceInstructionCatalog';
import { instructionParameterDescription, instructionPurpose, instructionReturns } from './deviceInstructionReference';
import DeviceInstructionField from './DeviceInstructionField.vue';

const { t } = useI18n();
const versionOperations = ['manager.device-control.execute', 'manager.route-control.link-home.device.phone-files.execute', 'manager.lan-agent.terminals.execute', 'manager.device-control.vision.execute'];
const targets = ref<InstructionTarget[]>([]);
const instructions = ref<Instruction[]>([]);
const targetKey = ref<string>();
const target = computed(() => targets.value.find(item => item.key === targetKey.value));
const query = ref('');
const selectedKey = ref('');
const variantKey = ref('');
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
const sections = [
  { id: 'desktop', title: '桌面控制', icon: 'mdi-monitor' },
  { id: 'terminal', title: '终端命令', icon: 'mdi-console' },
  { id: 'files', title: '文件传输', icon: 'mdi-folder-outline' },
  { id: 'mobile', title: '移动设备', icon: 'mdi-cellphone' },
] as const;
const section = ref<ReturnType<typeof instructionSection>>('desktop');
const matched = computed(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/);
  return instructions.value.filter(item => {
    if (target.value && item.kind !== target.value.target.kind) return false;
    const label = sections.find(tab => tab.id === instructionSection(item))!.title;
    const text = [item.action, t(label), t(item.title), t(item.category), t(instructionPurpose[item.action] ?? '')].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
});
const availableSections = computed(() => sections.map(tab => ({
  ...tab, count: new Set(matched.value.filter(item => instructionSection(item) === tab.id).map(item => item.action)).size
})).filter(tab => tab.count > 0));
watch(availableSections, tabs => {
  if (tabs.length && !tabs.some(tab => tab.id === section.value)) section.value = tabs[0].id;
});
const visible = computed(() => matched.value.filter(item => instructionSection(item) === section.value));
const categories = computed(() => {
  const groups = new Map<string, Map<string, Instruction[]>>();
  for (const item of visible.value) {
    if (!groups.has(item.category)) groups.set(item.category, new Map());
    const actions = groups.get(item.category)!;
    if (!actions.has(item.action)) actions.set(item.action, []);
    actions.get(item.action)!.push(item);
  }
  return [...groups].map(([name, actions]) => ({ name, actions: [...actions.values()] }));
});
const variants = computed(() => visible.value.filter(item => item.action === selectedKey.value));
const selected = computed(() => variants.value.find(item => item.key === variantKey.value)
  ?? variants.value.find(item => item.kind === 'computer') ?? variants.value[0]);
const paramsSchema = computed(() => selected.value ? instructionFields(selected.value)
  .sort((a, b) => Number(b.presence === '必填') - Number(a.presence === '必填')) : []);
const returns = computed(() => selected.value ? instructionReturns[selected.value.action] ?? [] : []);
const actualFields = computed(() => result.value && Object.entries(result.value).map(([name, value]) => ({
  name, type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value,
})));
const deviceLabel = (kind: string) => t(({ computer: '电脑', phone: '手机', 'android-display': 'Android 独立屏' } as Record<string, string>)[kind] ?? kind);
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
  if (targetKey.value && !targets.value.some(device => device.key === targetKey.value)) targetKey.value = undefined;
  if (!targetKey.value && targets.value.length === 1) targetKey.value = targets.value[0].key;
  loading.value = false;
}

watch(visible, items => {
  if (!items.some(item => item.action === selectedKey.value)) selectedKey.value = items[0]?.action ?? '';
});

watch([selected, targetKey], ([item]) => {
  const example = item && instructionExample(item);
  if (example && item?.action === 'recording.export') {
    example.recordingId = browserUuid();
    example.timeline = [{ type: 'caption', atMs: 0, durationMs: 1000, text: t('操作演示') }];
  }
  params.value = example ? JSON.stringify(example, null, 2) : '';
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
    if (!controller.signal.aborted && item.key === selected.value?.key && device.key === target.value?.key) runError.value = userFacingError(reason);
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
    <div v-if="availableSections.length" role="group" :aria-label="t('操作类型')" class="instruction-sections">
      <v-btn v-for="tab in availableSections" :key="tab.id" :prepend-icon="tab.icon" :aria-pressed="section === tab.id"
        :variant="section === tab.id ? 'tonal' : 'text'" :color="section === tab.id ? 'primary' : undefined"
        @click="section = tab.id">{{ t(tab.title) }} <span class="instruction-count">{{ tab.count }}</span></v-btn>
    </div>
    <div class="instruction-columns">
      <nav :aria-label="t('操控指令列表')">
        <p v-if="!loading && !visible.length" class="text-medium-emphasis">{{ t('没有匹配的操控指令') }}</p>
        <div v-for="category in categories" :key="category.name">
          <h2>{{ t(category.name) }}</h2>
          <v-list density="compact" background="transparent">
            <v-list-item v-for="items in category.actions" :key="items[0].action"
              :active="items[0].action === selectedKey" :title="t(items[0].title)" :subtitle="items[0].action"
              @click="selectedKey = items[0].action; variantKey = ''" />
          </v-list>
        </div>
      </nav>
      <v-card v-if="selected" class="app-card" variant="flat">
        <v-card-text class="instruction-detail">
          <header class="instruction-heading">
            <div>
              <h2>{{ t(selected.title) }}</h2>
              <code>{{ selected.action }}</code>
            </div>
            <v-autocomplete v-if="variants.length > 1" class="instruction-variant" :model-value="selected.key"
              :items="variants.map(item => ({ title: deviceLabel(item.kind), value: item.key }))"
              variant="outlined" density="compact" hide-details :label="t('设备类型')" @update:model-value="variantKey = $event ?? ''" />
            <span v-else class="instruction-context">{{ deviceLabel(selected.kind) }}</span>
          </header>
          <div class="instruction-purpose">
            <h3>{{ t('用途说明') }}</h3>
            <p>{{ t(instructionPurpose[selected.action] ?? selected.description ?? selected.title) }}</p>
          </div>
          <div class="instruction-reference">
            <section :aria-label="t('输入参数')">
              <h3><v-icon icon="mdi-arrow-collapse-right" size="18" /> {{ t('输入参数') }}</h3>
              <DeviceInstructionField v-for="field in paramsSchema" :key="field.name" v-bind="field"
                :description="instructionParameterDescription(selected, field.name)" />
              <p v-if="!paramsSchema.length" class="instruction-context">{{ t('此指令无需填写参数。') }}</p>
            </section>
            <section :aria-label="t('返回值')">
              <h3><v-icon icon="mdi-arrow-expand-right" size="18" /> {{ t('返回值') }}</h3>
              <DeviceInstructionField v-for="[name, type, description] in returns" :key="name" :name="name"
                :shape="{ type }" :description="description" />
              <p v-if="!returns.length && !actualFields" class="instruction-context">{{ t('当前合同未列出该指令的专用字段。选择设备试运行后可查看实际返回值。') }}</p>
              <DeviceInstructionField v-for="field in returns.length ? [] : actualFields" :key="field.name"
                :name="field.name" :shape="{ type: field.type }" />
            </section>
          </div>
          <details class="instruction-try">
            <summary><v-icon icon="mdi-console" size="18" /> {{ t('调用示例与试运行') }}</summary>
            <v-textarea v-model="params" variant="outlined" :label="t('调用参数示例')" :rows="7" spellcheck="false" class="instruction-json mt-3" />
            <p v-if="unavailable" class="instruction-context mb-3">{{ t(unavailable) }}</p>
            <v-btn color="primary" prepend-icon="mdi-play" :disabled="!!unavailable" :loading="running" @click="run">{{ t('试运行') }}</v-btn>
            <v-alert v-if="runError" type="error" variant="tonal" class="mt-3">{{ runError }}</v-alert>
            <section v-if="result" class="mt-4" aria-live="polite">
              <h3>{{ t('执行结果') }}</h3>
              <img v-if="screenshot" :src="screenshot" :alt="t('截取画面')" />
              <pre>{{ formatJson(result) }}</pre>
            </section>
          </details>
        </v-card-text>
      </v-card>
      <p v-else class="text-medium-emphasis pa-4">{{ t('选择一条指令查看参数') }}</p>
    </div>
  </section>
</template>

<style scoped>
.instruction-catalog { display: grid; gap: 16px; }
.instruction-filters { display: grid; grid-template-columns: minmax(12rem, 20rem) minmax(12rem, 1fr) auto; align-items: center; gap: 12px; }
.instruction-sections { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.instruction-sections .v-btn { border-radius: var(--rr-radius-m); text-transform: none; letter-spacing: normal; }
.instruction-count { margin-inline-start: 8px; font-size: var(--rr-text-xs); font-variant-numeric: tabular-nums; }
.instruction-columns { display: grid; grid-template-columns: minmax(12rem, 22%) minmax(0, 1fr); align-items: start; gap: 16px; }
nav { max-height: 70dvh; overflow: auto; background: var(--rr-surface); border: 1px solid var(--rr-border-soft); border-radius: 8px; }
h2 { font-size: 1rem; margin-block: 6px; }
nav h2 { padding-inline: 16px; margin-block-start: 12px; }
.instruction-detail { display: grid; gap: 16px; }
.instruction-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; }
.instruction-heading h2 { font-size: 1.35rem; margin: 0 0 3px; }
.instruction-variant { flex: 0 1 12rem; min-width: 9rem; }
.instruction-purpose p { margin-top: 5px; line-height: 1.6; }
.instruction-reference { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); align-items: start; gap: 12px; }
.instruction-reference > section { min-width: 0; border: 1px solid var(--rr-border-soft); border-radius: 8px; padding: 12px 14px 4px; }
.instruction-detail h3 { font-size: .95rem; margin-bottom: 2px; }
.instruction-detail h3 .v-icon { margin-inline-end: 3px; color: rgb(var(--v-theme-primary)); }
.instruction-context { color: var(--rr-muted); font-size: .85rem; }
.instruction-reference > section > .instruction-context { padding-block: 10px; }
.instruction-try { border-top: 1px solid var(--rr-border-soft); padding-top: 12px; }
.instruction-try summary { cursor: pointer; font-weight: 600; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 18rem; overflow: auto; margin-block-start: 8px; }
img { display: block; max-width: 100%; max-height: 55dvh; }
.instruction-json :deep(textarea) { box-sizing: border-box; font-family: monospace; overflow-y: auto; }
@media (max-width: 700px) {
  .instruction-filters, .instruction-columns { grid-template-columns: minmax(0, 1fr); }
  nav { max-height: 30dvh; }
}
</style>
