<script setup lang="ts" generic="T extends ModelLibraryRow">
import { computed, ref, shallowRef } from "vue";
import ModelUsage from "./ModelUsage.vue";
import ModelLibraryTags from "./ModelLibraryTags.vue";
import ModelQuota from "./ModelQuota.vue";
import { useI18n } from "../i18n/index";
import { isMediaQuotaSource, videoWorkflowApiUsage } from "./modelLibraryPresentation";
import type { ApiModelLibraryRow, CliModelLibraryRow, ModelLibraryRow, ModelLibraryCapability, ModelLibraryLabels } from "./modelLibraryPresentation";

const props = defineProps<{
  codexQuotaRevision?: number;
  rows: readonly T[];
  labels: ModelLibraryLabels;
  loading?: boolean;
  usageKind?: string;
  deviceId?: string;
  apiRows?: readonly ApiModelLibraryRow[];
  cliRows?: readonly CliModelLibraryRow[];
}>();
type RowEntry = { type: "local"; row: T } | { type: "api"; row: ApiModelLibraryRow } | { type: "cli"; row: CliModelLibraryRow };
const entries = computed<RowEntry[]>(() => [
  ...props.rows.map(row => ({ type: "local" as const, row })),
  ...(props.cliRows ?? []).map(row => ({ type: "cli" as const, row })),
  ...(props.apiRows ?? []).map(row => ({ type: "api" as const, row }))
]);
const emit = defineEmits<{ apiDetails: [id: string, modelId?: string]; cliDetails: [id: string, modelId?: string] }>();
defineSlots<{ action(props: { row: T }): unknown }>();

const { isEnglish } = useI18n();
const open = ref(false);
const selectedModel = shallowRef<ModelLibraryRow>();
const selectedWorkflowId = ref<string>();
const usageOpen = ref(false);
const selected = shallowRef<{ model: string; sourceUrl?: string; ability: ModelLibraryCapability }>();
let trigger: HTMLElement | null = null;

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
  <div v-if="entries.length" class="model-table-shell" tabindex="0" role="region" :aria-label="labels.modelLibrary">
    <table class="model-table">
      <thead>
        <tr>
          <th scope="col" class="model-column">{{ labels.model }}</th>
          <th scope="col" class="type-column">{{ isEnglish ? "Model type" : "模型类型" }}</th>
          <th scope="col" class="capability-column">{{ labels.capability }}</th>
          <th scope="col" class="size-column">{{ labels.size }}</th>
          <th scope="col" class="action-column">{{ labels.action }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="{ type, row } in entries" :key="type + ':' + row.id">
          <tr class="model-row">
            <td><div class="model-table-name">
              <button v-if="type === 'api'" type="button" class="model-name-button" aria-haspopup="dialog" @click="emit('apiDetails', row.id)">{{ row.name }}</button>
              <button v-else-if="type === 'cli'" type="button" class="model-name-button" aria-haspopup="dialog" @click="row.modelId ? showUsage(row, $event) : emit('cliDetails', row.id)">{{ row.name }}</button>
              <button v-else-if="usageKind || row.workflows" type="button" class="model-name-button" aria-haspopup="dialog" @click="showUsage(row, $event)">{{ row.name }}</button>
              <strong v-else>{{ row.name }}</strong>
              <code v-if="!row.workflows && (type === 'local' ? row.id : row.modelId)">{{ type === 'local' ? row.id : row.modelId }}</code>
            </div></td>
            <td>{{ type === "api" ? "API" : type === "cli" ? "CLI" : isEnglish ? "Local" : "本地模型" }}</td>
            <td>
              <ModelLibraryTags :name="row.name" :abilities="row.abilities"
                :cli="type === 'api' ? row.catalog : type === 'cli' && !row.modelId ? { count: row.modelCount, models: row.matchingModels }
                  : row.workflows ? { count: row.workflows.count, models: row.workflows.matches } : undefined"
                @ability="(ability, event) => showAbility(row, ability, event)"
                @cli-details="(modelId, event) => type === 'api' ? emit('apiDetails', row.id, modelId)
                  : row.workflows ? showUsage(row, event, modelId) : emit('cliDetails', row.id, modelId)" />
            </td>
            <td class="model-table-size">
              <template v-if="type === 'api'">
                <ModelQuota v-if="row.quotaSource && (!deviceId || isMediaQuotaSource(row.quotaSource))"
                  :key="row.quotaSource === 'codex-subscription' ? codexQuotaRevision : `${deviceId ?? ''}:${row.connectionId ?? ''}`"
                  :source="row.quotaSource" :connection-id="row.connectionId" :device-id="deviceId" :fallback-url="row.quotaUrl" />
                <a v-else-if="row.quotaUrl" :href="row.quotaUrl" target="_blank" rel="noreferrer" class="model-quota-link">
                  {{ isEnglish ? "Check usage" : "查看用量" }} <v-icon size="12">mdi-open-in-new</v-icon>
                </a>
                <span v-else>{{ isEnglish ? "Unavailable" : "未提供" }}</span>
              </template>
              <template v-else>{{ row.size }}</template>
            </td>
            <td>
              <v-btn v-if="type === 'api'" variant="text" size="small" @click="emit('apiDetails', row.id)">{{ isEnglish ? "Details" : "详情" }}</v-btn>
              <v-btn v-else-if="type === 'cli'" variant="text" size="small" @click="row.modelId ? showUsage(row, $event) : emit('cliDetails', row.id)">{{ isEnglish ? "Details" : "详情" }}</v-btn>
              <v-btn v-else-if="row.workflows" variant="text" size="small" @click="showUsage(row, $event)">{{ isEnglish ? "Details" : "详情" }}</v-btn>
              <slot v-else name="action" :row="row" />
            </td>
          </tr>
          <tr v-if="row.error"><td colspan="5"><v-alert type="error" density="compact" variant="tonal">{{ row.error }}</v-alert></td></tr>
        </template>
      </tbody>
    </table>
  </div>
  <v-empty-state v-else-if="!loading" icon="mdi-cube-off-outline" :title="labels.empty" />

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
.model-table-shell { overflow-x: auto; border: 1px solid var(--rr-border); border-radius: 8px; background: var(--rr-surface); }
.model-table-shell:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }
.model-table { width: 100%; min-width: 680px; border-collapse: collapse; table-layout: fixed; }
.model-table th { padding: 11px 14px; color: var(--rr-muted-soft); background: var(--rr-input); font-size: 11px; font-weight: 800; text-align: left; white-space: nowrap; }
.model-table td { padding: 14px; border-top: 1px solid var(--rr-border); color: var(--rr-muted-soft); font-size: 13px; vertical-align: middle; }
.model-row:hover { background: var(--rr-subtle); }
.model-column { width: 18%; }
.type-column { width: 11%; }
.capability-column { width: 34%; }
.size-column { width: 26%; }
.action-column { width: 11%; }
.model-table-name { display: grid; min-width: 0; gap: 3px; }
.model-table-name strong { color: var(--rr-heading); font-size: 15px; line-height: 1.3; overflow-wrap: anywhere; }
.model-name-button { justify-self: start; text-align: start; color: var(--rr-heading); font-weight: 700; font-size: 15px; overflow-wrap: anywhere; }
.model-name-button:hover, .model-name-button:focus-visible { text-decoration: underline; }
.model-table-name code { color: var(--rr-muted); font-size: 10px; overflow-wrap: anywhere; }
.model-workflow-details { padding: 10px 16px; border-inline-start: 2px solid var(--rr-border); overflow-wrap: anywhere; }
.model-workflow-details dt { margin-top: 10px; font-weight: 700; }
.model-workflow-details dd { margin: 0; white-space: pre-line; }
.model-quota-link { color: var(--rr-accent); text-decoration: none; }
.model-quota-link:hover, .model-quota-link:focus-visible { text-decoration: underline; }
.model-table td:last-child, .model-table th:last-child { text-align: right; }
.model-ability-detail { margin-top: 10px; overflow-wrap: anywhere; }
.model-ability-description, .model-ability-detail { white-space: pre-line; line-height: 1.6; }
</style>
