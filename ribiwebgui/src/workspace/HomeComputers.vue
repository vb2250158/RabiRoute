<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef } from "vue";
import { COMPUTER_ACTIONS } from "@shared/agentInteractiveProtocol";
import { useI18n } from "../i18n";
import { managerAccessToken, managerEventSource } from "../managerApi";
import { userFacingError } from "../userFacingError";
import { createComputerControlEvents } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlEvents";
import { ComputerControlClient } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlClient";
import { computerRecordingQuality, type ComputerTarget } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";
import { launchRemote, readRemoteSettings } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/remoteDesktopSettings";
import { useWorkspace } from "./directory";

const ComputerRemoteDesktop = defineAsyncComponent(() =>
  import("../../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerRemoteDesktop.vue"));
const props = defineProps<{ devices: ComputerTarget[]; deviceRevision: number }>();
const { t } = useI18n();
const { deviceLink } = useWorkspace();
const client = new ComputerControlClient(undefined, managerAccessToken());
const events = createComputerControlEvents(managerEventSource);
const remote = shallowRef<ComputerTarget>();
const active = ref("");
const error = ref("");
const revision = ref(0);
const expanded = ref(false);
let disposed = false;
const sorted = computed(() => [...props.devices].sort((a,b) => Number(b.kind === "host") - Number(a.kind === "host")
  || Number(b.status === "online") - Number(a.status === "online") || Number(b.local) - Number(a.local)));
function accessible(pc: ComputerTarget) {
  const saved = pc.computerSettings;
  const features = saved?.features as Record<string, unknown> | undefined;
  return pc.status === "online" && !!pc.instanceId && (saved?.enabled ?? pc.enabled) !== false
    && ["input", "observation"].every(feature => features?.[feature] !== false && Object.values(COMPUTER_ACTIONS)
      .some(action => action.feature === feature && pc.capabilities?.includes(action.capability)));
}
const quality = (target: ComputerTarget) => computerRecordingQuality(target.computerSettings?.recording);
async function open(pc: ComputerTarget) {
  if (active.value || remote.value || !accessible(pc)) return;
  active.value = pc.id;
  error.value = "";
  const scope = props.deviceRevision, token = managerAccessToken() ?? "";
  const current = () => !disposed && scope === props.deviceRevision && token === (managerAccessToken() ?? "")
    && props.devices.some(row => row.id === pc.id && row.instanceId === pc.instanceId
      && row.ownerDeviceId === pc.ownerDeviceId && accessible(row));
  try {
    const result = await launchRemote(pc, readRemoteSettings(), quality(pc).maxWidth, token, current);
    if (!current()) return;
    if (result === "browser") remote.value = pc;
    if (result === "uncertain") error.value = t("请检查桌面窗口，尚未确认远控是否打开。");
    if (result === "unavailable") error.value = t("未检测到桌面渲染模块。请先安装，或选择自动或浏览器渲染。");
  } catch (e) { if (current()) error.value = userFacingError(e); }
  finally { active.value = ""; }
}
async function close(result: Promise<boolean>) {
  remote.value = undefined;
  active.value = "closing";
  try { if (!await result) error.value = t("远端退出状态待确认"); }
  catch (e) { error.value = userFacingError(e); }
  finally { active.value = ""; }
}
onBeforeUnmount(() => { disposed = true; events.dispose(); });
</script>

<template>
  <div class="home-computers">
    <div class="home-pc" v-for="pc in sorted.slice(0, expanded ? sorted.length : 5)" :key="pc.id">
      <router-link :to="deviceLink(pc)" :title="pc.name">
        <v-icon :icon="pc.kind === 'node' ? 'mdi-desktop-tower' : 'mdi-monitor'" />
        <span data-no-i18n>{{ pc.name }}</span>
        <small v-if="pc.local && pc.kind === 'host'">{{ t("本机") }}</small>
      </router-link>
      <span class="home-status" :class="pc.status">{{ t(pc.status === "online" ? "在线" : pc.status === "offline" ? "离线" : "未知") }}</span>
      <button v-if="accessible(pc)" type="button" :aria-label="t('远程控制') + ' ' + pc.name" v-rr-tip="t('远程控制')"
        :disabled="!!active || !!remote" @click="open(pc)">
        <v-progress-circular v-if="active === pc.id" width="2" size="16" indeterminate />
        <v-icon v-else icon="mdi-remote-desktop" />
      </button>
      <router-link v-else class="pc-manage" :to="deviceLink(pc)" :aria-label="t('查看设备') + ' ' + pc.name" v-rr-tip="t('查看设备')">
        <v-icon icon="mdi-chevron-right" />
      </router-link>
    </div>
    <button type="button" class="home-link" v-if="sorted.length > 5" @click="expanded = !expanded">
      {{ t(expanded ? "收起" : "全部设备") }} · {{ sorted.length }}<v-icon :icon="expanded ? 'mdi-chevron-up' : 'mdi-chevron-down'" />
    </button>
    <p v-if="error" role="alert" class="home-warning">{{ error }}</p>
    <ComputerRemoteDesktop v-if="remote" :key="revision" :target="remote" :events="events" :client="client"
      :quality="quality(remote)" @close="close" @reconnect="revision++" />
  </div>
</template>
