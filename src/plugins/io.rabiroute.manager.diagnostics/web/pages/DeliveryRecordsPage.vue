<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { AgentDeliveryRecord, AgentDeliveryRecordPage } from "@shared/agentDeliveryRecord";
import type { AgentInstance } from "@shared/agentInstance";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { DeliveryRecordReadError, deliveryRecordOwnerId, readDeliveryComputers, readDeliveryRecord, readDeliveryRecords, recoverDeliveryRecord, type DeliveryRecoveryAction } from "../deliveries/deliveryRecordClient";
import { deliveryRecordCopy, deliveryStateLabels } from "../deliveries/deliveryRecordCopy";
import { deliveryComputerOptions, deliveryEndpointLabel, deliveryStatePresentation, deliveryTimeLabel } from "../deliveries/deliveryRecordPresentation";
import { deliveryComputerPreview, deliveryFirstPageSize, deliveryRecordPreview } from "../deliveries/deliveryRecordPreview";

// The plugin test fixture loads this source directly, so the primitives stay lazily imported.
const RrEmptyState = defineAsyncComponent(() => import("../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue"));
const RrSkeleton = defineAsyncComponent(() => import("../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue"));
const RrStatusBadge = defineAsyncComponent(() => import("../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue"));

const { locale } = useI18n();
const props = defineProps<{ nodeId?: string }>();
const route = useRoute();
const router = useRouter();
const selectedNodeId = computed(() => props.nodeId || (typeof route.query.nodeId === "string" ? route.query.nodeId : ""));
const copy = computed(() => deliveryRecordCopy(locale.value));
const page = ref<AgentDeliveryRecordPage>();
const records = ref<AgentDeliveryRecord[]>([]);
const query = ref("");
const state = ref("");
const loading = ref(false);
const error = ref("");
const detail = ref<AgentDeliveryRecord>();
const detailOpen = ref(false);
const detailLoading = ref(false);
const detailError = ref("");
const copyStatus = ref("");
const actionBusy = ref<DeliveryRecoveryAction | "">("");
const actionNotice = ref("");
let actionAbort: AbortController | undefined;
let detailNodeId = "";
const computerPreviewKey = ["delivery-computers"];
const computers = ref<AgentInstance[]>(readPersistentPreview<AgentInstance[]>(computerPreviewKey) ?? []);
const computersLoading = ref(false);
const computersError = ref("");
let computersAbort: AbortController | undefined;
let listAbort: AbortController | undefined;
let detailAbort: AbortController | undefined;
const formFilters = () => ({ query: String(query.value || "").trim(), state: String(state.value || "") });
let applied = formFilters();
let displayedScope = "";
let pagedPastFirst = false;
let backgroundRefreshQueued = false;
let events: EventSource | undefined;
let visible = false;
const stateOptions = computed(() => [
  { title: copy.value.allStates, value: "" },
  ...Object.entries(deliveryStateLabels[locale.value]).filter(([value]) => value !== "local_accepted").map(([value, title]) => ({ title, value }))
]);
const receipt = computed(() => detail.value?.receipt ? JSON.stringify(detail.value.receipt, null, 2) : "");
const coverageText = computed(() => page.value?.coverage.message || (selectedNodeId.value ? copy.value.nodeCoverage : copy.value.coverage));
const status = (value: string) => deliveryStatePresentation(value, locale.value);
const recordStatus = (record: AgentDeliveryRecord) => record.managerCancelPending
  ? { label: copy.value.cancelPendingStatus, color: "warning" } : status(record.state);
const statusTone = (color: string): "success" | "warning" | "error" | "info" | "neutral" => {
  switch (color) {
    case "success": return "success";
    case "warning": return "warning";
    case "error": return "error";
    case "info": return "info";
    default: return "neutral";
  }
};
const endpoint = (value: AgentDeliveryRecord["source"]) => deliveryEndpointLabel(value, locale.value);
const time = (value?: string) => deliveryTimeLabel(value, locale.value);
const computerOptions = computed(() => deliveryComputerOptions(computers.value, locale.value, selectedNodeId.value));
const canCancel = computed(() => Boolean(detail.value && ["queued", "awaiting_confirmation", "blocked"].includes(detail.value.state)
  && detail.value.errorCode !== "DELIVERY_EVIDENCE_UNAVAILABLE"));
const canReconcile = computed(() => detail.value?.state === "awaiting_confirmation"
  || Boolean(detail.value?.state === "cancelled" && detail.value.managerCancelPending));

const cachedListKey = (nodeId: string, status: string) => ["delivery-records-first-page", nodeId, status];
const isAccessDenied = (cause: unknown) => cause instanceof DeliveryRecordReadError && previewAccessDenied(cause.status);

function rememberFirstPage() {
  if (page.value && !applied.query) writePersistentPreview(cachedListKey(selectedNodeId.value, applied.state),
    deliveryRecordPreview({ ...page.value, records: records.value }));
}

function stopDetailWork(): void {
  detailAbort?.abort();
  actionAbort?.abort();
  actionAbort = undefined;
  actionBusy.value = "";
}

async function recover(action: DeliveryRecoveryAction): Promise<void> {
  if (!detail.value || detailLoading.value || actionBusy.value || !detailOpen.value || detailNodeId !== selectedNodeId.value) return;
  if (action === "cancel" ? !canCancel.value : !canReconcile.value) return;
  const ownerId = deliveryRecordOwnerId(detail.value);
  const nodeId = detailNodeId;
  const controller = new AbortController();
  actionAbort = controller;
  actionBusy.value = action;
  actionNotice.value = "";
  detailError.value = "";
  const isCurrent = () => !controller.signal.aborted && actionAbort === controller && detailOpen.value
    && selectedNodeId.value === nodeId && detail.value && deliveryRecordOwnerId(detail.value) === ownerId;
  try {
    const next = await recoverDeliveryRecord(ownerId, action, controller.signal, fetch, nodeId || undefined);
    if (!isCurrent()) return;
    // A list read admitted before the mutation must not overwrite this readback.
    listAbort?.abort();
    loading.value = false;
    detail.value = next;
    records.value = records.value.map(record => deliveryRecordOwnerId(record) === ownerId ? next : record);
    rememberFirstPage();
    actionNotice.value = `${copy.value.recoveryReadback} ${recordStatus(next).label}`;
  } catch (cause) {
    if (isCurrent()) detailError.value = `${userFacingError(cause)} ${copy.value.recoveryUncertain}`;
  } finally {
    if (actionAbort === controller) { actionBusy.value = ""; actionAbort = undefined; }
  }
}

async function loadComputers(): Promise<void> {
  if (computersAbort) return;
  const controller = new AbortController();
  computersAbort = controller;
  computersLoading.value = true;
  computersError.value = "";
  try {
    const next = await readDeliveryComputers(controller.signal);
    if (controller.signal.aborted) return;
    computers.value = next;
    writePersistentPreview(computerPreviewKey, deliveryComputerPreview(next));
  }
  catch (cause) {
    if (controller.signal.aborted) return;
    if (isAccessDenied(cause)) {
      computers.value = [];
      writePersistentPreview(computerPreviewKey, undefined);
    }
    computersError.value = userFacingError(cause);
  }
  finally {
    if (computersAbort === controller) {
      computersAbort = undefined;
      computersLoading.value = false;
    }
  }
}

function selectComputer(nodeId: string): void {
  void router.replace({ query: { ...route.query, nodeId: nodeId || undefined } });
}

function refresh(): void {
  void loadComputers();
  void load();
}

async function load(more = false, requested = more ? applied : formFilters()): Promise<void> {
  const nodeId = selectedNodeId.value;
  const scope = JSON.stringify([nodeId, requested.state, requested.query]);
  const key = cachedListKey(nodeId, requested.state);
  const changedScope = scope !== displayedScope;
  if (changedScope) {
    displayedScope = scope;
    pagedPastFirst = false;
    backgroundRefreshQueued = false;
    page.value = requested.query ? undefined : readPersistentPreview<AgentDeliveryRecordPage>(key);
    records.value = page.value?.records ?? [];
  }
  if (more && !page.value?.nextCursor) return;
  if (!changedScope && listAbort && !listAbort.signal.aborted) return;
  listAbort?.abort();
  applied = requested;
  if (typeof document !== "undefined" && document.hidden) return;
  const controller = new AbortController();
  listAbort = controller;
  loading.value = true;
  error.value = "";
  try {
    const next = await readDeliveryRecords({ ...requested, limit: deliveryFirstPageSize,
      nodeId: nodeId || undefined, cursor: more ? page.value?.nextCursor : undefined }, controller.signal);
    if (controller.signal.aborted) return;
    records.value = more ? [...records.value, ...next.records] : next.records;
    page.value = next;
    pagedPastFirst = more;
    if (!more) rememberFirstPage();
  } catch (cause) {
    if (controller.signal.aborted) return;
    if (isAccessDenied(cause)) {
      // Closing the dialog synchronously aborts its read or action. Discard its snapshot too.
      backgroundRefreshQueued = false;
      detailOpen.value = false;
      detail.value = undefined;
      detailLoading.value = false;
      detailError.value = "";
      copyStatus.value = "";
      actionNotice.value = "";
      page.value = undefined;
      records.value = [];
      for (const status of ["", ...Object.keys(deliveryStateLabels[locale.value])]) {
        writePersistentPreview(cachedListKey(nodeId, status), undefined);
      }
    }
    error.value = userFacingError(cause) || copy.value.loadFailed;
  } finally {
    if (listAbort === controller) {
      listAbort = undefined;
      loading.value = false;
      if (backgroundRefreshQueued) {
        backgroundRefreshQueued = false;
        refreshVisibleList();
      }
    }
  }
}

async function showDetails(record: AgentDeliveryRecord, preserve = false): Promise<void> {
  stopDetailWork();
  detailNodeId = selectedNodeId.value;
  const ownerId = deliveryRecordOwnerId(record);
  const nodeId = detailNodeId;
  const controller = new AbortController();
  detailAbort = controller;
  detailOpen.value = true;
  if (!preserve) detail.value = undefined;
  detailError.value = "";
  copyStatus.value = "";
  actionNotice.value = "";
  detailLoading.value = true;
  try {
    const next = await readDeliveryRecord(ownerId, controller.signal, fetch, nodeId || undefined);
    if (!controller.signal.aborted) {
      detail.value = next;
      if (preserve) {
        listAbort?.abort();
        loading.value = false;
        records.value = records.value.map(item => deliveryRecordOwnerId(item) === ownerId ? next : item);
        rememberFirstPage();
      }
    }
  } catch (cause) {
    if (!controller.signal.aborted) {
      if (isAccessDenied(cause)) detail.value = undefined;
      detailError.value = userFacingError(cause);
    }
  } finally {
    if (detailAbort === controller) detailLoading.value = false;
  }
}

async function copyId(): Promise<void> {
  if (!detail.value) return;
  try { await navigator.clipboard.writeText(detail.value.deliveryId); copyStatus.value = copy.value.copied; }
  catch { copyStatus.value = copy.value.copyFailed; }
}

function refreshVisibleList() {
  if (!visible || document.hidden || pagedPastFirst) return;
  if (listAbort) {
    backgroundRefreshQueued = true;
    return;
  }
  void load(false, applied);
}

function disconnectEvents(): void {
  events?.close();
  events = undefined;
}

function connectEvents(): void {
  if (events || document.hidden) return;
  const stream = events = managerEventSource("/api/events");
  let connected = false;
  stream.addEventListener("ready", () => {
    if (events !== stream) return;
    if (connected) refreshVisibleList();
    connected = true;
  });
  stream.addEventListener("rabilink_devices_changed", () => {
    if (events !== stream || document.hidden) return;
    if (!computersAbort) void loadComputers();
    if (selectedNodeId.value) refreshVisibleList();
  });
}

function visibilityChanged() {
  if (document.hidden) {
    disconnectEvents();
    stopListWork();
  } else {
    connectEvents();
    if (!computersAbort) void loadComputers();
    refreshVisibleList();
  }
}

function stopListWork() {
  backgroundRefreshQueued = false;
  listAbort?.abort();
  listAbort = undefined;
  loading.value = false;
  computersAbort?.abort();
  computersAbort = undefined;
  computersLoading.value = false;
}

watch(selectedNodeId, () => {
  stopDetailWork();
  detailOpen.value = false;
  void load();
}, { immediate: true });
watch(detailOpen, open => { if (!open) stopDetailWork(); }, { flush: "sync" });
function activate() {
  if (visible) return;
  visible = true;
  if (!document.hidden) {
    if (!computersAbort) void loadComputers();
    if (!listAbort && !pagedPastFirst) void load(false, applied);
    connectEvents();
  }
  document.addEventListener("visibilitychange", visibilityChanged);
}

function deactivate() {
  if (!visible) return;
  visible = false;
  disconnectEvents();
  document.removeEventListener("visibilitychange", visibilityChanged);
  stopListWork();
  stopDetailWork();
}

onMounted(activate);
onActivated(activate);
onDeactivated(deactivate);
onBeforeUnmount(deactivate);
</script>

<template>
  <section class="delivery-records-page">
    <header class="delivery-header">
      <div><h1>{{ copy.title }}</h1><p>{{ copy.intro }}</p></div>
      <v-btn prepend-icon="mdi-refresh" variant="tonal" :loading="loading && !page" @click="refresh">{{ copy.refresh }}</v-btn>
    </header>
    <v-alert type="info" variant="tonal" class="mb-4">{{ coverageText }}</v-alert>
    <v-autocomplete :model-value="selectedNodeId" :label="copy.computer" :items="computerOptions" :loading="computersLoading && !computers.length" :disabled="Boolean(props.nodeId)" class="delivery-computer mb-4" hide-details @update:model-value="value => selectComputer(String(value || ''))" />
    <v-alert v-if="computersError" type="warning" variant="tonal" class="mb-4">{{ copy.computerReadFailed }} {{ computersError }}</v-alert>
    <v-card class="app-card pa-4 app-card--flat">
      <form class="delivery-filters" @submit.prevent="load()">
        <v-text-field v-model="query" :label="copy.search" prepend-inner-icon="mdi-magnify" hide-details clearable @click:clear="query = ''" />
        <v-autocomplete v-model="state" :label="copy.state" :items="stateOptions" hide-details />
        <v-btn type="submit" variant="tonal">{{ copy.apply }}</v-btn>
      </form>
      <div class="delivery-read-time" aria-live="polite">
        <span v-if="page">{{ copy.observedAt }}: {{ time(page.observedAt) }} · {{ records.length }} {{ copy.records }}</span>
        <span>{{ copy.refreshNote }}</span>
      </div>
      <v-alert v-if="error" type="error" variant="tonal" class="my-3" role="alert"><p v-if="selectedNodeId">{{ copy.unavailable }}</p>{{ error }}</v-alert>
      <div v-if="loading && !page" class="delivery-loading" role="status" :aria-label="copy.loading">
        <RrSkeleton variant="list" :lines="4" />
      </div>
      <RrEmptyState v-else-if="page && !records.length && !error" icon="mdi-inbox-outline" :title="copy.empty" />
      <ul v-if="records.length" class="delivery-list" :aria-label="copy.title">
        <li v-for="record in records" :key="record.id" class="delivery-item" :data-tone="statusTone(recordStatus(record).color)">
          <div class="delivery-tracking">
            <time>{{ time(record.updatedAt || record.createdAt) }}</time>
            <small class="delivery-id" data-no-i18n>{{ record.deliveryId }}</small>
          </div>
          <div class="delivery-path">
            <dl class="delivery-route">
              <div><dt>{{ copy.source }}</dt><dd data-no-i18n>{{ endpoint(record.source) }}</dd></div>
              <div><dt>{{ copy.target }}</dt><dd data-no-i18n>{{ endpoint(record.target) }}</dd></div>
            </dl>
            <p v-if="record.reason" class="delivery-reason">{{ record.reason }}</p>
          </div>
          <RrStatusBadge :label="recordStatus(record).label" :tone="statusTone(recordStatus(record).color)" size="small" />
          <v-btn size="small" variant="text" @click="showDetails(record)">{{ copy.details }}</v-btn>
        </li>
      </ul>
      <v-btn v-if="page?.nextCursor" class="mt-4" block variant="tonal" :loading="loading" @click="load(true)">{{ copy.loadMore }}</v-btn>
    </v-card>
    <v-dialog v-model="detailOpen" max-width="850" @update:model-value="value => { if (!value) detailAbort?.abort(); }">
      <v-card>
        <v-card-title class="d-flex align-center justify-space-between"><span>{{ copy.detailsTitle }}</span><v-btn icon="mdi-close" variant="text" :aria-label="copy.close" @click="detailOpen = false" /></v-card-title>
        <v-card-text>
          <p v-if="detailLoading" role="status">{{ copy.detailLoading }}</p>
          <v-alert v-if="detailError" type="error" variant="tonal" role="alert">{{ detailError }}</v-alert>
          <template v-if="detail">
            <RrStatusBadge :label="recordStatus(detail).label" :tone="statusTone(recordStatus(detail).color)" class="mb-3" />
            <v-btn class="mb-3 ml-2" size="small" variant="text" prepend-icon="mdi-refresh" :loading="detailLoading" :disabled="Boolean(actionBusy) || detailLoading" @click="showDetails(detail, true)">{{ copy.refresh }}</v-btn>
            <v-alert v-if="detail.state === 'received'" type="success" variant="tonal" class="mb-3">{{ copy.receivedNote }}</v-alert>
            <v-alert v-if="detail.managerCancelPending" type="warning" variant="tonal" class="mb-3">{{ copy.managerCancelPendingNote }}</v-alert>
            <v-alert v-if="canCancel || detail.state === 'cancelled'" type="info" variant="tonal" class="mb-3">{{ copy.cancelNote }}</v-alert>
            <div v-if="canCancel || canReconcile" class="d-flex flex-wrap ga-2 mb-3">
              <v-btn v-if="canReconcile" variant="tonal" :loading="actionBusy === 'reconcile'" :disabled="Boolean(actionBusy) || detailLoading" @click="recover('reconcile')">{{ copy.reconcile }}</v-btn>
              <v-btn v-if="canCancel" variant="outlined" :loading="actionBusy === 'cancel'" :disabled="Boolean(actionBusy) || detailLoading" @click="recover('cancel')">{{ copy.cancelPending }}</v-btn>
            </div>
            <p v-if="actionNotice" role="status">{{ actionNotice }}</p>
            <dl class="delivery-detail-fields">
              <dt>{{ copy.deliveryId }}</dt><dd data-no-i18n>{{ detail.deliveryId }} <v-btn size="x-small" variant="text" icon="mdi-content-copy" :aria-label="copy.copyId" @click="copyId" /></dd>
              <dt v-if="detail.intentId">{{ copy.intentId }}</dt><dd v-if="detail.intentId" data-no-i18n>{{ detail.intentId }}</dd>
              <dt>{{ copy.owner }}</dt><dd>{{ detail.ownerScope === 'node' ? copy.node : copy.manager }}</dd>
              <dt>{{ copy.source }}</dt><dd data-no-i18n>{{ endpoint(detail.source) }}</dd>
              <dt>{{ copy.target }}</dt><dd data-no-i18n>{{ endpoint(detail.target) }}</dd>
              <dt>{{ copy.created }}</dt><dd>{{ time(detail.createdAt) }}</dd>
              <dt>{{ copy.updated }}</dt><dd>{{ time(detail.updatedAt) }}</dd>
              <dt>{{ copy.attempts }}</dt><dd>{{ detail.attemptCount ?? copy.unknown }}</dd>
              <dt>{{ copy.lastAttempt }}</dt><dd>{{ time(detail.lastAttemptAt) }}</dd>
              <dt>{{ copy.nextAttempt }}</dt><dd>{{ time(detail.nextAttemptAt) }}</dd>
              <dt>{{ copy.receivedAt }}</dt><dd>{{ time(detail.targetAcceptedAt) }}</dd>
              <dt v-if="detail.reason">{{ copy.reason }}</dt><dd v-if="detail.reason">{{ detail.reason }}</dd>
              <dt v-if="detail.errorCode">{{ copy.errorCode }}</dt><dd v-if="detail.errorCode" data-no-i18n>{{ detail.errorCode }}</dd>
            </dl>
            <p v-if="copyStatus" role="status">{{ copyStatus }}</p>
            <details v-if="receipt" class="mt-4"><summary>{{ copy.receipt }}</summary><p>{{ copy.receiptNote }}</p><pre class="delivery-receipt" data-no-i18n>{{ receipt }}</pre></details>
          </template>
        </v-card-text>
      </v-card>
    </v-dialog>
  </section>
</template>

<style scoped>
.delivery-records-page { container-type: inline-size; min-width: 0; max-width: 1200px; margin: 0 auto; }
.delivery-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.delivery-header { margin-bottom: 18px; }
.delivery-computer { max-width: 440px; }
.delivery-header h1 { font-size: 1.5rem; margin: 0 0 6px; }
.delivery-header p { margin: 0; color: var(--rr-muted); }
.delivery-filters { display: grid; grid-template-columns: minmax(220px, 1fr) 210px auto; align-items: center; gap: 12px; }
.delivery-read-time { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: .8125rem; color: var(--rr-muted); margin: 14px 0; }
.delivery-list { padding: 0; list-style: none; }
.delivery-item {
  display: grid;
  grid-template-columns: minmax(132px, .65fr) minmax(0, 2.25fr) minmax(92px, .55fr) auto;
  align-items: center;
  gap: 16px;
  padding: 16px 0;
  border-top: 1px solid var(--rr-border);
  overflow-wrap: anywhere;
}
.delivery-item > :deep(.rr-badge) { justify-self: start; }
.delivery-tracking { display: grid; gap: 3px; font-size: .875rem; font-variant-numeric: tabular-nums; }
.delivery-id, .delivery-route dt { color: var(--rr-muted); font-size: .8125rem; }
.delivery-route { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px; }
.delivery-route > div + div { position: relative; }
.delivery-route > div + div::before {
  content: "";
  position: absolute;
  inset-inline-start: -18px;
  top: 50%;
  width: 8px;
  height: 8px;
  border: solid var(--rr-accent-text);
  border-width: 1.5px 1.5px 0 0;
  transform: rotate(45deg);
}
.delivery-route dd { margin: 2px 0 0; color: var(--rr-heading); font-size: .9375rem; font-weight: 600; }
.delivery-reason { margin: 6px 0 0; font-size: .8125rem; color: var(--rr-muted); }
[data-tone="error"] .delivery-reason { color: var(--rr-error-text); }
[data-tone="warning"] .delivery-reason { color: var(--rr-warning-text); }
.delivery-detail-fields { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; margin: 12px 0; }
.delivery-detail-fields dt { color: var(--rr-muted); }
.delivery-detail-fields dd { margin: 0; overflow-wrap: anywhere; }
.delivery-receipt { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 12px; font-size: .8rem; }
.delivery-loading { margin: 12px 0; }
@container (max-width: 840px) {
  .delivery-item { grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 8px 12px; }
  .delivery-path { grid-column: 1 / -1; grid-row: 2; }
  .delivery-item > .v-btn { justify-self: end; grid-column: 2; }
}
@container (max-width: 600px) {
  .delivery-filters { grid-template-columns: minmax(0, 1fr); }
  .delivery-route dd { font-size: .875rem; }
}
@media (max-width: 680px) {
  .delivery-detail-fields { grid-template-columns: minmax(0, 1fr); gap: 3px; }
  .delivery-detail-fields dd { margin-bottom: 9px; }
}
</style>
