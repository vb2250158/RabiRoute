<script setup lang="ts">
import { userFacingError } from "../userFacingError";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { agentInstanceDisplayName, type AgentInstance } from "@shared/agentInstance";
import InstanceAgentSettings from "../components/InstanceAgentSettings.vue";
import { routeScopedAdaptersPath } from "../routeScopedNavigation";
import { copyTextToClipboard } from "../clipboard";
import { managerAccessToken, managerEventSource } from "../managerApi";
import { pageRefreshEvent, trackPageRefresh } from "../pageRefreshEvent";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";
import { getTimeoutMs } from "../timeoutSettingsClient";
import { peerManagerPath } from "../peerManagerTarget";
import { buildLanAgentBootstrapPrompt, buildLanAgentBootstrapScript, enrollmentInstallerUrl, enrollmentOrigin } from "../lanAgentBootstrap";
import enrollmentInstallerAsset from "../nodeEnrollmentInstaller.mjs?url&no-inline";
import installerSha256 from "../nodeEnrollmentInstaller.mjs?rabi-sha256";
import { useGatewayStore } from "../stores/gatewayStore";
import { useI18n } from "../i18n/index";
import { lanAgentTaskMessage, lanAgentTaskStatus, recentTaskCopy } from "../i18n/lanAgentTasks";

const { locale, t } = useI18n();
const taskCopy = computed(() => recentTaskCopy[locale.value]);
type Host = { deviceId: string; name?: string; online: boolean };
const gatewayStore = useGatewayStore();
const route = useRoute();
const router = useRouter();
const ownerDeviceId = computed(() => typeof route.query.deviceId === "string" ? route.query.deviceId : "");
const hosts = ref<Host[]>([]);
const hostError = ref("");
const hostItems = computed(() => {
  const items = [{ title: "本机", value: "" }, ...hosts.value.map(host => ({ title: `${host.name || host.deviceId}${host.online ? "" : "（离线）"}`, value: host.deviceId }))];
  if (ownerDeviceId.value && !items.some(item => item.value === ownerDeviceId.value)) items.push({ title: ownerDeviceId.value, value: ownerDeviceId.value });
  return items;
});
const selectedHostName = computed(() => hostItems.value.find(item => item.value === ownerDeviceId.value)?.title || "本机");
let refreshController: AbortController | undefined;
let managerEvents: EventSource | undefined;
let disposed = false;
let enrollmentGeneration = 0;
const instancePath = (instance: AgentInstance, suffix: string) => peerManagerPath(instance.ownerDeviceId || "", `/api/lan-agent/instances/${encodeURIComponent(instance.instanceId)}${suffix}`);
function agentRoutes(instance: AgentInstance, agentId: string, routeId?: string) {
  return gatewayStore.gateways.filter(route => instance.local && !instance.ownerDeviceId ? route.id === routeId : Object.values(route.agentInstanceBindings || {}).some(binding => (binding.ownerDeviceId || "") === (instance.ownerDeviceId || "") && binding.instanceId === instance.instanceId && binding.agentId === agentId));
}

type NodeStatus = {
  nodeId: string;
  remoteAddress?: string;
  version: string;
  platform: string;
  agentTypes?: string[];
  allowedWorkspaces?: string[];
  connected: boolean;
  connectedAt?: string;
  lastSeenAt?: string;
  targetVersion?: string;
  updateState?: string;
  lastUpdateAt?: string;
  lastUpdateError?: string;
  releaseSelectionIssue?: "invalid_selection";
};

type Task = {
  taskId: string;
  nodeId: string;
  targetAgent: string;
  status: string;
  updatedAt: string;
  result?: string;
  error?: string;
};

const nodes = ref<NodeStatus[]>([]);
const instances = ref<AgentInstance[]>([]);
const instancePreviewKey = (deviceId: string) => ["lan-agent-instance-list", deviceId];
const instancePreview = ref<AgentInstance[]>(readPersistentPreview(instancePreviewKey(ownerDeviceId.value)) ?? []);
const hasLiveInstances = ref(false);
const displayedInstances = computed(() => hasLiveInstances.value ? instances.value : instancePreview.value);
const addingInstanceId = ref("");
const tasks = ref<Task[]>([]);
const hasTaskCatalog = ref(false);
const hasNodeCatalog = ref(false);
const nodeById = computed(() => new Map(nodes.value.map(node => [node.nodeId, node])));
const instanceById = computed(() => new Map(instances.value.map(instance => [instance.instanceId, instance])));
const releaseVersion = ref("");
const releasePublicKeySha256 = ref("");
const loading = ref(false);
const updatingNodeId = ref("");
const error = ref("");
const invalidInstanceRows = ref(0);
const invalidNodeRows = ref(0);
const invalidTaskRows = ref(0);
const incompleteCatalog = ref(false);
const invalidRows = computed(() => invalidInstanceRows.value + invalidNodeRows.value + invalidTaskRows.value);
type EnrollmentAction = "copy" | "script";
const completedEnrollment = ref<EnrollmentAction>();
const enrollmentOpen = ref(false);
function openEnrollment() { enrollmentOpen.value = true; }
defineExpose({ openEnrollment });
const issuingTicket = ref<EnrollmentAction>();
const ticketExpiresAt = ref("");
const managerUrl = ref("");
const addressOverride = ref("");
const localLanUrl = ref("");
const managerGuid = ref("");
const connectionToken = ref(managerAccessToken());
const enrollmentError = ref("");
const manualCopy = ref<{ prompt: string; expiresAt: number }>();
const namingInstance = ref<AgentInstance>();
const nodeName = ref("");
const savingName = ref(false);
const nameError = ref("");

function editName(instance: AgentInstance): void {
  namingInstance.value = instance;
  nodeName.value = instance.name || "";
  nameError.value = "";
}

async function saveName(): Promise<void> {
  const instance = namingInstance.value;
  if (!instance || savingName.value) return;
  savingName.value = true;
  nameError.value = "";
  const requestedName = nodeName.value;
  try {
    const body = await readJson(await fetch(instancePath(instance, "/name"), {
      method: "PUT",
      headers: { "content-type": "application/json", "x-rabiroute-webgui-token": connectionToken.value },
      body: JSON.stringify({ name: requestedName, expectedName: instance.name || "" })
    }));
    if (namingInstance.value !== instance || disposed) return;
    const result = body.result as { nodeId?: string; name?: string } | undefined;
    if (result?.nodeId !== instance.instanceId || text(result.name) !== requestedName.trim()) {
      throw new Error("名称保存结果未确认，请刷新后核对。");
    }
    instances.value = instances.value.map(row => row.instanceId === instance.instanceId ? { ...row, name: result.name } : row);
    namingInstance.value = undefined;
    void refresh();
  } catch (reason) {
    if (namingInstance.value === instance && !disposed) nameError.value = userFacingError(reason);
  } finally {
    savingName.value = false;
  }
}


function downloadInstallScript(script: string): void {
  const url = URL.createObjectURL(new Blob([script], { type: "application/javascript" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "rabi-node-enroll.mjs";
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function prepareEnrollment(action: EnrollmentAction): Promise<void> {
  if (issuingTicket.value) return;
  const deviceId = ownerDeviceId.value;
  const generation = enrollmentGeneration;
  const isCurrent = () => !disposed && enrollmentGeneration === generation && deviceId === ownerDeviceId.value;
  const override = addressOverride.value.trim();
  enrollmentError.value = "";
  completedEnrollment.value = undefined;
  issuingTicket.value = action;
  try {
    if (action === "copy" && manualCopy.value && manualCopy.value.expiresAt > Date.now()) {
      await copyTextToClipboard(manualCopy.value.prompt);
      if (isCurrent()) {
        completedEnrollment.value = action;
        manualCopy.value = undefined;
      }
      return;
    }
    manualCopy.value = undefined;
    if (override) enrollmentOrigin(override);
    let target = { guid: managerGuid.value, key: releasePublicKeySha256.value, url: managerUrl.value, token: connectionToken.value, lanUrl: localLanUrl.value };
    if (!target.guid || !target.key || (!override && !target.url)) {
      const reads = readHostMetadata(deviceId);
      const [access, meta, catalog] = await Promise.all([reads.access, reads.meta, reads.catalog]);
      target = { guid: text(meta?.rabiGuid), key: text(catalog.releasePublicKeySha256), url: override || managerAddress(meta, deviceId, access.lanUrl), ...access };
    }
    if (!isCurrent()) return;
    if (!target.guid || !target.key) throw new Error("接入信息不完整，请刷新后重试。");
    const origin = enrollmentOrigin(override || target.url);
    const installerUrl = enrollmentInstallerUrl(enrollmentInstallerAsset, window.location.href, deviceId ? target.lanUrl : origin);
    const body = await readJson(await fetch(peerManagerPath(deviceId, "/api/lan-agent/enrollments"), {
      method: "POST", headers: { "x-rabiroute-webgui-token": target.token },
      signal: AbortSignal.timeout(getTimeoutMs("webgui.lanAgents.enrollment", 15000))
    }));
    const data = body.data as { ticket?: string; expiresAt?: number };
    if (!isCurrent() || (managerGuid.value && target.guid !== managerGuid.value)) return;
    if (!data?.ticket || !Number.isFinite(data.expiresAt) || data.expiresAt! <= Date.now()) throw new Error("未取得有效的一次性接入票据，请刷新后重试。");
    ticketExpiresAt.value = new Date(data.expiresAt!).toISOString();
    const input = { managerUrl: origin, managerGuid: target.guid, token: data.ticket,
      publicKeySha256: target.key, installerUrl, installerSha256 };
    if (action === "script") downloadInstallScript(buildLanAgentBootstrapScript(input));
    else {
      const prompt = buildLanAgentBootstrapPrompt(input, true);
      try { await copyTextToClipboard(prompt); }
      catch (reason) {
        if (isCurrent()) manualCopy.value = { prompt, expiresAt: data.expiresAt! };
        throw reason;
      }
    }
    if (isCurrent()) completedEnrollment.value = action;
  } catch (reason) {
    if (isCurrent()) enrollmentError.value = userFacingError(reason);
  } finally {
    issuingTicket.value = undefined;
  }
}

const onlineCount = computed(() => instances.value.filter(instance => instance.connected).length);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function catalogRows<T>(value: unknown, key: string, read: (row: Record<string, unknown>) => T | undefined) {
  if (!Array.isArray(value)) return undefined;
  const entries: T[] = [];
  const seen = new Set<string>();
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const id = text(row[key]);
    if (!id.trim() || seen.has(id)) continue;
    const entry = read(row);
    if (entry === undefined) continue;
    seen.add(id);
    entries.push(entry);
  }
  return { entries, rejected: value.length - entries.length };
}

function readInstanceCatalog(value: unknown, deviceId: string) {
  let rejectedAgents = 0;
  const catalog = catalogRows<AgentInstance>(value, "instanceId", row => {
    if (typeof row.connected !== "boolean" || typeof row.local !== "boolean") return;
    const agents = catalogRows<AgentInstance["agents"][number]>(row.agents, "agentId", agent => {
      if (!text(agent.provider).trim() || typeof agent.enabled !== "boolean") return;
      return { ...agent, name: text(agent.name) || text(agent.agentId) } as AgentInstance["agents"][number];
    });
    rejectedAgents += agents?.rejected ?? 1;
    return { ...row, agents: agents?.entries ?? [], ...(deviceId ? { ownerDeviceId: deviceId } : {}) } as AgentInstance;
  });
  if (catalog) catalog.rejected += rejectedAgents;
  return catalog;
}

function formatTime(value: string | undefined): string {
  if (!value) return "—";
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString();
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (!response.ok || !body || body.code !== 0) {
    throw Object.assign(new Error(text(body?.message) || `请求失败：HTTP ${response.status}`), { status: response.status });
  }
  return body;
}

type HostMeta = { rabiGuid?: unknown; lanDiscovery?: { interfaces?: { address?: string }[] }; managerPort?: number };
function managerAddress(meta: HostMeta | null, deviceId: string, lanUrl: string): string {
  const address = text(meta?.lanDiscovery?.interfaces?.[0]?.address);
  const port = meta?.managerPort;
  const discoveredUrl = address && typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535
    ? `http://${address.includes(":") ? `[${address}]` : address}:${port}` : "";
  for (const url of [discoveredUrl, deviceId ? "" : lanUrl]) {
    if (!url) continue;
    try { return enrollmentOrigin(url); } catch { /* Try the next reported address. */ }
  }
  return "";
}

let hostReads: ReturnType<typeof startHostReads> | undefined;
function readHostMetadata(deviceId: string) {
  if (hostReads?.deviceId === deviceId) return hostReads;
  const pending = startHostReads(deviceId);
  hostReads = pending;
  const forget = () => {
    if (hostReads === pending) hostReads = undefined;
  };
  // A failed node read must be retriable while unrelated metadata is still pending.
  void pending.catalog.catch(forget);
  void Promise.allSettled([pending.access, pending.meta, pending.catalog]).then(forget);
  return pending;
}

function startHostReads(deviceId: string) {
  const initialToken = managerAccessToken();
  const access = fetch("/api/webgui-access", {
    cache: "no-store", signal: AbortSignal.timeout(getTimeoutMs("webgui.lanAgents.access", 10000))
  }).then(readJson).then(body => {
    const data = body.data as { enabled?: boolean; token?: string; listeningOnLan?: boolean; urls?: { url: string }[] } | null | undefined;
    return { token: text(data?.token) || initialToken, lanUrl: data?.enabled && data.listeningOnLan ? text(data.urls?.[0]?.url) : "" };
  }).catch(() => ({ token: initialToken, lanUrl: "" }));
  const request = async (path: string, signal = AbortSignal.timeout(getTimeoutMs("webgui.lanAgents.read", 15000))) => {
    const read = (token: string) => fetch(path, { cache: "no-store", headers: { "x-rabiroute-webgui-token": token }, signal });
    const response = await read(initialToken);
    if (response.status !== 401 && response.status !== 403) return response;
    const { token } = await access;
    return token && token !== initialToken ? read(token) : response;
  };
  const meta = request(peerManagerPath(deviceId, "/meta")).then(async response => {
    if (!response.ok) throw new Error("读取主机状态失败");
    return await response.json() as HostMeta | null;
  });
  return { deviceId, access, meta, request, catalog: request(peerManagerPath(deviceId, "/api/lan-agent/nodes")).then(readJson) };
}

async function refresh(includeHostDirectory = false): Promise<void> {
  refreshController?.abort();
  const controller = new AbortController();
  refreshController = controller;
  const deviceId = ownerDeviceId.value;
  loading.value = true;
  error.value = "";
  let directoryRead: Promise<void> | undefined;
  try {
    const reads = readHostMetadata(deviceId);
    void reads.access.then(async access => {
      if (controller.signal.aborted) return;
      localLanUrl.value = access.lanUrl;
      connectionToken.value = access.token;
      const meta = await reads.meta;
      if (!controller.signal.aborted) managerUrl.value = managerAddress(meta, deviceId, access.lanUrl);
    }).catch(() => {});
    const directorySignal = AbortSignal.any([controller.signal, AbortSignal.timeout(getTimeoutMs("webgui.lanAgents.directory", 15000))]);
    directoryRead = reads.request("/api/rabilink/peer/servers", directorySignal).then(async response => {
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (previewAccessDenied(response.status)) hosts.value = [];
        throw new Error(t("跨设备主机列表暂时不可用，请稍后刷新。"));
      }
      const directory = await response.json();
      if (controller.signal.aborted) return;
      const peers = catalogRows<Host>(directory?.peers, "deviceId", row => {
        if (typeof row.online !== "boolean") return;
        return { deviceId: text(row.deviceId), name: text(row.name), online: row.online };
      });
      if (!peers) throw new Error(t("跨设备主机列表暂时不可用，请稍后刷新。"));
      hosts.value = peers.entries.filter(host => host.deviceId !== gatewayStore.meta.rabiLinkRelay?.deviceId);
      hostError.value = peers.rejected ? t("部分跨设备主机记录无法显示。") : "";
    }).catch(reason => {
      if (!controller.signal.aborted) hostError.value = reason instanceof Error && reason.name === "TimeoutError" ? t("跨设备主机列表读取超时。") : userFacingError(reason);
    });
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(getTimeoutMs("webgui.lanAgents.read", 15000))]);
    void reads.meta.then(meta => {
      if (controller.signal.aborted) return;
      managerGuid.value = text(meta?.rabiGuid);
      managerUrl.value = managerAddress(meta, deviceId, localLanUrl.value);
    }).catch(() => {});
    await Promise.all([
      reads.request(peerManagerPath(deviceId, "/api/lan-agent/instances"), signal).then(response => {
        if (!controller.signal.aborted && previewAccessDenied(response.status)) {
          instances.value = [];
          instancePreview.value = [];
          hasLiveInstances.value = false;
          writePersistentPreview(instancePreviewKey(deviceId), undefined);
        }
        return readJson(response);
      }).then(body => {
        if (controller.signal.aborted) return;
        const catalog = readInstanceCatalog(body.instances, deviceId);
        if (!catalog) throw new Error("读取执行实例列表失败");
        instances.value = catalog.entries;
        hasLiveInstances.value = true;
        writePersistentPreview(instancePreviewKey(deviceId), catalog.entries.map(instance => ({
          instanceId: instance.instanceId, name: instance.name, hostname: instance.hostname,
          local: instance.local, connected: false,
          agents: instance.agents.map(({ agentId, name, provider }) => ({ agentId, name, provider, enabled: false })),
        } satisfies AgentInstance)));
        invalidInstanceRows.value = catalog.rejected;
      }).catch(reason => {
        if (!controller.signal.aborted) error.value = userFacingError(reason);
      }),
      reads.catalog.then(body => {
        if (controller.signal.aborted) return;
        releaseVersion.value = text(body.releaseVersion);
        releasePublicKeySha256.value = text(body.releasePublicKeySha256);
        const nodeRows = catalogRows<NodeStatus>(body.nodes, "nodeId", row => typeof row.connected === "boolean" ? row as NodeStatus : undefined);
        const taskRows = catalogRows<Task>(body.tasks, "taskId", row => {
          if (!text(row.nodeId).trim()) return;
          return { ...row, status: text(row.status), updatedAt: text(row.updatedAt) } as Task;
        });
        hasNodeCatalog.value = !!nodeRows;
        if (nodeRows) { nodes.value = nodeRows.entries; invalidNodeRows.value = nodeRows.rejected; }
        if (taskRows) { tasks.value = taskRows.entries; invalidTaskRows.value = taskRows.rejected; hasTaskCatalog.value = true; }
        incompleteCatalog.value = !nodeRows || !taskRows;
      }).catch(reason => {
        if (controller.signal.aborted) return;
        hasNodeCatalog.value = false;
        if (previewAccessDenied(reason?.status)) {
          nodes.value = [];
          tasks.value = [];
          hasTaskCatalog.value = false;
          releaseVersion.value = "";
          releasePublicKeySha256.value = "";
          invalidNodeRows.value = 0;
          invalidTaskRows.value = 0;
          incompleteCatalog.value = false;
        }
        error.value ||= userFacingError(reason);
      })
    ]);
  } catch (reason) {
    if (!controller.signal.aborted) error.value = userFacingError(reason);
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
  // The toolbar reports the whole refresh. A slow cross-device directory must
  // not delay rendering this host's instances or enabling node enrollment.
  if (includeHostDirectory && !controller.signal.aborted && !error.value && !invalidRows.value && !incompleteCatalog.value) await directoryRead;
}

async function requestUpdate(nodeId: string): Promise<void> {
  const node = nodeById.value.get(nodeId);
  if (!hasNodeCatalog.value || updatingNodeId.value || !node?.connected || node.releaseSelectionIssue === "invalid_selection") return;
  const deviceId = ownerDeviceId.value;
  updatingNodeId.value = nodeId;
  error.value = "";
  try {
    await readJson(await fetch(peerManagerPath(deviceId, `/api/lan-agent/nodes/${encodeURIComponent(nodeId)}/update`), {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabiroute-webgui-token": connectionToken.value },
      body: "{}"
    }));
    if (!disposed && deviceId === ownerDeviceId.value) await refresh();
  } catch (reason) {
    if (!disposed && deviceId === ownerDeviceId.value) error.value = userFacingError(reason);
  } finally {
    updatingNodeId.value = "";
  }
}

watch(ownerDeviceId, () => {
  enrollmentGeneration++;
  managerUrl.value = ""; managerGuid.value = ""; releaseVersion.value = ""; releasePublicKeySha256.value = "";
  addressOverride.value = ""; completedEnrollment.value = undefined; ticketExpiresAt.value = ""; enrollmentError.value = ""; manualCopy.value = undefined; enrollmentOpen.value = false;
  instances.value = []; nodes.value = []; tasks.value = [];
  hasNodeCatalog.value = false;
  hasTaskCatalog.value = false;
  hasLiveInstances.value = false;
  instancePreview.value = readPersistentPreview(instancePreviewKey(ownerDeviceId.value)) ?? [];
  invalidInstanceRows.value = 0; invalidNodeRows.value = 0; invalidTaskRows.value = 0; incompleteCatalog.value = false;
  namingInstance.value = undefined; addingInstanceId.value = "";
  void refresh();
});
watch(enrollmentOpen, open => {
  if (!open) { enrollmentGeneration++; manualCopy.value = undefined; }
});
function refreshFromPage(event: Event): void {
  const read = refresh(true);
  const controller = refreshController;
  trackPageRefresh(event, read.then(() => {
    if (disposed || controller?.signal.aborted) return;
    const updated = !error.value && !hostError.value && !invalidRows.value && !incompleteCatalog.value;
    return { updated, message: updated ? t("节点和执行实例已刷新") : t("部分状态未能刷新，请重试。") };
  }));
}
const refreshFromManager = () => { void refresh(); };
onMounted(() => {
  window.addEventListener(pageRefreshEvent, refreshFromPage);
  managerEvents = managerEventSource("/api/events");
  let connected = false;
  managerEvents.addEventListener("ready", () => {
    if (connected) refreshFromManager();
    connected = true;
  });
  managerEvents.addEventListener("rabilink_devices_changed", refreshFromManager);
  void refresh();
});
onBeforeUnmount(() => {
  disposed = true;
  refreshController?.abort();
  managerEvents?.close();
  window.removeEventListener(pageRefreshEvent, refreshFromPage);
});
</script>

<template>
  <v-container class="lan-agents-page" fluid>
    <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
      <div>
        <h2 class="text-subtitle-1 font-weight-bold">节点管理</h2>
        <p class="text-body-2 lan-muted mb-0">
          {{ selectedHostName }}
          <template v-if="hasLiveInstances"> · 在线 {{ onlineCount }} / {{ instances.length }} 个执行实例。</template>
          <template v-else-if="instancePreview.length">{{ locale === 'en'
            ? ` · Last read · ${instancePreview.length} execution instances`
            : ` · 上次读取 · ${instancePreview.length} 个执行实例。` }}</template>
        </p>
      </div>
      <div class="d-flex flex-wrap ga-2">
        <v-btn prepend-icon="mdi-plus" color="primary" @click="openEnrollment">接入节点</v-btn>
        <v-btn :loading="loading && !displayedInstances.length && !error" prepend-icon="mdi-refresh" variant="tonal" @click="refresh()">刷新</v-btn>
      </div>
    </div>

    <v-autocomplete :model-value="ownerDeviceId" :items="hostItems" label="电脑主机" density="compact" :disabled="savingName || !!updatingNodeId || !!issuingTicket" @update:model-value="value => router.replace({ query: { ...route.query, deviceId: value || undefined } })" />
    <v-alert v-if="hostError" type="info" variant="tonal" class="mb-3">{{ hostError }}</v-alert>

    <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
    <v-alert v-if="invalidRows || incompleteCatalog" type="info" variant="tonal" class="mb-3">{{ t('部分节点、Agent 或任务记录无法显示。') }}</v-alert>
    <v-dialog :model-value="!!namingInstance" :persistent="savingName" max-width="480" @update:model-value="value => { if (!value && !savingName) namingInstance = undefined; }">
      <v-card title="修改名称">
        <v-card-text>
          <p class="text-caption mb-3">{{ namingInstance?.address || namingInstance?.instanceId }}</p>
          <v-text-field v-model="nodeName" label="电脑名称" :placeholder="namingInstance?.hostname || namingInstance?.instanceId" hint="留空使用电脑名；离线也可修改。" persistent-hint maxlength="80" counter="80" autofocus :disabled="savingName" @keydown.enter.prevent="saveName" />
          <v-alert v-if="nameError" type="error" variant="tonal" class="mt-3">{{ nameError }}</v-alert>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn :disabled="savingName" @click="namingInstance = undefined">取消</v-btn><v-btn color="primary" :loading="savingName" @click="saveName">保存名称</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
    <v-dialog v-model="enrollmentOpen" max-width="480">
    <v-card>
      <v-card-title>接入节点</v-card-title>
      <v-card-text>
        <p class="mb-3">将接入指令粘贴到目标电脑的私密 Agent 聊天，或下载脚本后在目标电脑直接运行。</p>
        <div class="d-flex flex-wrap ga-2">
          <v-btn prepend-icon="mdi-content-copy" color="primary" :loading="issuingTicket === 'copy'" :disabled="!!issuingTicket" @click="prepareEnrollment('copy')">复制接入指令</v-btn>
          <v-btn prepend-icon="mdi-download" variant="tonal" :loading="issuingTicket === 'script'" :disabled="!!issuingTicket" @click="prepareEnrollment('script')">生成接入脚本</v-btn>
        </div>
        <v-alert v-if="completedEnrollment === 'copy'" type="success" variant="tonal" density="compact" class="mt-3">已复制 · 有效至 {{ formatTime(ticketExpiresAt) }}</v-alert>
        <v-alert v-if="completedEnrollment === 'script'" type="success" variant="tonal" density="compact" class="mt-3">
          <p>已生成含一次性凭证的脚本。仅传给目标电脑，在 Node.js 22.13 或更新版本下运行：</p>
          <code>node rabi-node-enroll.mjs</code>
          <p class="mt-1">凭证有效至 {{ formatTime(ticketExpiresAt) }}</p>
        </v-alert>
        <v-alert v-if="enrollmentError" type="error" variant="tonal" density="compact" class="mt-3">{{ enrollmentError }}</v-alert>
        <v-textarea v-if="manualCopy" :model-value="manualCopy.prompt" label="手动复制接入指令" readonly rows="4" class="mt-3" />
        <details class="mt-4">
          <summary class="text-caption">连接设置</summary>
          <v-text-field v-model="addressOverride" :placeholder="managerUrl" label="目标电脑可访问的 RabiRoute 地址" density="compact" hide-details class="mt-2" :disabled="!!issuingTicket" @update:model-value="completedEnrollment = undefined; enrollmentError = ''; manualCopy = undefined" />
        </details>
      </v-card-text>
      <v-card-actions><v-spacer /><v-btn @click="enrollmentOpen = false">关闭</v-btn></v-card-actions>
    </v-card>
    </v-dialog>
    <v-expansion-panels class="mb-4">
      <v-expansion-panel title="高级信息">
        <v-expansion-panel-text>
          <p>发布版本：{{ releaseVersion || "未发布" }}</p>
          <p v-if="releasePublicKeySha256" class="text-caption fingerprint">发布公钥 SHA-256：{{ releasePublicKeySha256 }}</p>
        </v-expansion-panel-text>
      </v-expansion-panel>
    </v-expansion-panels>
    <v-alert v-if="hasLiveInstances && hasNodeCatalog && !invalidNodeRows && !loading && !nodes.length" type="info" variant="tonal" class="mb-4">
      当前主机的终端与电脑能力可直接使用。其他电脑可通过「接入节点」加入此主机。
    </v-alert>

    <section v-if="displayedInstances.length" class="node-instances" :aria-label="t('执行实例')">
      <h3>{{ t('执行实例') }}</h3>
      <v-expansion-panels multiple variant="accordion">
      <v-expansion-panel v-for="instance in displayedInstances" :key="instance.instanceId" elevation="0">
        <div class="instance-row">
          <v-expansion-panel-title>
            <v-icon class="instance-icon" :icon="instance.local ? 'mdi-desktop-classic' : 'mdi-monitor'" aria-hidden="true" />
            <span class="instance-title">
              <strong>{{ instance.local ? selectedHostName : agentInstanceDisplayName(instance) }}</strong>
              <small v-if="!instance.local && instance.address" data-no-i18n>{{ instance.address }}</small>
            </span>
            <span class="instance-count" data-no-i18n>Agent · {{ instance.agents.length }}</span>
            <v-chip v-if="hasLiveInstances" size="small" :color="instance.connected ? 'success' : 'default'">{{ instance.connected ? "在线" : "离线" }}</v-chip>
          </v-expansion-panel-title>
          <v-btn v-if="hasLiveInstances && !instance.local" icon="mdi-pencil" size="small" variant="text" title="修改名称" aria-label="修改名称" @click.stop="editName(instance)" />
        </div>
        <v-expansion-panel-text v-if="hasLiveInstances">
          <v-expansion-panels multiple>
            <v-expansion-panel v-for="agent in instance.agents" :key="agent.agentId">
              <v-expansion-panel-title>{{ agent.name }}</v-expansion-panel-title>
              <v-expansion-panel-text>
                <InstanceAgentSettings v-if="!instance.local || ['codex-desktop', 'dsh'].includes(agent.provider)" :instance="instance" :agent="agent" @saved="refresh" />
                <v-btn v-for="route in agentRoutes(instance, agent.agentId, agent.routeId)" :key="route.id" class="mt-3 mr-2 text-none" :to="routeScopedAdaptersPath(route.id)" data-no-i18n>{{ route.routeName || route.id }}{{ locale === 'en' ? ': ' : '：' }}{{ t('路由与 Agent 设置') }}</v-btn>
              </v-expansion-panel-text>
            </v-expansion-panel>
          </v-expansion-panels>
          <p v-if="!instance.agents.length" class="text-body-2 my-3">{{ instance.local ? t('此实例尚未添加 Agent。') : '按每次请求的 Agent 类型和完整会话 ID 使用执行程序；可按需配置连接参数。' }}</p>
          <v-btn class="mt-3 mr-2" variant="tonal" prepend-icon="mdi-monitor" :to="{path:'/rabilink',query:{tab:'computer',deviceId:instance.ownerDeviceId || undefined,instanceId:instance.instanceId}}">前往电脑控制</v-btn>
          <template v-if="!instance.local">
            <v-btn class="mt-3 mr-2" :disabled="!instance.connected" @click="addingInstanceId = addingInstanceId === instance.instanceId ? '' : instance.instanceId">配置执行程序</v-btn>
            <InstanceAgentSettings v-if="addingInstanceId === instance.instanceId" class="mt-4" :instance="instance" :agent="{ agentId: '', name: 'Agent', provider: instance.agents[0]?.provider || 'codex-desktop', enabled: true }" @saved="addingInstanceId = ''; refresh()" />
            <p v-if="nodeById.get(instance.instanceId)?.releaseSelectionIssue === 'invalid_selection'" class="text-body-2 mt-3">{{ t("此节点的版本分配记录无效。") }}</p>
            <v-btn v-else-if="nodeById.has(instance.instanceId)" class="mt-3" :disabled="!hasNodeCatalog || !!updatingNodeId || !nodeById.get(instance.instanceId)?.connected" :loading="updatingNodeId === instance.instanceId" @click="requestUpdate(instance.instanceId)">{{ t("更新连接程序") }}</v-btn>
          </template>
        </v-expansion-panel-text>
        <v-expansion-panel-text v-else>
          <p v-for="agent in instance.agents" :key="agent.agentId" class="text-body-2 mb-1">{{ agent.name }}</p>
        </v-expansion-panel-text>
      </v-expansion-panel>
      </v-expansion-panels>
    </section>

    <v-card v-if="hasTaskCatalog" class="node-tasks mt-3" variant="flat" data-no-i18n>
      <v-card-title class="text-subtitle-1">{{ taskCopy.title }}</v-card-title>
      <v-table density="compact">
        <thead>
          <tr><th>{{ taskCopy.node }}</th><th>{{ taskCopy.status }}</th><th>{{ taskCopy.updatedAt }}</th><th>{{ taskCopy.result }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="task in tasks" :key="task.taskId" class="node-task" :data-status="task.status">
            <td :title="task.nodeId">{{ agentInstanceDisplayName(instanceById.get(task.nodeId) || { instanceId: task.nodeId }) }}</td>
            <td><span class="task-status">{{ lanAgentTaskStatus(task.status, locale) }}</span></td>
            <td class="task-updated" :data-label="taskCopy.updatedAt">{{ formatTime(task.updatedAt) }}</td>
            <td>{{ lanAgentTaskMessage(text(task.error) || text(task.result) || "—", locale) }}</td>
          </tr>
          <tr v-if="!tasks.length"><td colspan="4" class="lan-muted">{{ taskCopy.empty }}</td></tr>
        </tbody>
      </v-table>
    </v-card>
  </v-container>
</template>

<style scoped>
.lan-agents-page { max-width: 1480px; container-type: inline-size; }
.detail-row { display: grid; grid-template-columns: minmax(0, 110px) minmax(0, 1fr); gap: 12px; margin: 8px 0; }
.lan-muted { color: var(--rr-muted) !important; opacity: 1 !important; }
.detail-row span { color: var(--rr-muted-soft); opacity: 1; }
.detail-row b { overflow-wrap: anywhere; }
.fingerprint { overflow-wrap: anywhere; }
.node-instances, .node-tasks { border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); background: var(--rr-surface); }
.node-instances { padding: 16px; }
.node-instances h3 { font-size: 1rem; color: var(--rr-heading); margin-bottom: 10px; }
.instance-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.instance-row > .v-expansion-panel-title { flex: 1; min-width: 0; gap: 14px; padding: 12px 8px; }
.instance-title { display: grid; gap: 3px; flex: 1; min-width: 0; line-height: 1.45; overflow-wrap: anywhere; }
.instance-title strong { color: var(--rr-heading); font-size: .9375rem; }
.instance-icon { width: 36px; height: 36px; color: var(--rr-accent-text); background: var(--rr-accent-surface); border-radius: var(--rr-radius-m); }
.instance-title small, .instance-count, .task-updated { font-size: .8125rem; color: var(--rr-muted); font-variant-numeric: tabular-nums; }
.node-tasks td { overflow-wrap: anywhere; padding-block: 10px; }
.task-status { font-size: .8125rem; font-weight: 600; white-space: nowrap; }
[data-status="completed"] .task-status { color: var(--rr-success-text); }
[data-status="failed"] .task-status { color: var(--rr-error-text); }
[data-status="interrupted"] .task-status { color: var(--rr-warning-text); }
[data-status="progress"] .task-status { color: var(--rr-accent-text); }
@container (max-width: 665px) {
  .node-instances { padding: 12px; }
  .instance-row > .v-expansion-panel-title { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 5px 8px; padding-inline: 3px; }
  .instance-icon { display: none; }
  .instance-title { grid-column: 1; grid-row: 1; }
  .instance-count { grid-column: 1; grid-row: 2; }
  .instance-row .v-chip { grid-column: 2; grid-row: 1 / 3; }
  .instance-row :deep(.v-expansion-panel-title__icon) { grid-column: 3; grid-row: 1 / 3; }
  .node-tasks thead { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
  .node-tasks .node-task { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 12px; border-top: 1px solid var(--rr-border); padding: 12px 16px; }
  .node-tasks .v-table .node-task[data-status] > td { height: auto; padding: 0; border: 0; }
  .node-task td:nth-child(n + 3) { grid-column: 1 / -1; }
  .task-updated::before { content: attr(data-label) " · "; }
}
</style>
