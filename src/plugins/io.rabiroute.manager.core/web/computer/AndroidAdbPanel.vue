<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { managerAccessToken, managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { peerManagerPath } from "../../../../../ribiwebgui/src/peerManagerTarget";
import { readPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { requestDeviceScreenOperation, type AndroidAdbAction, type AndroidControlAction, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";

type App = { packageId: string; versionCode: string; versionName?: string };
type InstallReceipt = { state: string; received?: number; size?: number; app?: App; detail?: string };
const props = defineProps<{ entry: AndroidDisplayDirectoryEntry }>();
const { t } = useI18n();
const lifetime = new AbortController();
const apps = ref<App[]>([]);
const packageId = ref<string | null>(null);
const logs = ref<Array<{ pid: string; text: string }>>([]);
const file = ref<File>();
const storageKey = "rabi-adb-install:" + JSON.stringify([props.entry.target.ownerDeviceId, props.entry.target.bridgeId]);
const installId = ref(window.sessionStorage.getItem(storageKey) || undefined);
const receiptPreviewKey = (id: string) => [storageKey, id];
const receipt = ref(installId.value ? readPreview<InstallReceipt>(receiptPreviewKey(installId.value)) : undefined);
const busy = ref("");
const refreshingApps = ref(false);
const message = ref("");
const maxApkBytes = ref(512 * 1024 * 1024);
const chunkBytes = ref(192 * 1024);
const canInstall = computed(() => props.entry.capabilities.includes("adb.install.begin"));
const appItems = computed(() => apps.value.map(app => ({ title: app.packageId, value: app.packageId, subtitle: t("版本代码") + " " + app.versionCode })));
const running = computed(() => receipt.value?.state === "uploading" || receipt.value?.state === "installing");
const percent = computed(() => receipt.value?.size ? Math.round((receipt.value.received ?? 0) / receipt.value.size * 100) : 0);
const labels: Record<string, string> = { uploading: "正在上传 APK", installing: "手机正在安装 APK",
  installed: "已安装并核对版本", failed: "APK 安装失败", uncertain: "结果待确认，请查看应用版本",
  cancelled: "已取消 APK 上传", absent: "原安装回执已过期" };
const controlStorageKey = storageKey + ":control";
const browserStorageKey = "rabi-adb-control-browser";
let uploadFile: File | undefined;
let appReadVersion = 0;
let launch: { packageId: string; requestId: string } | undefined;
let receiptEvents: EventSource | undefined;
let receiptReadQueued = false;

function requestReceiptRead() {
  if (lifetime.signal.aborted || document.hidden || !props.entry.online || !installId.value) return;
  if (busy.value) {
    receiptReadQueued = true;
    return;
  }
  void perform("receipt", checkReceipt);
}

function syncReceiptEvents() {
  if (lifetime.signal.aborted || document.hidden || !props.entry.online || !installId.value) {
    receiptEvents?.close();
    receiptEvents = undefined;
    return;
  }
  if (receiptEvents) return;
  const { bridgeId, ownerDeviceId } = props.entry.target;
  const stream = managerEventSource(peerManagerPath(ownerDeviceId ?? "", "/api/events"));
  receiptEvents = stream;
  stream.addEventListener("open", () => { if (receiptEvents === stream) requestReceiptRead(); });
  stream.addEventListener("plugin_event", event => {
    if (receiptEvents !== stream) return;
    try {
      const payload = JSON.parse(event.data);
      const change = payload?.data?.instanceId ? payload.data : payload;
      if (change?.instanceId === "manager:route-control" && change.name === "android.adb.install.changed"
          && change.data?.bridgeId === bridgeId) requestReceiptRead();
    } catch { /* Ignore unrelated or malformed notifications. */ }
  });
}
onBeforeUnmount(() => {
  lifetime.abort();
  document.removeEventListener("visibilitychange", syncReceiptEvents);
  syncReceiptEvents();
});
watch(packageId, () => { logs.value = []; });
watch([installId, () => props.entry.online], syncReceiptEvents);

function call(input: AndroidAdbAction | AndroidControlAction) {
  const scoped = input.action.startsWith("control.") || ("controlSessionId" in input && Boolean(input.controlSessionId));
  if (!scoped) return requestDeviceScreenOperation(props.entry.target, input, lifetime.signal, managerAccessToken());
  const webSessionToken = window.sessionStorage.getItem(browserStorageKey) || browserUuid();
  window.sessionStorage.setItem(browserStorageKey, webSessionToken);
  return requestDeviceScreenOperation(props.entry.target, { ...input, webSessionToken }, lifetime.signal, managerAccessToken());
}

async function endControl(controlSessionId: string | undefined) {
  if (!controlSessionId || controlSessionId === "pending") return;
  try {
    await call({ action: "control.end", controlSessionId });
    window.sessionStorage.removeItem(controlStorageKey);
  } catch {
    if (!lifetime.signal.aborted) message.value = "安装回执已保留，操控会话释放待确认";
  }
}

async function perform(kind: string, work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = kind;
  message.value = "";
  try { await work(); }
  catch (error) {
    if (!lifetime.signal.aborted) message.value = error instanceof Error && error.message === "ANDROID_ADB_INSTALL_BUSY"
      ? "这台手机已有 APK 安装任务" : "操作结果待确认，请重试或查看原回执";
  } finally {
    busy.value = "";
    if (receiptReadQueued) {
      receiptReadQueued = false;
      requestReceiptRead();
    }
  }
}

async function readApps() {
  const version = ++appReadVersion;
  const value = await call({ action: "adb.apps.list" });
  if (version === appReadVersion && !lifetime.signal.aborted) apps.value = Array.isArray(value.apps) ? value.apps : [];
}

async function refresh() {
  if (refreshingApps.value) return;
  refreshingApps.value = true;
  message.value = "";
  requestReceiptRead();
  try {
    const [value] = await Promise.all([call({ action: "adb.status" }), readApps()]);
    if (typeof value.maxApkBytes === "number") maxApkBytes.value = value.maxApkBytes;
    if (typeof value.chunkBytes === "number") chunkBytes.value = value.chunkBytes;
  } catch {
    if (!lifetime.signal.aborted) message.value = "无法刷新应用，请重试";
  } finally {
    refreshingApps.value = false;
  }
}
onMounted(() => {
  document.addEventListener("visibilitychange", syncReceiptEvents);
  syncReceiptEvents();
  if (props.entry.online) void refresh();
});
watch(() => props.entry.online, online => { if (online) void refresh(); });

function choose(value: File | File[] | null) {
  file.value = (Array.isArray(value) ? value[0] : value) ?? undefined;
  message.value = "";
}

function recordInstall(value: InstallReceipt) {
  const previousState = receipt.value?.state;
  receipt.value = value;
  const id = installId.value;
  if (value.state !== "uploading" && value.state !== "installing") {
    if (id) writePreview(receiptPreviewKey(id), undefined);
    installId.value = undefined;
    uploadFile = undefined;
    window.sessionStorage.removeItem(storageKey);
    window.sessionStorage.removeItem(controlStorageKey);
    if (value.state === "installed" && value.app) {
      packageId.value = value.app.packageId;
      file.value = undefined;
    }
  } else if (id && previousState !== value.state) {
    writePreview(receiptPreviewKey(id), { state: value.state, received: value.received, size: value.size });
  }
}

async function checkReceipt() {
  const requestId = installId.value;
  if (!requestId) return;
  const controlSessionId = window.sessionStorage.getItem(controlStorageKey) ?? undefined;
  recordInstall(await call({ action: "adb.install.status", requestId }) as InstallReceipt);
  if (!running.value) await endControl(controlSessionId);
  if (receipt.value?.state === "installed") await readApps();
}

function install() {
  return perform("install", async () => {
    const selected = file.value;
    if (!selected || !/\.apk$/i.test(selected.name) || !selected.size || selected.size > maxApkBytes.value) {
      message.value = "请选择 512 MiB 以内的 APK 文件";
      return;
    }
    const freshInstall = !installId.value;
    const requestId = installId.value ??= browserUuid();
    window.sessionStorage.setItem(storageKey, requestId);
    if (freshInstall && props.entry.capabilities.includes("control.begin")) {
      window.sessionStorage.setItem(controlStorageKey, "pending");
    }
    let controlSessionId: string | undefined;
    if (window.sessionStorage.getItem(controlStorageKey)) {
      const session = await call({ action: "control.begin", requestId });
      if (session.state === "ended") {
        await checkReceipt();
        return;
      }
      if (session.state !== "active" || typeof session.controlSessionId !== "string") {
        message.value = "设备正在操控中，释放后可继续上传";
        return;
      }
      controlSessionId = session.controlSessionId;
      window.sessionStorage.setItem(controlStorageKey, controlSessionId);
    }
    let reply = await call({ action: "adb.install.begin", requestId, fileName: selected.name, size: selected.size, controlSessionId }) as InstallReceipt;
    recordInstall(reply);
    if (reply.state === "uploading") {
      const received = reply.received ?? 0;
      const start = uploadFile === selected ? received : 0;
      if (!received) uploadFile = selected;
      for (let offset = start; offset < selected.size;) {
        const end = Math.min(offset + chunkBytes.value, selected.size);
        const bytes = new Uint8Array(await selected.slice(offset, end).arrayBuffer());
        let binary = "";
        for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
        reply = await call({ action: "adb.install.chunk", requestId, offset, data: btoa(binary), controlSessionId }) as InstallReceipt;
        recordInstall(reply);
        if (reply.state !== "uploading") {
          await endControl(controlSessionId);
          return;
        }
        if ((reply.received ?? 0) < end) throw new Error("APK_CHUNK_NOT_CONFIRMED");
        if (end >= received) uploadFile = selected;
        offset = end;
      }
      recordInstall(await call({ action: "adb.install.commit", requestId, controlSessionId }) as InstallReceipt);
    }
    if (receipt.value?.state === "installing") await checkReceipt();
    else {
      await endControl(controlSessionId);
      if (receipt.value?.state === "installed") await readApps();
    }
  });
}

function cancelUpload() {
  return perform("cancel", async () => {
    const requestId = installId.value;
    if (!requestId) return;
    const controlSessionId = window.sessionStorage.getItem(controlStorageKey) ?? undefined;
    recordInstall(await call({ action: "adb.install.cancel", requestId,
      ...(controlSessionId && controlSessionId !== "pending" ? { controlSessionId } : {}) }) as InstallReceipt);
    await endControl(controlSessionId);
  });
}

function openApp() {
  return perform("open", async () => {
    if (!packageId.value) return;
    if (launch?.packageId !== packageId.value) launch = { packageId: packageId.value, requestId: browserUuid() };
    const value = await call({ action: "adb.apps.open", ...launch });
    if (value.state !== "uncertain") launch = undefined;
    message.value = value.state === "opened" ? "已打开应用" : value.state === "failed" ? "应用无法从桌面打开" : "启动结果待确认，请查看手机画面";
  });
}

function readLogs() {
  return perform("logs", async () => {
    if (!packageId.value) return;
    const value = await call({ action: "adb.logs.read", packageId: packageId.value });
    logs.value = Array.isArray(value.logs) ? value.logs : [];
    if (value.state === "app-stopped") message.value = "应用尚未运行，打开后可以读取日志";
    else if (!logs.value.some(row => row.text)) message.value = "所选应用暂无日志";
  });
}
</script>

<template>
  <section class="adb-panel" :aria-label="t('ADB 调试')">
    <section v-if="canInstall" class="adb-section">
      <h3>{{ t('安装应用') }}</h3>
      <div class="adb-controls">
        <v-file-input :model-value="file ?? null" :label="t('选择 APK')" accept=".apk,application/vnd.android.package-archive"
          density="compact" variant="outlined" hide-details :disabled="Boolean(busy) || receipt?.state === 'installing'" @update:model-value="choose" />
        <v-btn variant="tonal" :loading="busy === 'install'" :disabled="!entry.online || !file || Boolean(busy) || receipt?.state === 'installing'"
          @click="install">{{ t(receipt?.state === 'uploading' ? '继续上传' : '安装 APK') }}</v-btn>
      </div>
      <v-progress-linear v-if="receipt?.state === 'uploading'" :model-value="percent" rounded
        :aria-label="t(labels.uploading)" />
      <div v-if="receipt" class="adb-receipt">
        <span role="status">{{ t(labels[receipt.state] ?? receipt.state) }}<template v-if="receipt.state === 'uploading'"> {{ percent }}%</template>
          <template v-if="receipt.app"> · {{ receipt.app.packageId }} · {{ receipt.app.versionName || receipt.app.versionCode }}</template>
          <template v-if="receipt.detail"> · {{ receipt.detail }}</template>
        </span>
        <v-btn v-if="running" size="small" variant="text" :disabled="!entry.online || Boolean(busy)"
          @click="perform('receipt', checkReceipt)">{{ t('查看回执') }}</v-btn>
        <v-btn v-if="receipt.state === 'uploading'" size="small" variant="text" :disabled="Boolean(busy)"
          @click="cancelUpload">{{ t('取消上传') }}</v-btn>
      </div>
    </section>
    <section class="adb-section">
      <div class="adb-receipt">
        <h3>{{ t('应用与日志') }}</h3>
        <v-btn size="small" prepend-icon="mdi-refresh" variant="text" :loading="refreshingApps" :disabled="!entry.online || refreshingApps"
          @click="refresh">{{ t('刷新应用') }}</v-btn>
      </div>
      <v-autocomplete v-model="packageId" :items="appItems" :label="t('搜索已安装应用')" variant="outlined" density="compact" hide-details
        :disabled="!entry.online || Boolean(busy)" />
      <div class="adb-buttons">
        <v-btn variant="tonal" :loading="busy === 'open'" :disabled="!entry.online || !packageId || Boolean(busy)" @click="openApp">{{ t('打开应用') }}</v-btn>
        <v-btn variant="tonal" :loading="busy === 'logs'" :disabled="!entry.online || !packageId || Boolean(busy)" @click="readLogs">{{ t('读取日志') }}</v-btn>
      </div>
      <pre v-if="logs.some(row => row.text)" class="adb-logs" tabindex="0" :aria-label="t('应用日志')">{{ logs.map(row => row.text).filter(Boolean).join('\n\n') }}</pre>
    </section>
    <p v-if="message" class="adb-status" role="status">{{ t(message) }}</p>
  </section>
</template>

<style scoped>
.adb-panel { display: grid; gap: 16px; padding: 14px; border: 1px solid var(--rr-border); border-radius: 10px; min-width: 0; }
.adb-section { display: grid; min-width: 0; gap: 8px; }
.adb-section h3 { margin: 0; color: var(--rr-heading); font-size: .95rem; }
.adb-controls { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
.adb-buttons, .adb-receipt { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.adb-receipt { justify-content: space-between; }
.adb-receipt span, .adb-status { color: var(--rr-muted); font-size: .85rem; overflow-wrap: anywhere; }
.adb-status { margin: 0; }
.adb-logs { max-height: 18rem; overflow: auto; border: 1px solid var(--rr-border); border-radius: 6px; padding: 8px; margin: 0; font-size: .78rem; }
@media (max-width: 480px) {
  .adb-controls { grid-template-columns: minmax(0, 1fr); }
  .adb-controls :deep(.v-btn) { justify-self: start; }
}
</style>
