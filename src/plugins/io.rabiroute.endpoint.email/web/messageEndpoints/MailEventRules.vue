<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import { roleRequest, useRoleStore } from '../../../../../ribiwebgui/src/stores/roleStore';
import { browserUuid } from '../../../../../ribiwebgui/src/browserUuid';
import type { GatewayDefinition } from '../../../../../ribiwebgui/src/types';
import {
  mailDraft, mailDraftError, mailOwner, mailRuleFields, mailRules,
  type MailDraft, type MailOwner, type MailRule, type RuleList
} from '../mailEventRules';

const props = defineProps<{ routeId: string; account: string }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const gateways = useGatewayStore();
const roles = useRoleStore();
const owner = shallowRef<MailOwner>();
const page = shallowRef<ReturnType<typeof mailRules>>();
const chosenRole = ref('');
const choices = computed(() => roles.catalogFor('').items.filter(item => !item.error && !item.archivedAt)
  .map(item => ({ title: item.title || item.roleId, value: item.roleId, subtitle: item.roleId })));
const draft = ref<MailDraft>();
const removing = ref('');
const original = computed(() => page.value?.rules.find(item => item.id === draft.value?.id));
const actions = computed(() => [
  { title: t('记录到角色记录'), value: 'record_history' },
  ...(owner.value?.primary || original.value?.action.type === 'deliver_agent'
    ? [{ title: t(original.value?.action.type === 'deliver_agent' ? '通知原有 Agent' : '通知主控 Agent'), value: 'deliver_agent' }] : []),
  { title: t('运行角色脚本'), value: 'run_script' }
]);
const reading = ref(false);
const writing = ref(false);
const busy = computed(() => reading.value || writing.value || gateways.saving);
const error = ref('');
const invalid = ref(false);
const validation = computed(() => draft.value && invalid.value ? mailDraftError(draft.value) : '');
const title = computed(() => t(draft.value ? (draft.value.id ? '编辑收信规则' : '新增收信规则') : '收信规则'));
const changed = '邮箱或关联角色已变化，请重新打开邮箱。';
const unsupported = '请先保存独立的本机邮箱账号。共享路由请前往角色配置。';
const api = (roleId: string) => '/api/roles/' + encodeURIComponent(roleId) + '/automation-rules';
type Mutation = { method: 'POST' | 'PATCH' | 'DELETE'; id: string; body: string; key: string };
const pending = shallowRef<Mutation>();
let lifetime: AbortSignal;

function clearEdit() {
  draft.value = undefined;
  removing.value = '';
  invalid.value = false;
  error.value = '';
}
function edit(rule?: MailRule) {
  clearEdit();
  draft.value = mailDraft(rule);
}
function back() {
  if (draft.value && !pending.value) clearEdit();
  else emit('close');
}
function problem(cause: unknown, fallback: string) {
  const status = (cause as { status?: number })?.status;
  if (status === 401 || status === 403) return t('当前连接无权管理此角色的收信规则。');
  if (status === 412) return t('角色配置已更新，请刷新后重新编辑。');
  return cause instanceof Error && cause.message ? cause.message : t(fallback);
}

async function confirmOwner(signal: AbortSignal, expected?: MailOwner) {
  const { routeId, account } = props;
  const local = () => gateways.isSavedGateway(routeId) && !gateways.isGatewayDirty(routeId)
    ? mailOwner(gateways.gateways, routeId, account) : undefined;
  if (!local()) throw new Error(t(unsupported));
  // The store can hold an old snapshot after another window reassigns a mailbox.
  const data = await roleRequest<{ config: { gateways: GatewayDefinition[] } }>(
    '/gateways?summary=1&includeConfig=1', { signal });
  signal.throwIfAborted();
  const live = mailOwner(data.config.gateways, routeId, account);
  if (!live || local()?.roleId !== live.roleId || (expected && expected.roleId !== live.roleId)) {
    throw new Error(t(changed));
  }
  return live;
}

async function refresh() {
  const signal = lifetime;
  reading.value = true;
  error.value = '';
  try {
    const scope = await confirmOwner(signal, owner.value);
    if (scope.roleId) {
      const result = await roleRequest<RuleList>(api(scope.roleId), { signal });
      signal.throwIfAborted();
      const next = mailRules(result, scope);
      if (!next) throw new Error(t(changed));
      page.value = next;
    } else {
      await roles.loadCatalog('');
      signal.throwIfAborted();
    }
    owner.value = scope;
  } catch (cause) {
    if (signal.aborted) return;
    const status = (cause as { status?: number })?.status;
    if (status === 401 || status === 403 || status === 404 || (cause instanceof Error
      && [t(changed), t(unsupported)].includes(cause.message))) {
      owner.value = undefined;
      page.value = undefined;
    }
    error.value = problem(cause, '无法读取收信规则。');
  } finally { if (!signal.aborted) reading.value = false; }
}

async function associate() {
  const scope = owner.value;
  const roleId = chosenRole.value;
  if (!scope || scope.roleId || busy.value || !choices.value.some(item => item.value === roleId)) return;
  const signal = lifetime;
  writing.value = true;
  error.value = '';
  try {
    await confirmOwner(signal, scope);
    await gateways.associateMessageEndpoint(scope.routeId, roleId);
    if (signal.aborted) return;
    owner.value = { ...scope, roleId };
    await refresh();
  } catch (cause) {
    if (!signal.aborted) error.value = problem(cause, '关联失败，请重试。');
  } finally { if (!signal.aborted) writing.value = false; }
}

function save() {
  const scope = owner.value;
  const form = draft.value;
  if (!scope || !form || !page.value) return;
  invalid.value = true;
  if (validation.value) return;
  const fields = mailRuleFields(form, scope, original.value);
  if (!fields) { error.value = t(changed); return; }
  void change(form.id ? 'PATCH' : 'POST', form.id || 'mail-' + browserUuid(), fields);
}
function change(method: Mutation['method'], id: string, fields?: object) {
  const current = page.value;
  if (busy.value || pending.value || !current || (method !== 'POST' && !current.rules.some(item => item.id === id))) return;
  const body = JSON.stringify({
    expectedRevision: current.revision,
    ...(method === 'POST' ? { rule: { ...fields, id } } : method === 'PATCH' ? { patch: fields } : {})
  });
  return submit({ method, id, body, key: browserUuid() });
}

async function submit(command: Mutation) {
  const scope = owner.value;
  if (!scope?.roleId || busy.value) return;
  const signal = lifetime;
  writing.value = true;
  error.value = '';
  try {
    const live = await confirmOwner(signal, scope);
    if (live.primary !== scope.primary && !pending.value) throw new Error(t(changed));
    const { method, id, body, key } = command;
    const url = api(scope.roleId) + (method === 'POST' ? '' : '/' + encodeURIComponent(id));
    pending.value = command;
    const receipt = await roleRequest<RuleList & { rule?: MailRule; ruleId?: string; deleted?: boolean }>(url, {
      method, body, headers: { 'content-type': 'application/json', 'idempotency-key': key }
    });
    if (signal.aborted) return;
    if (receipt.roleId !== scope.roleId || !receipt.revision ||
      (method === 'DELETE' ? !receipt.deleted || receipt.ruleId !== id : receipt.rule?.id !== id)) {
      throw new Error(t('保存结果待确认。'));
    }
    pending.value = undefined;
    clearEdit();
    const previous = page.value!;
    const rules = previous.rules.filter(item => item.id !== id);
    if (receipt.rule) rules.push(receipt.rule);
    page.value = { ...previous, revision: receipt.revision, rules };
    await refresh();
  } catch (cause) {
    if (signal.aborted) return;
    const { status, mutationOutcome, uncertain } = cause as { status?: number; mutationOutcome?: string; uncertain?: boolean };
    if (status && status >= 400 && status < 500 && !uncertain && mutationOutcome !== 'unknown') pending.value = undefined;
    error.value = pending.value ? t('保存结果待确认。') : problem(cause, '无法保存收信规则。');
  } finally { if (!signal.aborted) writing.value = false; }
}

watch(() => [props.routeId, props.account], (_, __, cleanup) => {
  const controller = new AbortController();
  lifetime = controller.signal;
  cleanup(() => controller.abort());
  owner.value = undefined;
  page.value = undefined;
  chosenRole.value = '';
  pending.value = undefined;
  writing.value = false;
  clearEdit();
  void refresh();
}, { immediate: true });
</script>

<template>
  <section class="mail-events" data-no-i18n :aria-label="title">
    <header class="d-flex align-center ga-1">
      <v-btn icon="mdi-arrow-left" variant="text" size="small" :disabled="writing"
        :aria-label="t(draft ? '返回规则列表' : '返回邮箱账号')" @click="back" />
      <div class="summary flex-grow-1">
        <strong class="text-body-2 font-weight-bold">{{ title }}</strong>
        <div class="text-caption text-truncate text-medium-emphasis" :title="account">{{ account }}</div>
      </div>
      <v-btn v-if="!draft" icon="mdi-refresh" variant="text" size="small" :disabled="busy || !!pending"
        :aria-label="t('刷新收信规则')" @click="refresh" />
    </header>
    <v-progress-linear v-if="reading" indeterminate color="primary" :aria-label="t('刷新收信规则')" />
    <div v-if="error" class="notice text-caption" role="alert">
      <span>{{ error }}</span>
      <v-btn v-if="pending" size="small" variant="text" :disabled="busy" @click="submit(pending)">{{ t('核对结果') }}</v-btn>
    </div>
    <template v-if="owner && !owner.roleId">
      <p class="text-body-2">{{ t('先关联本机角色。该角色的消息规则也会应用到此邮箱。') }}</p>
      <v-autocomplete v-model="chosenRole" :items="choices" :label="t('选择本机角色')" density="compact"
        :no-data-text="t('没有可关联的角色')" hide-details :disabled="busy" />
      <v-btn color="primary" variant="tonal" :loading="writing" :disabled="!chosenRole || busy" @click="associate">{{ t('关联此邮箱') }}</v-btn>
    </template>
    <template v-else-if="owner && page">
      <div v-if="!draft" class="toolbar">
        <span class="text-caption text-truncate" :title="owner.roleId">{{ owner.roleId }}</span>
        <v-btn size="small" prepend-icon="mdi-plus" color="primary" variant="tonal" :disabled="busy || !!pending" @click="edit()">{{ t('新增规则') }}</v-btn>
      </div>
      <form v-if="draft" class="editor" @submit.prevent="save">
        <div class="scroll fields">
          <v-text-field v-model="draft.name" :label="t('规则名称')" hide-details density="compact" :disabled="busy || !!pending" />
          <v-text-field v-model="draft.regex" :label="t('内容匹配（正则表达式）')" hide-details density="compact" :disabled="busy || !!pending" />
          <p class="text-caption text-medium-emphasis">{{ t('匹配发件人、主题、正文或附件名，留空匹配所有新来信。') }}</p>
          <v-autocomplete v-model="draft.action" :label="t('收到邮件时')" :items="actions" hide-details
            density="compact" :disabled="busy || !!pending" />
          <v-text-field v-if="draft.action === 'run_script'" v-model="draft.scriptPath" :label="t('角色脚本路径')"
            placeholder="scripts/mail.py" persistent-placeholder hide-details density="compact" :disabled="busy || !!pending" />
          <v-textarea v-if="draft.action === 'deliver_agent'" v-model="draft.template" :label="t('通知模板（可选）')"
            rows="2" hide-details density="compact" :disabled="busy || !!pending" />
          <v-switch v-model="draft.enabled" :label="t('启用规则')" density="compact" color="primary" hide-details :disabled="busy || !!pending" />
        </div>
        <div v-if="validation" role="alert" class="notice text-caption">{{ t(validation) }}</div>
        <footer class="d-flex justify-end ga-2">
          <v-btn variant="text" size="small" :disabled="busy || !!pending" @click="clearEdit">{{ t('取消') }}</v-btn>
          <v-btn type="submit" size="small" color="primary" :loading="writing" :disabled="busy || !!pending">{{ t('保存规则') }}</v-btn>
        </footer>
      </form>
      <div v-else class="scroll">
        <p v-if="page.partial" class="text-caption text-medium-emphasis">{{ t('部分角色规则无法读取或编号重复，已跳过。') }}</p>
        <div v-if="!page.rules.length" class="empty text-body-2" role="status">
          <v-icon icon="mdi-email-outline" size="30" />
          <span>{{ t('此邮箱还没有专属收信规则') }}</span>
        </div>
        <div v-for="rule in page.rules" :key="rule.id" class="row">
          <template v-if="removing === rule.id">
            <div class="text-body-2">{{ t('移除规则“{name}”？').replace('{name}', rule.name || rule.id) }}</div>
            <div class="d-flex justify-end ga-1">
              <v-btn size="small" variant="text" :disabled="busy || !!pending" @click="removing = ''">{{ t('取消') }}</v-btn>
              <v-btn color="error" size="small" variant="tonal" :disabled="busy || !!pending" @click="change('DELETE', rule.id)">{{ t('确认移除') }}</v-btn>
            </div>
          </template>
          <div v-else class="d-flex align-center ga-1">
            <v-switch :model-value="rule.enabled !== false" :disabled="busy || !!pending" :aria-label="t('启用规则') + ' ' + (rule.name || rule.id)"
              density="compact" color="primary" hide-details class="flex-grow-0" @update:model-value="value => change('PATCH', rule.id, { enabled: value === true })" />
            <button class="summary flex-grow-1" type="button" :disabled="busy || !!pending" @click="edit(rule)">
              <span class="text-body-2 text-truncate">{{ rule.name || rule.id }}</span>
              <span class="text-caption text-medium-emphasis text-truncate">{{ t(rule.action.type === 'run_script' ? '运行角色脚本' : rule.action.type === 'deliver_agent' ? '通知 Agent' : '记录到角色记录') }}</span>
            </button>
            <v-btn variant="text" icon="mdi-pencil-outline" size="small" :disabled="busy || !!pending"
              :aria-label="t('编辑收信规则') + ' ' + (rule.name || rule.id)" @click="edit(rule)" />
            <v-btn variant="text" icon="mdi-trash-can-outline" size="small" :disabled="busy || !!pending"
              :aria-label="t('移除收信规则') + ' ' + (rule.name || rule.id)" @click="removing = rule.id" />
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.mail-events, .editor { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.mail-events { width: 100%; height: clamp(220px, 100dvh - 212px, 384px); color: var(--rr-text); overflow-wrap: anywhere; }
.summary { min-width: 0; text-align: start; color: inherit; }
.summary span { display: block; }
.notice, .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.notice { color: var(--rr-error-text); }
.notice span { max-height: 5em; overflow: auto; }
.scroll, .editor { flex: 1; min-height: 0; }
.scroll { overflow: auto; overscroll-behavior: contain; border-block: thin solid var(--rr-border); }
.fields { display: grid; align-content: start; grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 10px 2px; }
.row { padding: 6px 0; }
.row + .row { border-top: thin solid var(--rr-border-soft); }
.empty { display: grid; align-content: center; justify-items: center; gap: 8px; min-height: 80%; color: var(--rr-muted); }
</style>
