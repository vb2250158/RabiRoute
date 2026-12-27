<script setup lang="ts">
import { computed, inject, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { copyTextToClipboard } from '../../../../../ribiwebgui/src/clipboard';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import { sharedDirectoryKey, sharedError, workspaceRequest, type SharedSpace, type SharedGrant, type SharedPerson,
  type ScopeKind, type SharedCatalog } from '../persona/sharedAgentWorkspaces';

const props = defineProps<{ space?: SharedSpace; count: number }>();
const emit = defineEmits<{ select: [id: string] }>();
const { t } = useI18n();
const { list, refresh, unavailable } = inject(sharedDirectoryKey)!;
const modal = ref<'create' | 'join' | 'invite' | 'manage' | 'add'>();
const titles = { create: '创建共享工作区', join: '加入共享工作区', invite: '邀请成员', manage: '管理共享工作区', add: '添加共享来源' };
const kinds = { project: '工作区', thread: '单条会话', agent: '整个 Agent 端' };
const name = ref(''), code = ref(''), copied = ref(false);
const preview = ref<{ name: string; creator: string; count: number; joined: boolean }>();
const busy = ref(false), error = ref(''), pending = ref<{ text: string; action: string; fields: object }>();
const address = ref(''), sourceId = ref(''), kind = ref<ScopeKind>('project'), filter = ref(''), canSend = ref(false);
const fetching = ref(false), sources = shallowRef<SharedCatalog[]>([]);
const computers = computed(() => list.value.computers.map(pc => ({ value: pc.address,
  title: pc.name + (pc.local ? ' · ' + t('本机') : '') + (pc.online ? '' : ' · ' + t('离线')), props: { disabled: !pc.online } })));
const endpoints = computed(() => sources.value.map(row => ({ title: row.computer + ' · ' + row.label, value: row.sourceId })));
const source = computed(() => sources.value.find(row => row.sourceId === sourceId.value));
type Pick = { sourceId: string; kind: ScopeKind; key: string; title: string; description: string; provider: string; enabled: boolean };
const selection = ref<Pick[]>([]);
const choices = computed<Pick[]>(() => {
  const agent = source.value;
  if (!agent) return [];
  const item = (key: string, title: string, description: string, enabled: boolean): Pick =>
    ({ sourceId: agent.sourceId, kind: kind.value, key, title, description, provider: agent.provider, enabled });
  const projects = new Map(agent.projects.map(p => [p.key, p]));
  const rows = kind.value === 'project' ? agent.projects.map(p => item(p.key, p.name, p.path + ' · ' + p.count + ' ' + t('个会话'), agent.canSend))
    : kind.value === 'thread' ? agent.threads.map(s => item(s.key, s.name, [projects.get(s.projectKey || '')?.name,
      s.updatedAt?.slice(0, 10), !s.canSend && t('仅查看')].filter(Boolean).join(' · '), s.canSend))
    : [item(agent.key, agent.label, t('包含此端当前和以后新增的所有可用会话'), agent.canSend)];
  const needle = filter.value.trim().toLowerCase();
  return !needle ? rows : rows.filter(row => (row.title + ' ' + row.description).toLowerCase().includes(needle));
});
const picked = computed(() => new Set(selection.value.map(item => item.key)));
function toggle(item: Pick) {
  if (picked.value.has(item.key)) selection.value = selection.value.filter(p => p.key !== item.key);
  else if (selection.value.length < 100) selection.value = [...selection.value, item];
}
const wide = computed(() => selection.value.some(row => row.kind !== 'thread'));
const writable = computed(() => selection.value.some(row => row.enabled));
let catalogJob: AbortController | undefined;
async function loadSources() {
  catalogJob?.abort(); sourceId.value = ''; sources.value = []; error.value = '';
  if (!address.value) return;
  const job = catalogJob = new AbortController();
  fetching.value = true;
  try {
    const data = await workspaceRequest<{ sources: SharedCatalog[] }>('catalog', { address: address.value }, job.signal);
    if (job.signal.aborted) return;
    sources.value = data.sources;
    sourceId.value = sources.value[0]?.sourceId || '';
    if (!source.value?.projects.length) kind.value = 'thread';
  } catch (e) { if (!job.signal.aborted) error.value = sharedError(e); }
  finally { if (catalogJob === job) fetching.value = false; }
}
watch(address, () => { selection.value = []; canSend.value = false; if (modal.value === 'add') void loadSources(); });
watch([kind, sourceId], () => { filter.value = ''; });
watch(code, () => { preview.value = undefined; copied.value = false; });
watch(() => props.space?.id, () => { if (!busy.value) close(); });
onScopeDispose(() => catalogJob?.abort());
function close() {
  catalogJob?.abort(); modal.value = undefined; code.value = ''; pending.value = undefined; error.value = '';
  address.value = ''; selection.value = []; canSend.value = false; fetching.value = false;
}
function open(view: NonNullable<typeof modal.value>) {
  close(); name.value = ''; preview.value = undefined; modal.value = view;
  if (view === 'add') {
    kind.value = 'project';
    address.value = list.value.computers.find(pc => pc.online && pc.local)?.address || list.value.computers.find(pc => pc.online)?.address || '';
  }
}
defineExpose({ open });
async function perform(action: string, fields: object = {}) {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    const result = await workspaceRequest<{ spaceId?: string; code?: string; name: string; creator: string; count: number; joined: boolean }>(
      action, { ...(action === 'create' || action === 'join' || action === 'preview' ? {} : { spaceId: props.space?.id }), ...fields });
    if (action === 'preview') { preview.value = result; return; }
    if (action === 'invite') code.value = result.code || '';
    if (action === 'revokeInvite') code.value = '';
    pending.value = undefined;
    if (!['invite', 'removeMember', 'removeSource', 'revokeInvite'].includes(action)) close();
    await refresh(true);
    if (action === 'create' || action === 'join' || action === 'delete' || action === 'leave') emit('select', result.spaceId || list.value.spaces[0]?.id || '');
  } catch (e) { error.value = sharedError(e); pending.value = undefined; }
  finally { busy.value = false; }
}
function removeMember(person: SharedPerson) {
  pending.value = { action: 'removeMember', fields: { memberId: person.id }, text: t('移除成员并撤下该成员分享的全部来源') + ' · ' + person.name };
}
function removeGrant(grant: SharedGrant) {
  pending.value = { action: 'removeSource', fields: { grantId: grant.id }, text: t('停止共享此来源，原会话将保留') + ' · ' + grant.name };
}
function add() {
  void perform('add', { address: address.value, choices: selection.value.map(({ sourceId, kind, key }) => ({ sourceId, kind, key })),
    canSend: canSend.value && writable.value });
}
async function copy() {
  try { await copyTextToClipboard(code.value); copied.value = true; }
  catch { error.value = t('复制失败，请手动复制邀请码。'); }
}
</script>

<template>
  <div class="shared-toolbar">
    <v-icon icon="mdi-account-group-outline" color="primary" size="22" />
    <v-autocomplete v-if="list.spaces.length" class="space-select" :aria-label="t('切换共享工作区')" density="compact" hide-details
      :model-value="space?.id" :items="list.spaces" item-title="name" item-value="id" @update:model-value="$event && emit('select', $event)" />
    <strong v-else>{{ t('共享工作区') }}</strong>
    <v-btn variant="text" size="small" icon="mdi-plus" :aria-label="t('创建共享工作区')" :title="t('创建共享工作区')" @click="open('create')" />
    <v-btn variant="text" size="small" prepend-icon="mdi-login" @click="open('join')">{{ t('加入') }}</v-btn>
    <div class="spacer" />
    <template v-if="space">
      <span class="stats">{{ count }} {{ t('个会话') }}</span>
      <v-btn variant="text" size="small" prepend-icon="mdi-account-multiple-outline" @click="open('manage')">{{ t('管理') }} · {{ space.members.length }}</v-btn>
      <v-btn v-if="space.admin" variant="tonal" color="primary" size="small" prepend-icon="mdi-account-plus-outline" @click="open('invite')">{{ t('邀请') }}</v-btn>
      <v-btn color="primary" variant="flat" size="small" prepend-icon="mdi-plus" @click="open('add')">{{ t('添加来源') }}</v-btn>
    </template>
  </div>
  <v-dialog :model-value="!!modal" :persistent="busy" :max-width="modal === 'add' ? 720 : 540" scrollable
    :aria-label="modal && t(titles[modal])" @update:model-value="!$event && close()">
    <v-card v-if="modal" class="space-dialog">
      <v-card-title class="dialog-head">
        <span>{{ t(titles[modal]) }}</span><v-btn variant="text" size="small" icon="mdi-close" :disabled="busy" :aria-label="t('关闭')" @click="close" />
      </v-card-title>
      <v-card-text>
        <v-alert v-if="error" type="warning" variant="tonal" density="compact" class="mb-3">{{ t(error) }}</v-alert>
        <template v-if="modal === 'create'">
          <v-text-field v-model="name" :label="t('工作区名称')" :placeholder="t('例如，官网改版')" autofocus maxlength="80" hide-details @keydown.enter="name.trim() && perform('create', { name })" />
          <p>{{ t('创建后可添加多个 Agent 工作区或单独的会话，再邀请朋友加入。') }}</p>
        </template>
        <template v-else-if="modal === 'join'">
          <v-text-field v-model="code" :label="t('邀请码')" autofocus autocomplete="off" hide-details @keydown.enter="code.trim() && perform('preview', { code })" />
          <p v-if="preview" data-no-i18n><strong>{{ preview.name }}</strong> · {{ preview.creator }} · {{ preview.count }} {{ t('位成员') }}</p>
          <p v-if="preview">{{ t(preview.joined ? '你已加入这个工作区。' : '加入后成员可以看到你的账号名称。只有主动添加的来源会被共享。') }}</p>
        </template>
        <template v-else-if="modal === 'invite' && space">
          <strong data-no-i18n>{{ space.name }}</strong>
          <p>{{ t('将一次性邀请码发给朋友。对方登录同一 RabiLink 服务器后，在共享工作区点「加入」。') }}</p>
          <v-text-field v-if="code" :model-value="code" :label="t('一次性邀请码')" readonly hide-details class="mt-3" />
          <p v-if="space.hasInvite && !code">{{ t('已有未使用的邀请码。生成新码会让上一个失效。') }}</p>
        </template>
        <template v-else-if="modal === 'manage' && space">
          <h3 data-no-i18n>{{ space.name }}</h3>
          <p>{{ t('工作区成员') }} · {{ space.members.length }}</p>
          <div v-for="person in space.members" :key="person.id" class="manage-row">
            <v-avatar color="primary" variant="tonal" size="30">{{ Array.from(person.name)[0] }}</v-avatar>
            <bdi data-no-i18n>{{ person.name }}</bdi><small>{{ person.creator ? t('创建者') : '' }} {{ person.mine ? t('我') : '' }}</small>
            <v-btn v-if="space.admin && !person.mine" size="small" variant="text" color="error" @click="removeMember(person)">{{ t('移除') }}</v-btn>
          </div>
          <p>{{ t('共享来源') }} · {{ space.grants.length }}</p>
          <div v-for="grant in space.grants" :key="grant.id" class="manage-row">
            <AgentAvatar :provider="grant.provider" :size="28" />
            <div class="summary"><bdi data-no-i18n>{{ grant.name }}</bdi><small>{{ [grant.owner.name, grant.device, grant.label, t(kinds[grant.kind]),
              t(grant.canSend ? '可发言' : '仅查看'), unavailable.includes(grant.id) && t('暂不可用')].filter(Boolean).join(' · ') }}</small></div>
            <v-btn v-if="space.admin || grant.owner.mine" variant="text" size="small" @click="removeGrant(grant)">{{ t('撤下') }}</v-btn>
          </div>
          <p v-if="!space.grants.length">{{ t('每位成员都可以添加自己电脑上的来源。') }}</p>
        </template>
        <template v-else-if="modal === 'add' && space">
          <div class="picker-row">
            <v-autocomplete v-model="address" :label="t('我的电脑')" :items="computers" density="compact" hide-details />
            <v-autocomplete v-model="sourceId" :label="t('Agent 端')" :items="endpoints" density="compact" hide-details :loading="fetching" />
          </div>
          <v-alert v-if="!address" type="info" variant="tonal" density="compact" class="mt-3">{{ t('请在你的电脑上登录同一个 RabiLink 账号，并保持在线。') }}</v-alert>
          <v-progress-linear v-else-if="fetching" indeterminate class="my-3" />
          <div v-else-if="!sources.length" class="py-4">{{ t('没有可读取历史的 Agent 会话。') }}<v-btn variant="text" size="small" @click="loadSources">{{ t('刷新') }}</v-btn></div>
          <template v-else>
            <v-tabs v-model="kind" color="primary" density="compact" class="my-3"><v-tab v-for="(title, value) in kinds" :key="value" :value="value">{{ t(title) }}</v-tab></v-tabs>
            <v-text-field v-if="kind !== 'agent'" v-model="filter" prepend-inner-icon="mdi-magnify" :placeholder="t('搜索工作区、路径或会话')" :aria-label="t('搜索工作区、路径或会话')" hide-details density="compact" />
            <div class="choice-list">
              <v-virtual-scroll v-if="choices.length" :items="choices" :item-height="56" :height="Math.min(224, choices.length * 56)">
                <template #default="{ item }">
                  <button type="button" class="choice" :aria-pressed="picked.has(item.key)" @click="toggle(item)">
                    <v-icon :icon="picked.has(item.key) ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline'" size="19" />
                    <span class="summary"><bdi data-no-i18n>{{ item.title }}</bdi><small data-no-i18n :title="item.description">{{ item.description }}</small></span>
                  </button>
                </template>
              </v-virtual-scroll>
              <p v-else>{{ t('没有匹配项，可切换 Agent 端或选择单条会话。') }}</p>
            </div>
            <small v-if="source && !source.complete">{{ t('当前只列出已同步的会话。') }}</small>
          </template>
          <div class="chips"><v-chip v-for="item in selection" :key="item.key" size="small" closable @click:close="toggle(item)">
            <span data-no-i18n>{{ item.provider }} · {{ item.title }}</span>
          </v-chip></div>
          <v-checkbox v-model="canSend" :disabled="!writable" :label="t('允许成员向原会话发言')" color="primary" hide-details density="compact" />
          <p>{{ t(wide ? '成员可看到所选范围内已有和新增的会话，包括历史消息。' : '成员可查看所选会话的历史和后续消息。') }}
            {{ t(canSend && writable ? '发送的指令会由原电脑上的 Agent 执行，请只开放给信任的成员。' : '仅查看，不授予电脑控制权限。') }}</p>
        </template>
      </v-card-text>
      <v-card-actions v-if="pending" class="confirm-bar">
        <span>{{ pending.text }}</span>
        <v-btn :disabled="busy" @click="pending = undefined">{{ t('取消') }}</v-btn>
        <v-btn color="error" variant="tonal" :loading="busy" @click="perform(pending.action, pending.fields)">{{ t('确认') }}</v-btn>
      </v-card-actions>
      <v-card-actions v-else>
        <template v-if="modal === 'manage' && space">
          <v-btn color="error" size="small" @click="pending = {action: space.admin ? 'delete' : 'leave', fields: {},
            text: t(space.admin ? '解散后所有人都将失去共享访问，原会话保留。' : '退出后，你分享的来源将一并撤下。')}">{{ t(space.admin ? '解散工作区' : '退出工作区') }}</v-btn>
          <v-spacer /><v-btn color="primary" @click="open('add')">{{ t('添加来源') }}</v-btn>
        </template>
        <template v-else-if="modal === 'invite' && space">
          <v-btn v-if="space.hasInvite" color="error" :disabled="busy" @click="perform('revokeInvite')">{{ t('撤销邀请码') }}</v-btn><v-spacer />
          <v-btn v-if="code" color="primary" variant="flat" @click="copy">{{ t(copied ? '已复制' : '复制邀请码') }}</v-btn>
          <v-btn v-else color="primary" variant="flat" :loading="busy" @click="perform('invite')">{{ t(space.hasInvite ? '重新生成' : '生成邀请码') }}</v-btn>
        </template>
        <template v-else>
          <v-btn variant="text" :disabled="busy" @click="close">{{ t('取消') }}</v-btn>
          <v-btn v-if="modal === 'create'" color="primary" variant="flat" :loading="busy" :disabled="!name.trim()" @click="perform('create', { name })">{{ t('创建') }}</v-btn>
          <v-btn v-if="modal === 'join'" color="primary" variant="flat" :loading="busy" :disabled="!code.trim() || preview?.joined"
            @click="perform(preview ? 'join' : 'preview', { code })">{{ t(preview ? '确认加入' : '查看邀请') }}</v-btn>
          <v-btn v-if="modal === 'add'" color="primary" variant="flat" :loading="busy" :disabled="!selection.length || fetching" @click="add">
            {{ t('添加到工作区') }} · {{ selection.length }}
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.shared-toolbar,.dialog-head,.picker-row,.manage-row,.choice,.chips,.confirm-bar{display:flex;align-items:center;gap:8px;min-width:0}
.space-dialog{container:workspace-dialog / inline-size;}
.shared-toolbar{flex-wrap:wrap;padding:6px 10px 8px;border-bottom:1px solid var(--rr-border-faint);background:rgba(var(--v-theme-on-surface),.02)}
.space-select{flex:0 1 248px;min-width:124px}
.spacer{flex:1}
.stats,.space-dialog small,.space-dialog p{color:var(--rr-muted);font-size:var(--rr-text-sm,13px);line-height:1.55}
.dialog-head{justify-content:space-between}
.space-dialog p{margin-top:12px}
.manage-row{padding:9px 0;border-bottom:1px solid var(--rr-border-faint)}
.manage-row>bdi,.summary{min-width:0;flex:1;overflow-wrap:anywhere}
.summary{display:grid}
.summary>*{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.picker-row>*{flex:1;min-width:0}
.choice-list{margin-top:8px}
.choice{width:100%;height:56px;text-align:start;border-radius:6px;padding:6px 8px;font-size:14px}
.choice:hover,.choice[aria-pressed="true"]{background:var(--rr-accent-surface)}
.choice[aria-pressed="true"] .v-icon{color:rgb(var(--v-theme-primary))}
.chips{flex-wrap:wrap;margin:6px 0;max-height:94px;overflow:auto}
.chips span{max-width:200px;overflow:hidden;text-overflow:ellipsis}
.confirm-bar span{flex:1;overflow-wrap:anywhere;margin-inline-start:8px;font-size:13px}
@container shared-history (max-width: 760px) {
  .space-select{flex:1 1 140px}
  .stats,.spacer{display:none}
  .shared-toolbar{gap:4px}
}
@container workspace-dialog (max-width: 480px) {
  .picker-row{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
}
</style>
