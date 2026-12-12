<script setup lang="ts">
import { userFacingError } from "../../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { XiaomiHomeRuntimeSettings, XiaomiHomeSettingsSnapshot } from "@shared/xiaomiHomeSettingsContract";
import { registerPageSaveAction } from "../../../../../../ribiwebgui/src/pageSaveAction";
import { managerResourceUrl } from "../../../../../../ribiwebgui/src/managerApi";
import { homeAssistantDeploymentClient } from "../../../../../../ribiwebgui/src/homeAssistantDeploymentClient";
import { homeAssistantEndpointPresentation } from "../../../../../../ribiwebgui/src/xiaomiHomeCredentialHelp";
import { createRecordingRequestScope, readLatestRecording, releaseRecordingVideo } from "../../recordingsClient";
import { xiaomiHomeSettingsClient, type XiaomiHomeResource } from "../../../../../../ribiwebgui/src/xiaomiHomeSettingsClient";
import RrSkeleton from "../../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";

import type { MessageAdapterScanResult } from "../../../../../../ribiwebgui/src/types";

const props = defineProps<{
  context?: {
    scan?: MessageAdapterScanResult;
    scanError?: string;
    scanLoading?: boolean;
    refreshScan?: () => Promise<void>;
  };
}>();
const monitorRequirement = computed(() => props.context?.scan?.requirements?.find(item => item.id === "event-monitor"));

type XiaomiHomeSettingsDraft = { -readonly [Key in keyof XiaomiHomeRuntimeSettings]: XiaomiHomeRuntimeSettings[Key] };

const snapshot = ref<XiaomiHomeSettingsSnapshot | null>(null);
const draft = ref<XiaomiHomeSettingsDraft | null>(null);
const cameraMotionEntities = ref("");
const cameraAllowedHosts = ref("");
const loading = ref(true);
const saving = ref(false);
const hydrating = ref(true);
const dirty = ref(false);
const error = ref("");
const resources = ref<readonly XiaomiHomeResource[]>([]);
const resourceError = ref("");
const checkingResources = ref(false);
const recorderSetupUrl = ref("");
let recheckAfterAuthorization = false;
const recordingScope = createRecordingRequestScope();
const recordingDialog = ref(false);
const recordingLoading = ref(false);
const recordingNotice = ref("");
const recordingError = ref("");
const recordingUrl = ref("");
const recordingVideo = ref<HTMLVideoElement | null>(null);

function closeRecording(): void {
  recordingScope.cancel();
  releaseRecordingVideo(recordingVideo.value);
  recordingUrl.value = "";
  recordingDialog.value = false;
  recordingLoading.value = false;
}

function playbackFailed(): void {
  closeRecording();
  recordingError.value = "录像无法播放，请重新打开；设置或连接可能已变化。";
}

async function openLatestRecording(): Promise<void> {
  closeRecording();
  recordingNotice.value = "";
  recordingError.value = "";
  const current = snapshot.value;
  if (!current?.settings.agentRoleId?.trim() || draft.value?.agentRoleId.trim() !== current.settings.agentRoleId.trim()) {
    recordingNotice.value = "请先保存事件接收角色。";
    return;
  }
  const ticket = recordingScope.begin();
  recordingLoading.value = true;
  try {
    const result = await readLatestRecording(fetch, current.revision, current.settings.agentRoleId.trim(), ticket.signal);
    if (!ticket.isCurrent()) return;
    if (!result.artifact || !result.mediaPath) {
      recordingNotice.value = "当前角色还没有可用录像。";
      return;
    }
    recordingUrl.value = managerResourceUrl(result.mediaPath);
    recordingDialog.value = true;
  } catch (cause) {
    if (ticket.isCurrent()) recordingError.value = userFacingError(cause);
  } finally {
    if (ticket.isCurrent()) recordingLoading.value = false;
  }
}

watch([() => snapshot.value?.revision, () => draft.value?.agentRoleId], () => {
  closeRecording();
  recordingNotice.value = "";
  recordingError.value = "";
}, { flush: "sync" });
const speechBindings = ref<Array<{ mediaPlayerEntityId: string; notifyEntityId: string; encoding: "text" | "json-array" }>>([]);
const speakers = computed(() => resources.value.filter(item => item.kind === "media_player").map(item => ({ title: item.displayName, value: item.entityId })));
const speechTargets = computed(() => resources.value.filter(item => item.kind === "notify").map(item => ({ title: item.displayName, value: item.entityId })));
async function refreshResources(): Promise<void> {
  if (checkingResources.value) return;
  checkingResources.value = true;
  try { resources.value = await xiaomiHomeSettingsClient.listResources(); resourceError.value = ""; }
  catch (cause) { resourceError.value = userFacingError(cause); }
  finally { checkingResources.value = false; }
}

const cameras = computed(() => resources.value.filter(item => item.kind === "camera" && item.available));

async function refreshRecorderSetup(): Promise<void> {
  try {
    const savedAddress = snapshot.value?.settings.baseUrl ?? "";
    const deployment = await homeAssistantDeploymentClient.read();
    if (snapshot.value?.settings.baseUrl !== savedAddress) return;
    const endpoint = homeAssistantEndpointPresentation(deployment, savedAddress, savedAddress);
    recorderSetupUrl.value = endpoint.serviceReady
      ? new URL("/_my_redirect/config_flow_start?domain=xiaomi_miot", endpoint.loginUrl).href
      : "";
  } catch { recorderSetupUrl.value = ""; }
}

function recheckRecorderOnReturn(): void {
  if (!recheckAfterAuthorization || document.hidden) return;
  recheckAfterAuthorization = false;
  void refreshResources();
}
const ready = computed(() => !loading.value && !!snapshot.value && !!draft.value);
let unregisterSaveAction: (() => void) | undefined;

const RECOMMENDED_MEDIA_HOSTS = [
  "fds.api.xiaomi.com",
  "cn.fds.api.xiaomi.com",
  "api.io.mi.com",
  "cdn.fds.api.xiaomi.com"
] as const;

function lines(value: readonly string[]): string {
  return value.join("\n");
}

function parsedLines(value: string): readonly string[] {
  return [...new Set(value.split(/[,\n]/).map(item => item.trim()).filter(Boolean))];
}

function applyRecommendedHosts(): void {
  const current = parsedLines(cameraAllowedHosts.value);
  const merged = [...new Set([...current, ...RECOMMENDED_MEDIA_HOSTS])];
  cameraAllowedHosts.value = lines(merged);
  dirty.value = true;
}

function hydrate(value: XiaomiHomeSettingsSnapshot): void {
  hydrating.value = true;
  snapshot.value = value;
  draft.value = structuredClone(value.settings);
  speechBindings.value = structuredClone(value.settings.speechBindings ?? []) as typeof speechBindings.value;
  cameraMotionEntities.value = lines(value.settings.cameraMotionEntityIds);
  cameraAllowedHosts.value = lines(value.settings.cameraClipAllowedHosts);
  void nextTick(() => {
    dirty.value = false;
    hydrating.value = false;
  });
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    hydrate(await xiaomiHomeSettingsClient.read());
    void refreshResources();
    void refreshRecorderSetup();
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    loading.value = false;
  }
}

const settingsSnapshot = computed(() => JSON.stringify([draft.value, cameraMotionEntities.value, cameraAllowedHosts.value, speechBindings.value]));

async function save(): Promise<void> {
  if (!snapshot.value || !draft.value || saving.value) return;
  saving.value = true;
  try {
    const submitted = settingsSnapshot.value;
    const settings: XiaomiHomeRuntimeSettings = {
      ...draft.value,
      speechBindings: speechBindings.value,
      cameraMotionEntityIds: parsedLines(cameraMotionEntities.value),
      cameraClipAllowedHosts: parsedLines(cameraAllowedHosts.value)
    };
    const committed = await xiaomiHomeSettingsClient.update(snapshot.value, settings);
    if (settingsSnapshot.value === submitted) hydrate(committed);
    else snapshot.value = committed;
    error.value = "";
    await props.context?.refreshScan?.();
  } catch (cause) {
    error.value = userFacingError(cause);
    throw cause;
  } finally {
    saving.value = false;
  }
}

watch([draft, cameraMotionEntities, cameraAllowedHosts, speechBindings], () => {
  if (!hydrating.value && ready.value) dirty.value = true;
}, { deep: true });

onMounted(() => {
  unregisterSaveAction = registerPageSaveAction({ dirty, ready, saving, save }, 350, settingsSnapshot);
  window.addEventListener("focus", recheckRecorderOnReturn);
  document.addEventListener("visibilitychange", recheckRecorderOnReturn);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener("focus", recheckRecorderOnReturn);
  document.removeEventListener("visibilitychange", recheckRecorderOnReturn);
  closeRecording();
  unregisterSaveAction?.();
});
</script>

<template>
  <v-card class="app-card glass-card section-card xiaomi-home-message-endpoint-settings">
    <div class="section-title-row">
      <div>
        <div class="section-title">事件、设备控制与录像基础设置</div>
        <div class="section-note">配置底层连接开关与媒体参数；具体摄像头的业务触发规则请前往「角色配置 → 自动化」添加。</div>
      </div>
      <v-chip v-if="snapshot" size="small" variant="tonal" :color="snapshot.source === 'runtime' ? 'success' : 'info'">
        {{ snapshot.source === "runtime" ? "本机设置" : "Profile 默认值" }}
      </v-chip>
    </div>
    <div v-if="loading" role="status" aria-label="正在读取设置…" class="mb-3"><RrSkeleton variant="text" :lines="4" /></div>
    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>

    <template v-if="draft">
      <div class="xiaomi-switch-grid mt-2">
        <section aria-label="监听设备事件">
          <v-switch v-model="draft.eventMonitorEnabled" label="监听设备事件" color="success" inset hide-details />
          <div v-if="draft.eventMonitorEnabled !== snapshot?.settings.eventMonitorEnabled" class="section-note">尚未保存</div>
          <div v-else-if="!draft.eventMonitorEnabled" class="section-note">已关闭</div>
          <v-alert v-else-if="context?.scanError" type="error" variant="tonal" density="compact">{{ context.scanError }}</v-alert>
          <div v-else role="status" class="section-note">{{ monitorRequirement?.detail || '尚未检查' }}</div>
          <v-btn size="small" variant="text" :loading="context?.scanLoading" @click="context?.refreshScan?.()">检查事件监听</v-btn>
        </section>
        <section aria-label="设备控制"><div class="text-subtitle-2">设备控制</div><div class="section-note">连接成功后即可使用设备支持的动作。</div></section>
        <section aria-label="摄像头事件录像">
          <v-switch v-model="draft.cameraClipCaptureEnabled" label="保存移动事件录像" color="warning" inset hide-details />
          <div class="section-note">{{ draft.cameraClipCaptureEnabled !== snapshot?.settings.cameraClipCaptureEnabled ? '尚未保存' : draft.cameraClipCaptureEnabled ? '已开启' : '已关闭' }}</div>
          <p v-if="checkingResources" role="status" class="section-note">正在检查摄像头…</p>
          <p v-else-if="resourceError" role="status" class="section-note">暂时读不到设备。请先在「连接」页检查 Home Assistant。</p>
          <p v-else-if="!cameras.length" role="status" class="section-note">还没有可用的摄像头实体。要接入米家云录像，请先安装 Xiaomi Miot Auto，再在授权页只选需要录像的摄像头。</p>
          <p v-else role="status" class="section-note">已发现摄像头。触发一次移动事件，再打开最新录像确认是否保存成功。</p>
          <div class="recording-actions mt-2">
            <v-btn v-if="!checkingResources && !resourceError && !cameras.length && recorderSetupUrl" size="small" variant="tonal" color="primary" :href="recorderSetupUrl" target="_blank" rel="noopener noreferrer" @click="recheckAfterAuthorization = true">打开录像授权</v-btn>
            <v-btn size="small" variant="text" :loading="checkingResources" @click="refreshResources(); refreshRecorderSetup()">检查摄像头</v-btn>
            <v-btn size="small" variant="tonal" :loading="recordingLoading" :disabled="!snapshot || recordingLoading" @click="openLatestRecording">打开最新录像</v-btn>
          </div>
          <div v-if="recordingNotice" role="status" class="section-note">{{ recordingNotice }}</div>
          <v-alert v-if="recordingError" type="error" variant="tonal" density="compact" class="mt-2">{{ recordingError }}</v-alert>
        </section>
      </div>

      <section aria-label="音箱播报" class="media-hosts-card mt-3 pa-4">
        <div class="text-subtitle-2 font-weight-bold">音箱播报</div>
        <div class="section-note">将音箱绑定到它的“播放文本”服务，保存后 Agent 可以播报文字。请核对设备归属，选择播报服务。</div>
        <v-alert v-if="resourceError" type="info" density="compact" variant="tonal">{{ resourceError }}；设备选择仅支持在运行 Rabi 的电脑上访问。</v-alert>
        <TransitionGroup name="rr-list" tag="div" class="xiaomi-form-grid mt-3">
          <div v-for="(binding, index) in speechBindings" :key="index" class="xiaomi-binding-row">
            <v-autocomplete v-model="binding.mediaPlayerEntityId" :items="speakers" label="音箱" />
            <v-autocomplete v-model="binding.notifyEntityId" :items="speechTargets" label="文字播报服务" />
            <v-autocomplete v-model="binding.encoding" :items="[{title: '小米文字播报', value: 'json-array'}, {title: '普通文本通知', value: 'text'}]" label="服务格式" />
            <v-btn variant="text" @click="speechBindings.splice(index, 1)">移除绑定</v-btn>
          </div>
        </TransitionGroup>
        <v-btn size="small" variant="tonal" class="mt-2" @click="speechBindings.push({mediaPlayerEntityId: '', notifyEntityId: '', encoding: 'json-array'})">添加音箱</v-btn>
        <v-btn size="small" variant="text" class="mt-2" @click="refreshResources">刷新设备</v-btn>
      </section>
      <div class="media-hosts-card mt-3 pa-4">
        <div class="d-flex align-center justify-space-between mb-1">
          <div>
            <div class="text-subtitle-2 font-weight-bold">录像媒体域名限制（可选）</div>
            <div class="text-caption text-medium-emphasis">留空不限域名；填写后只从指定主机下载，规则同时作用于跳转、切片和密钥。支持 HTTP(S)。</div>
          </div>
          <v-btn
            size="small"
            variant="tonal"
            color="info"
            prepend-icon="mdi-playlist-check"
            title="自动填入小米云端对象存储（FDS/CDN）常用域名"
            @click="applyRecommendedHosts"
          >
            填入小米推荐 CDN
          </v-btn>
        </div>
        <v-textarea
          v-model="cameraAllowedHosts"
          placeholder="fds.api.xiaomi.com&#10;cn.fds.api.xiaomi.com&#10;api.io.mi.com&#10;cdn.fds.api.xiaomi.com"
          rows="3"
          density="compact"
          variant="outlined"
          class="mt-2"
          hint="每行一个 HTTPS 主机；只放行真实事件录像切片使用的域名。"
          persistent-hint
        />
      </div>

      <v-expansion-panels variant="accordion" class="mt-3">
        <v-expansion-panel>
          <v-expansion-panel-title>高级设置</v-expansion-panel-title>
          <v-expansion-panel-text>
            <div class="xiaomi-form-grid">
              <v-autocomplete v-model="draft.eventDeliveryMode" label="事件投递范围" :items="[{ title: '重要事件', value: 'significant' }, { title: '全部状态变化', value: 'all' }]" />
              <v-text-field v-model="draft.agentRoleId" label="事件接收角色" />
              <v-text-field v-model.number="draft.requestTimeoutMs" type="number" min="250" max="30000" label="Home Assistant 请求超时（毫秒）" />
              <v-text-field v-model="draft.ffmpegPath" label="ffmpeg 路径" />
              <v-text-field v-model="draft.ffprobePath" label="ffprobe 路径" />
              <v-text-field v-model.number="draft.cameraClipRequestTimeoutMs" type="number" min="1000" max="30000" label="录像分片请求超时（毫秒）" />
              <v-text-field v-model.number="draft.cameraClipMaxSegments" type="number" min="1" max="500" label="单段录像最大分片数" />
              <v-text-field v-model.number="draft.cameraClipMaxSegmentBytes" type="number" min="1024" max="134217728" label="单分片最大字节数" />
            </div>
            <v-switch v-model="draft.allowPublicBaseUrl" label="允许配置的 Home Assistant 域名或公网地址" color="warning" inset hide-details />
            <v-switch v-model="draft.allowInsecurePrivateHttp" label="允许非回环地址使用 HTTP（关闭则要求 HTTPS）" color="error" inset hide-details />
          </v-expansion-panel-text>
        </v-expansion-panel>
      </v-expansion-panels>
      <div class="section-note mt-3">修改由页面顶部“保存”统一提交；保存成功后 Manager 热加载，无需重启正式 Host。</div>
    </template>
  </v-card>
  <v-dialog :model-value="recordingDialog" max-width="960" @update:model-value="value => { if (!value) closeRecording(); }">
    <v-card>
      <v-card-title class="d-flex align-center justify-space-between">
        最新录像
        <v-btn variant="text" @click="closeRecording">关闭录像</v-btn>
      </v-card-title>
      <v-card-text>
        <video v-if="recordingUrl" ref="recordingVideo" :src="recordingUrl" class="recording-video" controls preload="none" playsinline @error="playbackFailed" />
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.xiaomi-form-grid,
.xiaomi-switch-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.xiaomi-switch-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.xiaomi-binding-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.media-hosts-card {
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
  background: rgba(var(--v-theme-surface), 0.4);
}
.recording-video { display: block; width: 100%; max-height: 70vh; }
.recording-actions { display: flex; flex-wrap: wrap; gap: 4px; }
@media (max-width: 760px) {
  .xiaomi-form-grid,
  .xiaomi-switch-grid { grid-template-columns: 1fr; }
}
</style>
