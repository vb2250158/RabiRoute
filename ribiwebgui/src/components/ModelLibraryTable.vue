<script setup lang="ts" generic="T extends ModelLibraryRow">
import { computed, defineAsyncComponent, ref, shallowRef } from "vue";
import ModelUsage from "./ModelUsage.vue";
import ModelLibraryTags from "./ModelLibraryTags.vue";
import { useI18n } from "../i18n/index";
import { videoWorkflowApiUsage } from "./modelLibraryPresentation";
import type { ApiModelLibraryRow, CliModelLibraryRow, ModelLibraryRow, ModelLibraryCapability, ModelLibraryLabels } from "./modelLibraryPresentation";
import type { ModelServiceRow } from "./modelServiceList";

import { antigravityCliProviderId } from "../antigravityCliModelService";
const AntigravityQuota = defineAsyncComponent(() => import("./AntigravityQuota.vue"));
const ModelQuota = defineAsyncComponent(() => import("./ModelQuota.vue"));
const props = defineProps<{
  services?: readonly ModelServiceRow[];
  codexQuotaRevision?: number;
  rows: readonly T[];
  labels: ModelLibraryLabels;
  loading?: boolean;
  usageKind?: string;
  deviceId?: string;
  apiRows?: readonly ApiModelLibraryRow[];
  cliRows?: readonly CliModelLibraryRow[];
}>();
type RowEntry = { type: "local"; row: T } | { type: "api"; row: ApiModelLibraryRow }
  | { type: "cli"; row: CliModelLibraryRow } | { type: "service"; row: ModelServiceRow };
const showSize = computed(() => Boolean(props.services) || props.rows.length > 0);
const entries = computed<RowEntry[]>(() => [
  ...props.rows.map(row => ({ type: "local" as const, row })),
  ...(props.cliRows ?? []).map(row => ({ type: "cli" as const, row })),
  ...(props.services ?? []).map(row => ({ type: "service" as const, row })),
  ...(props.apiRows ?? []).map(row => ({ type: "api" as const, row }))
]);
const emit = defineEmits<{ accounts: [provider: "codex" | "workbuddy", accountId?: string]; codexRemoved: [empty: boolean]; apiDetails: [id: string, modelId?: string]; cliDetails: [id: string] }>();
defineSlots<{ action(props: { row: T }): unknown }>();

const { isEnglish } = useI18n();
const open = ref(false);
const selectedModel = shallowRef<ModelLibraryRow>();
const selectedWorkflowId = ref<string>();
const usageOpen = ref(false);
const selected = shallowRef<{ model: string; sourceUrl?: string; ability: ModelLibraryCapability }>();
let trigger: HTMLElement | null = null;

function showService(row: ModelServiceRow) {
  if (row.api) emit("apiDetails", row.api.id);
  else if (row.cli) emit("cliDetails", row.cli.id);
}

function showAbility(row: ModelLibraryRow, ability: ModelLibraryCapability, event: Event) {
  trigger = event.currentTarget as HTMLElement;
  selected.value = { model: row.name, sourceUrl: ability.sourceUrl ?? row.sourceUrl, ability };
  open.value = true;
}

function showUsage(row: ModelLibraryRow, event: Event, workflowId?: string) {
  trigger = event.currentTarget as HTMLElement;
  selectedModel.value = row;
  selectedWorkflowId.value = workflowId ?? row.workflows?.matches[0]?.id;
  usageOpen.value = true;
}

function restoreFocus() {
  trigger?.focus();
  trigger = null;
  selected.value = undefined;
  selectedModel.value = undefined;
  selectedWorkflowId.value = undefined;
}
</script>

<template>
  <div v-if="entries.length" v-show="!services || services.some(service => service.visible)" class="model-table-shell" :class="{ 'service-list': !!services }" tabindex="0" role="region" :aria-label="labels.modelLibrary">
    <table class="model-table">
      <thead>
        <tr>
          <th scope="col" class="model-column">{{ services ? (isEnglish ? "Service name" : "服务名称") : labels.model }}</th>
          <th v-if="!services" scope="col" class="type-column" :class="{ 'model-provider': apiRows?.length }">{{ isEnglish ? "Model type" : "模型类型" }}</th>
          <th scope="col" class="capability-column">{{ services ? (isEnglish ? "Capabilities and models" : "能力与模型") : labels.capability }}</th>
          <th v-if="showSize" scope="col" class="size-column" :class="{ 'model-size': !services }">{{ services ? (isEnglish ? "Quota" : "额度") : labels.size }}</th>
          <th scope="col" class="action-column">{{ labels.action }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="{ type, row } in entries" :key="type + ':' + row.id">
          <tr v-show="type !== 'service' || row.visible" class="model-row">
            <td><div class="model-table-name">
              <template v-if="type === 'service'">
                <button type="button" class="model-name-button" aria-haspopup="dialog" @click="showService(row)">{{ row.name }}</button>
                <div class="service-access">
                  <button v-if="row.api" type="button" aria-haspopup="dialog" :aria-label="row.name + (isEnglish ? ' · Supports API' : ' · 支持 API')"
                    @click="emit('apiDetails', row.api.id)">
                    <v-icon icon="mdi-api" size="16" />{{ isEnglish ? "Supports API" : "支持 API" }}
                  </button>
                  <button v-if="row.cli" type="button" aria-haspopup="dialog" :aria-label="row.name + (isEnglish ? ' · Supports CLI' : ' · 支持 CLI')"
                    @click="emit('cliDetails', row.cli.id)">
                    <v-icon icon="mdi-console" size="15" />{{ isEnglish ? "Supports CLI" : "支持 CLI" }}
                  </button>
                </div>
                <span v-if="row.api?.arkIssue" class="text-warning">
                  <v-icon icon="mdi-alert-circle-outline" size="14" /> {{ row.api.arkIssue }}
                </span>
                <span v-if="row.cli?.refreshError || row.cli?.ready === false" class="text-warning">
                  {{ row.cli.refreshError ? (isEnglish ? "CLI refresh failed" : "CLI 刷新失败") : (isEnglish ? "CLI not ready" : "CLI 未就绪") }}
                </span>
              </template>
              <button v-else-if="type === 'api'" type="button" class="model-name-button" aria-haspopup="dialog"
                @click="emit('apiDetails', row.serviceId ?? row.id, row.modelServiceId ?? row.modelId)">{{ row.name }}</button>
              <button v-else-if="usageKind || row.workflows" type="button" class="model-name-button" aria-haspopup="dialog" @click="showUsage(row, $event)">{{ row.name }}</button>
              <strong v-else>{{ row.name }}</strong>
              <code v-if="type !== 'service' && !row.workflows && (type === 'local' ? row.id : row.modelId)">{{ type === 'local' ? row.id : row.modelId }}</code>
            </div></td>
            <td v-if="type !== 'service'">
              {{ type === "api" ? "API" : type === "cli" ? "CLI" : isEnglish ? "Local" : "本地模型" }}
              <span v-if="type === 'api' && row.serviceName" class="model-service-name">{{ row.serviceName }}</span>
              <span v-if="type === 'api' && row.catalogReference" class="model-service-name">
                {{ row.providerAccountId ? (isEnglish ? "Reference only" : "仅供查看") : (isEnglish ? "Official catalog · access unverified" : "官方目录 · 权限待确认") }}
              </span>
            </td>
            <td>
              <template v-if="type === 'service'">
                <div v-if="row.counts.length || !row.references" class="service-counts">
                  <span v-for="item in row.counts" :key="item.kind">
                    <v-icon :icon="item.icon" size="16" />
                    <span><strong>{{ item.count }}</strong> {{ item.label }}</span>
                  </span>
                  <span v-if="!row.counts.length && loading" class="service-reference" role="status">
                    <v-progress-circular indeterminate size="14" width="2" color="primary" />
                    {{ isEnglish ? "Reading model catalog…" : "正在读取模型目录…" }}
                  </span>
                  <span v-if="!row.counts.length && !loading">{{ isEnglish ? "No models listed" : "暂无模型" }}</span>
                </div>
                <div v-if="row.references" class="service-counts service-reference">
                  <span><v-icon icon="mdi-book-open-outline" size="16" />{{ isEnglish ? "Reference only" : "仅供查看" }}</span>
                  <span v-for="item in row.referenceCounts" :key="item.kind">
                    <v-icon :icon="item.icon" size="16" />
                    <span><strong>{{ item.count }}</strong> {{ item.label }}</span>
                  </span>
                </div>
              </template>
              <ModelLibraryTags v-else :name="row.name" :abilities="row.abilities"
                :cli="type === 'api' ? row.catalog : row.workflows ? { count: row.workflows.count, models: row.workflows.matches } : undefined"
                @ability="(ability, event) => showAbility(row, ability, event)"
                @cli-details="(modelId, event) => type === 'api' ? emit('apiDetails', row.serviceId ?? row.id, modelId) : showUsage(row, event, modelId)" />
            </td>
            <td v-if="showSize" class="model-table-size">
              <template v-if="type === 'service'">
                <ModelQuota v-if="row.api?.quotaSource"
                  :key="(row.api.quotaSource === 'codex-subscription' || row.api.quotaSource === 'workbuddy-http') ? codexQuotaRevision : `${deviceId ?? ''}:${row.api.connectionId ?? ''}`"
                  @accounts="(provider, accountId) => emit('accounts', provider, accountId)"
                  @codex-removed="emit('codexRemoved', $event)"
                  :service-name="row.name" :source="row.api.quotaSource" :connection-id="row.api.connectionId" :device-id="deviceId" :fallback-url="row.api.quotaUrl" />
                <AntigravityQuota v-else-if="!deviceId && row.cli?.id === antigravityCliProviderId" />
                <a v-else-if="row.api?.quotaUrl" :href="row.api.quotaUrl" target="_blank" rel="noreferrer" class="model-quota-link">
                  {{ isEnglish ? "Check usage" : "查看用量" }} <v-icon size="12">mdi-open-in-new</v-icon>
                </a>
                <span v-else>{{ isEnglish ? "Quota not provided" : "未提供额度" }}</span>
              </template>
              <template v-else>{{ row.size }}</template>
            </td>
            <td>
              <v-btn v-if="type === 'service'" variant="tonal" color="primary" size="small"
                :aria-label="row.name + (isEnglish ? ' · Details' : ' · 详情')" aria-haspopup="dialog"
                @click="showService(row)">{{ isEnglish ? "Details" : "详情" }}</v-btn>
              <v-btn v-else-if="type === 'api'" variant="text" size="small" :aria-label="row.name + ' · ' + labels.action" aria-haspopup="dialog"
                @click="emit('apiDetails', row.serviceId ?? row.id, row.modelServiceId ?? row.modelId)">{{ isEnglish ? "View" : "查看" }}</v-btn>
              <v-btn v-else-if="type === 'cli' || row.workflows" variant="text" size="small" @click="showUsage(row, $event)">{{ isEnglish ? "Details" : "详情" }}</v-btn>
              <slot v-else name="action" :row="row" />
            </td>
          </tr>
          <tr v-if="type !== 'service' && row.error"><td :colspan="showSize && !services ? 5 : 4"><v-alert type="error" density="compact" variant="tonal">{{ row.error }}</v-alert></td></tr>
        </template>
      </tbody>
    </table>
  </div>
  <v-empty-state v-else-if="!loading && !services" icon="mdi-cube-off-outline" :title="labels.empty" />

  <v-dialog v-model="usageOpen" max-width="600" scrollable :aria-label="selectedModel?.name" @after-leave="restoreFocus">
    <v-card v-if="selectedModel" :title="selectedModel.name" :subtitle="selectedModel.workflows?.count ?? selectedModel.id">
      <v-card-text v-if="selectedModel.workflows">
        <p class="text-body-2 mb-3">{{ videoWorkflowApiUsage(isEnglish) }}</p>
        <v-list density="compact">
          <template v-for="workflow in selectedModel.workflows.models" :key="workflow.id">
            <v-list-item :title="workflow.name" :subtitle="workflow.id" :active="selectedWorkflowId === workflow.id"
              :aria-expanded="selectedWorkflowId === workflow.id"
              @click="selectedWorkflowId = selectedWorkflowId === workflow.id ? undefined : workflow.id" />
            <section v-if="selectedWorkflowId === workflow.id" class="model-workflow-details" :aria-label="workflow.name">
              <p>{{ workflow.runtime }} · {{ workflow.size }}</p>
              <dl>
                <template v-for="ability in workflow.abilities" :key="ability.id">
                  <dt>{{ ability.label }}</dt>
                  <dd>{{ ability.description }}<template v-if="ability.detail"><br />{{ ability.detail }}</template></dd>
                </template>
              </dl>
              <v-btn v-if="workflow.sourceUrl" variant="text" size="small" append-icon="mdi-open-in-new" :href="workflow.sourceUrl" target="_blank" rel="noreferrer">{{ labels.source }}</v-btn>
              <ModelUsage v-if="usageKind" :key="workflow.id" :kind="usageKind" :model-id="workflow.id" :device-id="deviceId ?? ''" />
            </section>
          </template>
        </v-list>
      </v-card-text>
      <v-card-text v-else-if="usageKind"><ModelUsage :kind="usageKind" :model-id="selectedModel.id" :device-id="deviceId ?? ''" /></v-card-text>
      <v-card-actions><v-spacer /><v-btn variant="text" @click="usageOpen = false">{{ isEnglish ? "Close" : "关闭" }}</v-btn></v-card-actions>
    </v-card>
  </v-dialog>

  <v-dialog v-model="open" max-width="560" :aria-label="selected?.ability.label" @after-leave="restoreFocus">
    <v-card v-if="selected" :title="selected.ability.label" :subtitle="selected.model">
      <v-card-text>
        <p class="model-ability-description">{{ selected.ability.description }}</p>
        <p v-if="selected.ability.detail" class="model-ability-detail">{{ selected.ability.detail }}</p>
      </v-card-text>
      <v-card-actions>
        <v-btn v-if="selected.sourceUrl" variant="text" append-icon="mdi-open-in-new" :href="selected.sourceUrl" target="_blank" rel="noreferrer">{{ labels.source }}</v-btn>
        <v-spacer /><v-btn variant="text" @click="open = false">{{ labels.close }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.model-table-shell { container: model-table / inline-size; }
.model-table-shell { overflow-x: auto; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); background: var(--rr-surface); }
.model-table-shell:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }
.model-table { width: 100%; min-width: 680px; border-collapse: collapse; table-layout: fixed; }
.model-table th { padding: 12px 16px; color: var(--rr-muted); background: var(--rr-subtle); font-size: 12px; font-weight: 600; text-align: left; white-space: nowrap; }
.model-table td { padding:16px; border-top:1px solid var(--rr-border-faint); color:var(--rr-muted); font-size: 13px; vertical-align: middle; }
.model-row:hover { background: var(--rr-subtle); }
.model-column { width: 18%; }
.type-column { width: 11%; }
.type-column.model-provider { width: 20%; }
.model-service-name { display: block; overflow-wrap: anywhere; color: var(--rr-muted); }
.capability-column { width: 34%; }
.size-column { width: 26%; }
.size-column.model-size { width: 14%; }
.action-column { width: 11%; }
.model-table-name { display:grid; min-width:0; gap:6px; }
.model-table-name strong { color: var(--rr-heading); font-size: 15px; line-height: 1.3; overflow-wrap: anywhere; }
.model-name-button { justify-self:start; text-align:start; color:var(--rr-heading); font-weight:600; font-size:16px; overflow-wrap: anywhere; }
.model-name-button:hover, .model-name-button:focus-visible { text-decoration: underline; }
.model-table-name code { color:var(--rr-muted); font-size:12px; overflow-wrap: anywhere; }
.model-workflow-details { padding: 10px 16px; border-inline-start: 2px solid var(--rr-border); overflow-wrap: anywhere; }
.model-workflow-details dt { margin-top: 10px; font-weight: 700; }
.model-workflow-details dd { margin: 0; white-space: pre-line; }
.model-quota-link { color:var(--rr-accent-text); text-decoration: none; }
.model-quota-link:hover, .model-quota-link:focus-visible { text-decoration: underline; }
.model-table td:last-child, .model-table th:last-child { text-align: right; }
.service-list .model-table th { font-size: var(--rr-text-xs); font-weight: var(--rr-weight-strong); background: var(--rr-subtle); }
.service-list .model-column { width: 19%; }
.service-list .capability-column { width: 36%; }
.service-list .size-column { width: auto; }
.service-list .action-column { width: 94px; }
.service-access, .service-counts { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.service-access { gap: 4px 8px; }
.service-access button, .service-counts > span { display: inline-flex; align-items: center; gap: 4px; }
.service-access button { color: var(--rr-accent-text); background: var(--rr-accent-surface); padding: 3px 6px; border-radius: var(--rr-radius-s); font-size: var(--rr-text-xs); }
.service-access button:hover { text-decoration: underline; }
.service-counts { color: var(--rr-text); gap: 8px 16px; }
.service-counts strong, .service-counts .v-icon { color: var(--rr-accent-text); }
.service-counts strong { font-variant-numeric: tabular-nums; }
.service-counts + .service-counts { margin-top: 8px; }
.service-reference, .service-reference strong, .service-reference .v-icon { color: var(--rr-muted); }
.service-list button:focus-visible { outline: 2px solid var(--rr-accent-text); outline-offset: 2px; }
.model-ability-detail { margin-top: 10px; overflow-wrap: anywhere; }
.model-ability-description, .model-ability-detail { white-space: pre-line; line-height: 1.6; }
@container model-table (max-width: 830px) {
  .model-table, .model-table tbody { display: block; min-width: 0; }
  .model-table thead { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  .model-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 7px 12px; padding: 14px; }
  .model-row + .model-row { border-top: 1px solid var(--rr-border); }
  .model-row td { grid-column: 1 / -1; min-width: 0; padding: 0; border-top: 0; }
  .model-row td:first-child { grid-column: 1; }
  .model-row td:last-child { grid-area: 1 / 2; align-self: center; }
  .model-row .model-service-name { display: inline; margin-inline-start: 8px; }
  .service-list .model-row { gap: 12px; padding: 16px; }
  .service-list .model-table-size { border-top:1px solid var(--rr-border); padding-top:12px; }
}
</style>
