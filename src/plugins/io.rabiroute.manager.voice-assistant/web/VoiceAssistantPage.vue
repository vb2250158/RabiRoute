<script setup lang="ts">
import {computed,defineAsyncComponent,onBeforeUnmount,onMounted,ref,shallowRef,watch} from 'vue';
import {mountAssistantPanel,type VoiceLobbySummary} from './assistant-app';
import {managerResourceUrl} from '../../../../ribiwebgui/src/managerApi';
import {translateText as t} from '../../../../ribiwebgui/src/i18n/index';
import {pluginCatalogStore} from '../../../../ribiwebgui/src/pluginCatalogStore';
import {isWebPageRouteActive} from '../../../../ribiwebgui/src/pluginPages';
import {roleServicesChatPath} from '../../../../ribiwebgui/src/roleServicesNavigation';
import {managerAvatarUrl} from './avatar-resource-url.mjs';
import ComputerModelPicker from '../../../../ribiwebgui/src/components/ComputerModelPicker.vue';
import AssistantModelPicker from './AssistantModelPicker.vue';
import PeerServerSelect from '../../../../ribiwebgui/src/components/PeerServerSelect.vue';
import {userFacingError} from '../../../../ribiwebgui/src/userFacingError';
import type {SpeechTranscriptionResult} from '@shared/speechControlContract';
import SpeechRecognitionDetails from '../../io.rabiroute.manager.speech/web/components/SpeechRecognitionDetails.vue';
import {createSpeechControlClient,speechControlClient} from '../../io.rabiroute.manager.speech/web/speech/speechControlClient';

const container=ref<HTMLElement>();let dispose:(()=>void)|undefined;
const lobby=shallowRef<VoiceLobbySummary>();
const setLobby=(value?: VoiceLobbySummary)=>{lobby.value=value;};
const avatarFailed=ref("");
const recordsOpen=ref(false);
const SpeechRecordsAndSpeakers=defineAsyncComponent(()=>import('../../io.rabiroute.manager.speech/web/components/SpeechRecordsAndSpeakers.vue'));
const modelPage=computed(()=>isWebPageRouteActive(pluginCatalogStore.pages.value,"global.model-services"));
const chatPage=computed(()=>lobby.value?.personaId && isWebPageRouteActive(pluginCatalogStore.pages.value,"route.overview")
  ? {path:roleServicesChatPath("/overview"),query:{role:lobby.value.personaId}} : undefined);
const lobbyRows=computed(()=>[
  {label:"对话模型",value:lobby.value?.model},
  {label:"语音识别",value:lobby.value?.recognition},
  {label:"语音播报",value:lobby.value?.playback}
]);
type PickerProps = InstanceType<typeof AssistantModelPicker>['$props'];
const pickers=shallowRef<Record<string,{target:HTMLElement;props:PickerProps}>>({});
function setModelPicker(id:string,target:HTMLElement|null,props?:PickerProps) {
  const next={...pickers.value};
  if(target&&props)next[id]={target,props};
  else delete next[id];
  pickers.value=next;
}
const uploadOpen = ref(false);
const uploadFile = ref<File>();
const computeDeviceId = ref("");
const model = ref("");
const modelLabels = new Map<string, Map<string, string>>();
const modelLabel = computed(() => modelLabels.get(computeDeviceId.value)?.get(model.value) || model.value);
const result = ref<SpeechTranscriptionResult>();
const uploadError = ref("");
const transcribing = ref(false);
let activeUpload: AbortController | undefined;

async function loadRecognitionModels(device: string, signal: AbortSignal) {
  const { models } = await speechControlClient.models({ computeDeviceId: device, signal });
  const options = models.filter(item => item.capability === "asr" && item.enabled).map(item => ({
    title: item.name, value: item.id, disabled: !item.available,
    subtitle: item.available ? item.id : `${item.id} · 未就绪`
  }));
  if (!signal.aborted) modelLabels.set(device, new Map(options.map(item => [item.value, item.title])));
  return options;
}

function selectRecognitionModel(device: string, id: string) {
  computeDeviceId.value = device;
  model.value = id;
}

function selectAudioFile(event: Event) {
  uploadFile.value = (event.target as HTMLInputElement).files?.[0];
  uploadError.value = "";
  result.value = undefined;
}

async function transcribeAudio() {
  if (transcribing.value || !uploadFile.value || !model.value) return;
  const controller = new AbortController();
  activeUpload = controller;
  const target = new URLSearchParams({ computeDeviceId: computeDeviceId.value });
  const client = createSpeechControlClient((path, init) => fetch(`${path}?${target}`, init));
  uploadError.value = "";
  result.value = undefined;
  transcribing.value = true;
  try {
    const file = uploadFile.value;
    const transcript = await client.transcribe(file, file.name, model.value, undefined, undefined, undefined, controller.signal);
    if (!controller.signal.aborted) result.value = transcript;
  } catch (error) {
    if (!controller.signal.aborted) uploadError.value = userFacingError(error);
  } finally {
    if (activeUpload === controller) {
      activeUpload = undefined;
      transcribing.value = false;
    }
  }
}

watch(uploadOpen, open => {
  if (open) return;
  activeUpload?.abort();
  uploadFile.value = undefined;
  result.value = undefined;
  uploadError.value = "";
});
onMounted(()=>{if(container.value)dispose=mountAssistantPanel(container.value,{setModelPicker,setLobby,scope:()=>managerResourceUrl('/api/voice-assistant/state'),resolveAvatarUrl:url=>managerAvatarUrl(url,managerResourceUrl,window.location.href)})});
onBeforeUnmount(()=>{activeUpload?.abort();dispose?.()});
</script>
<template>
  <section class="rabi-voice-assistant" :class="{ 'in-lobby': lobby }">
    <div class="assistant-page-heading">
      <h1>语音助手</h1>
      <div class="assistant-page-actions">
        <v-btn variant="outlined" prepend-icon="mdi-history" :aria-label="t('转写记录')" @click="recordsOpen = true">{{ t('转写记录') }}</v-btn>
        <v-btn variant="text" prepend-icon="mdi-file-music-outline" :aria-label="t('上传音频转写')" @click="uploadOpen = true">{{ t('上传音频转写') }}</v-btn>
      </div>
    </div>
    <div class="assistant-workspace">
      <div ref="container" class="rabi-voice-assistant-body" />
      <aside v-if="lobby" class="assistant-context">
        <section>
          <h2>{{ t('当前对话') }}</h2>
          <dl>
            <div v-for="item in lobbyRows" :key="item.label">
              <dt>{{ t(item.label) }}</dt>
              <dd v-if="item.value" data-no-i18n>{{ item.value }}</dd>
              <dd v-else>{{ t('未选择') }}</dd>
            </div>
          </dl>
        </section>
        <section v-if="modelPage || chatPage">
          <h2>{{ t('相关服务') }}</h2>
          <router-link v-if="modelPage" to="/model-services">
            <v-icon icon="mdi-cube-outline" /> {{ t('模型服务') }} <v-icon icon="mdi-chevron-right" />
          </router-link>
          <router-link v-if="modelPage" :to="{path:'/model-services',query:{settings:'1',section:'speech-diagnostics'}}">
            <v-icon icon="mdi-pulse" /> {{ t('语音服务诊断') }} <v-icon icon="mdi-chevron-right" />
          </router-link>
          <router-link v-if="chatPage" :to="chatPage">
            <v-icon icon="mdi-chat-outline" /> {{ t('返回角色聊天') }} <v-icon icon="mdi-chevron-right" />
          </router-link>
        </section>
      </aside>
    </div>
    <Teleport v-if="lobby" :to="lobby.portrait">
      <div class="assistant-orbit">
        <div class="assistant-avatar">
          <img v-if="lobby.personaId && avatarFailed !== lobby.personaId" :key="lobby.personaId"
            :src="managerResourceUrl('/api/roles/'+encodeURIComponent(lobby.personaId)+'/avatar')" alt=""
            @error="avatarFailed = lobby.personaId" />
          <span v-else-if="lobby.name" data-no-i18n>{{ Array.from(lobby.name)[0] }}</span>
          <v-icon v-else icon="mdi-microphone-outline" />
        </div>
      </div>
      <span v-if="lobby.enabled">{{ t('实时语音') }}</span>
    </Teleport>
    <Teleport v-for="(picker,id) in pickers" :key="id" :to="picker.target">
      <AssistantModelPicker v-bind="picker.props" />
    </Teleport>
    <v-dialog v-model="recordsOpen" max-width="1024" scrollable :aria-label="t('转写记录')">
      <v-card v-if="recordsOpen" :title="t('转写记录')">
        <template #append><v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="recordsOpen = false" /></template>
        <v-card-text><SpeechRecordsAndSpeakers /></v-card-text>
      </v-card>
    </v-dialog>
    <v-dialog v-model="uploadOpen" max-width="720">
      <v-card title="上传音频转写" class="app-card">
        <v-card-text class="assistant-upload-form">
          <label>
            <span class="d-block mb-2">音频文件</span>
            <input type="file" accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg,.opus,.webm" :disabled="transcribing" @change="selectAudioFile" />
          </label>
          <PeerServerSelect v-if="uploadOpen" :model-value="computeDeviceId" v-slot="computers">
            <ComputerModelPicker label="转写模型" :model-id="model" :model-label="modelLabel" :device-id="computeDeviceId"
              :computers="computers" :load-models="loadRecognitionModels" :choose="selectRecognitionModel" :disabled="transcribing" />
          </PeerServerSelect>
          <v-alert v-if="uploadError" type="error" variant="tonal">{{ uploadError }}</v-alert>
          <template v-if="result">
            <v-textarea v-if="result.text" label="转写文本" :model-value="result.text" readonly />
            <v-alert v-else type="info" variant="tonal">这段音频没有识别出文字。</v-alert>
            <SpeechRecognitionDetails :result="result" />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn @click="uploadOpen = false">关闭</v-btn>
          <v-btn color="primary" :loading="transcribing" :disabled="transcribing || !uploadFile || !model" @click="transcribeAudio">开始转写</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </section>
</template>
<style scoped>
.rabi-voice-assistant {
  box-sizing: border-box;
  height: var(--rr-content-height, calc(100dvh - var(--v-layout-top, 64px) - var(--v-layout-bottom, 0px)));
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
.assistant-page-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  width: 100%;
  margin: 0 auto 12px;
  box-sizing: border-box;
}
.assistant-page-actions { display:flex; flex-wrap:wrap; gap:6px; margin-inline-start:auto; }
.assistant-workspace { display:grid; grid-template-columns:minmax(0,1fr); min-height:0; flex:1; gap:20px; }
.in-lobby { height:auto; }
.in-lobby .assistant-workspace { grid-template-columns:minmax(0,1fr) minmax(280px,35%); align-items:start; }
.assistant-context { display:grid; gap:20px; min-width:0; }
.assistant-context section, .in-lobby .rabi-voice-assistant-body {
  padding:20px;
  color:var(--rr-text);
  background:var(--rr-surface);
  border:1px solid var(--rr-border);
  border-radius:var(--rr-radius-l);
}
.assistant-context h2 { margin-bottom:12px; font-size:var(--rr-text-lg); font-weight:var(--rr-weight-strong); color:var(--rr-heading); }
.assistant-context dl { margin:0; }
.assistant-context dl div, .assistant-context a {
  display:flex;
  gap:12px;
  align-items:center;
  min-height:52px;
  padding-block:8px;
  font-size:var(--rr-text-sm);
}
.assistant-context dl div + div, .assistant-context a + a { border-top:1px solid var(--rr-border-faint); }
.assistant-context dt { flex:0 0 35%; color:var(--rr-muted); overflow-wrap:anywhere; }
.assistant-context dd { margin-inline-start:auto; text-align:end; font-weight:var(--rr-weight-medium); overflow-wrap:anywhere; }
.assistant-context a { color:var(--rr-text); text-decoration:none; font-weight:var(--rr-weight-medium); }
.assistant-context a:hover,.assistant-context a:focus-visible { color:var(--rr-accent-text); background:var(--rr-subtle); }
.assistant-context a:focus-visible { outline:2px solid var(--rr-accent-text); outline-offset:2px; }
.assistant-context a .v-icon:first-child { color:var(--rr-accent-text); }
.assistant-context a .v-icon:last-child { margin-inline-start:auto; color:var(--rr-muted); }
.assistant-orbit {
  display:grid;
  place-items:center;
  position:relative;
  width:158px;
  aspect-ratio:1;
  border:1px solid var(--rr-accent-border);
  border-radius:50%;
  background:var(--rr-surface);
}
.assistant-orbit::before, .assistant-orbit::after { content:""; position:absolute; border-radius:50%; }
.assistant-orbit::before { inset:11px; background:var(--rr-accent-surface); border:1px solid var(--rr-accent-border); }
.assistant-orbit::after { width:9px; height:9px; top:14%; right:10%; background:var(--rr-accent); box-shadow:0 0 0 4px var(--rr-subtle); }
.assistant-avatar {
  position:relative;
  width:69%;
  aspect-ratio:1;
  display:grid;
  place-items:center;
  overflow:hidden;
  border-radius:50%;
  font-size:32px;
  font-weight:var(--rr-weight-strong);
  color:var(--rr-accent-text);
  background:var(--rr-accent-surface);
  border:1px solid var(--rr-surface);
}
.assistant-avatar img { width:100%; height:100%; object-fit:cover; }
.in-lobby .rabi-voice-assistant-body :deep(.va-panel) { height:auto; max-width:none; padding:0; }
.in-lobby .rabi-voice-assistant-body :deep(.va-voice-state[data-state="idle"]) { display:none; }
.in-lobby .rabi-voice-assistant-body :deep(.va-live-header) { flex-wrap:wrap; }
.in-lobby .rabi-voice-assistant-body :deep(.va-live-header>div:last-child) { flex-direction:row; margin-inline-start:auto; align-items:center; }
.in-lobby .rabi-voice-assistant-body :deep(.va-voice-lobby) {
  width:100%;
  flex-direction:column;
  justify-content:center;
  min-height:340px;
  padding:28px 18px;
  gap:14px;
  border-radius:var(--rr-radius-m);
  background:var(--rr-subtle);
}
.in-lobby .rabi-voice-assistant-body :deep(.va-lobby-portrait) {
  display:grid;
  justify-items:center;
  gap:12px;
  color:var(--rr-muted);
  font-size:var(--rr-text-sm);
}
.in-lobby .rabi-voice-assistant-body :deep(.va-persona-picker) { flex:none; width:min(280px,100%); }
.in-lobby .rabi-voice-assistant-body :deep(.va-persona-picker summary) {
  text-align:center;
  font-size:var(--rr-text-lg);
  font-weight:var(--rr-weight-strong);
  color:var(--rr-heading);
  overflow-wrap:anywhere;
}
.in-lobby .rabi-voice-assistant-body :deep(.va-persona-options) { max-height:184px; }
.in-lobby .rabi-voice-assistant-body :deep(.va-voice-lobby .va-primary) { width:min(280px,100%); box-shadow:none; }
.in-lobby .rabi-voice-assistant-body :deep(.va-lobby-hint) {
  text-align:center;
  color:var(--rr-warning-text);
  overflow-wrap:anywhere;
  margin:0;
  font-size:var(--rr-text-sm);
}
.in-lobby .rabi-voice-assistant-body :deep(.va-background-transcript) { order:1; width:100%; margin-top:10px; }
.in-lobby .rabi-voice-assistant-body :deep(.va-background-transcript summary) { width:fit-content; margin-inline:auto; }
.in-lobby .rabi-voice-assistant-body :deep(.va-transcript-sheet) {
  position:static;
  transform:none;
  width:100%;
  margin-top:12px;
  box-shadow:none;
}
@container (max-width: 810px) {
  .in-lobby .assistant-workspace { grid-template-columns:minmax(0,1fr); gap:12px; }
  .assistant-context { gap:12px; }
  .assistant-orbit { width:126px; }
  .assistant-context section, .in-lobby .rabi-voice-assistant-body { padding:14px; }
  .in-lobby .rabi-voice-assistant-body :deep(.va-voice-lobby) { min-height:300px; padding:24px 12px; }
  .assistant-page-actions { margin-inline-start:0; }
}
.assistant-page-heading h1 {
  font-size: 22px;
  margin: 0;
}
.assistant-upload-form { display: grid; gap: 16px; }
.rabi-voice-assistant-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.rabi-voice-assistant-body :deep(.va-panel) { width: 100%; }
.rabi-voice-assistant-body :deep(.va-full-page) { overflow: auto; }
.rabi-voice-assistant-body :deep(.rabi-assistant-settings) {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.rabi-voice-assistant-body :deep(.rabi-settings-heading) { flex-shrink: 0; }
.rabi-voice-assistant-body :deep(.va-settings) {
  flex: 1;
  width: 100%;
  height: auto;
  min-height: 0;
}
/* Supply the native controls that the standalone page normally styles. */
:where(.rabi-voice-assistant-body) :deep(button) {
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-m);
  padding: 8px 12px;
  background: var(--rr-surface-glass);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
:where(.rabi-voice-assistant-body) :deep(button:disabled) {
  color: var(--rr-muted);
  cursor: not-allowed;
}
:where(.rabi-voice-assistant-body) :deep(button:focus-visible),
.rabi-voice-assistant-body :deep(.va-compose input:focus-visible) {
  outline: 2px solid var(--rr-accent-text);
  outline-offset: 2px;
}
.rabi-voice-assistant-body :deep(.va-compose input) {
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-m);
  padding: 10px 12px;
  background: var(--rr-surface-glass);
  color: inherit;
  font: inherit;
}
@media (max-width: 600px) {
  .rabi-voice-assistant { padding: 12px; }
  .assistant-page-heading { padding-inline: 10px; }
}
</style>
