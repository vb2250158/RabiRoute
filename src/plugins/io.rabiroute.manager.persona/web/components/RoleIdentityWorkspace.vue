<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useSpeechStore } from "../../../../../ribiwebgui/src/stores/speechStore";
import { readRequiredPair, readWithinDeadline } from "../../../../../ribiwebgui/src/readWithinDeadline";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";
import PersonaIdentityRelationsCard from "./PersonaIdentityRelationsCard.vue";
import { providePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import type { IdentityEndpointAccount, IdentityParticipant } from "../persona/personaIdentityRelationClient";
import {
  createPersonaVoiceIdentityClient,
  type PersonaVoiceIdentity,
  type PersonaVoiceIdentityPatch,
  type PersonaVoiceTranscriptSummary
} from "../persona/personaVoiceIdentityClient";
import {
  beginPersonaVoiceConfirmation,
  idlePersonaVoiceConfirmation,
  isPersonaVoiceConfirmationCandidate,
  observePersonaVoiceConfirmation,
  orderPersonaVoiceConfirmationCandidates,
  personaVoiceprintEvidenceKey
} from "../persona/personaVoiceConfirmation";

const props = defineProps<{ roleId: string; sourceDeviceId: string }>();
const personaService = providePersonaService(props.sourceDeviceId);
const personaVoiceIdentityClient = createPersonaVoiceIdentityClient(personaService.fetch);
const speech = useSpeechStore();
let disposed = false;
let releaseSpeech: (() => void) | undefined;
let events: EventSource | undefined;
let eventsReady = false;
const voiceIdentityLoading = ref(false);
const voiceIdentityLoaded = ref(false);
const voiceReadFailed = ref(false);
const voiceReadScope = new AbortController();
const voiceIdentityError = ref("");
const voiceIdentityNotice = ref("");
const voiceIdentitySummary = ref<PersonaVoiceTranscriptSummary | null>(null);
const voiceIdentities = ref<PersonaVoiceIdentity[]>([]);
const voiceIdentityBusyKey = ref("");
const voiceParticipantSelections = ref<Record<string, string>>({});
const voiceConfirmation = ref(idlePersonaVoiceConfirmation());
const identityRelationsVersion = ref(0);
const identityParticipants = ref<IdentityParticipant[]>([]);
const identityEndpointAccounts = ref<IdentityEndpointAccount[]>([]);
const voiceToolsDialog = ref(false);
let voiceIdentityRefreshRunning = false;
let voiceIdentityRefreshQueued = false;
let voiceIdentityRefreshObserveQueued = false;

const authoritativeIdentityParticipantIds = computed(() => new Set(identityParticipants.value
  .filter(item => !item.conflicted && (item.status === "confirmed" || item.status === "corrected"))
  .map(item => item.id)));
const genericVoiceAccountKeys = computed(() => new Set(identityEndpointAccounts.value
  .filter(account => !account.conflicted && ["voice", "speech", "voiceprint"].includes(account.platform.trim().toLocaleLowerCase()))
  .map(account => `${account.endpointIdentityNamespace}|${account.senderStableId}`)));
function hasGenericVoiceAccount(sourceHostId: string | undefined, voiceprintId: string): boolean {
  return Boolean(sourceHostId && genericVoiceAccountKeys.value.has(`host:${sourceHostId}|${voiceprintId}`));
}
const assignedVoiceIdentityKeys = computed(() => new Set(
  voiceIdentities.value
    .filter(identity => !identity.conflicted && identity.participantId && authoritativeIdentityParticipantIds.value.has(identity.participantId))
    .map(identity => voiceIdentityKey(identity.sourceHostId, identity.voiceprintId))
));
const unresolvedVoiceprints = computed(() => (voiceIdentitySummary.value?.unresolvedVoiceprints || []).filter(item =>
  !assignedVoiceIdentityKeys.value.has(voiceIdentityKey(item.sourceHostId, item.voiceprintId))
  && !hasGenericVoiceAccount(item.sourceHostId, item.voiceprintId)
));
const orderedUnresolvedVoiceprints = computed(() => orderPersonaVoiceConfirmationCandidates(
  voiceConfirmation.value,
  unresolvedVoiceprints.value
));
const voiceConfirmationCandidateCount = computed(() => voiceConfirmation.value.candidateKeys.length);
const sortedVoiceIdentities = computed(() => [...voiceIdentities.value].sort((left, right) => {
  if (Boolean(left.conflicted) !== Boolean(right.conflicted)) return left.conflicted ? -1 : 1;
  return right.updatedAt.localeCompare(left.updatedAt);
}));
const unassignedVoiceIdentities = computed(() => sortedVoiceIdentities.value.filter(identity =>
  !identity.participantId || !authoritativeIdentityParticipantIds.value.has(identity.participantId)
));
const unresolvedVoiceIdentityKeys = computed(() => new Set(unresolvedVoiceprints.value.map(item =>
  voiceIdentityKey(item.sourceHostId, item.voiceprintId)
)));
const storedUnassignedVoiceIdentities = computed(() => unassignedVoiceIdentities.value.filter(identity =>
  !unresolvedVoiceIdentityKeys.value.has(voiceIdentityKey(identity.sourceHostId, identity.voiceprintId))
  && !hasGenericVoiceAccount(identity.sourceHostId, identity.voiceprintId)
));
const unidentifiedVoiceCount = computed(() => unresolvedVoiceprints.value.length + storedUnassignedVoiceIdentities.value.length);

const canUpdateVoice = computed(() => Boolean(voiceIdentitySummary.value)
  && !voiceReadFailed.value && !voiceIdentityLoading.value && !voiceIdentityBusyKey.value);

async function refreshVoiceIdentityReview(observeConfirmation = false): Promise<void> {
  if (disposed) return;
  if (!voiceIdentityLoaded.value) {
    voiceIdentityLoaded.value = true;
    if (!personaService.deviceId) {
      if (typeof speech.acquireStatus === "function") releaseSpeech = speech.acquireStatus("records");
      else void speech.acquire(release => { releaseSpeech = release; });
    }
  }
  if (observeConfirmation) voiceIdentityRefreshObserveQueued = true;
  if (voiceIdentityRefreshRunning) {
    voiceIdentityRefreshQueued = true;
    return;
  }
  voiceIdentityRefreshRunning = true;
  voiceIdentityLoading.value = true;
  voiceIdentityError.value = "";
  try {
    do {
      voiceIdentityRefreshQueued = false;
      const shouldObserveConfirmation = voiceIdentityRefreshObserveQueued;
      voiceIdentityRefreshObserveQueued = false;
      const roleId = props.roleId;
      const now = Date.now();
      const from = new Date(now - 24 * 60 * 60 * 1_000).toISOString();
      const to = new Date(now).toISOString();
      const [summary, identities] = await readWithinDeadline(
        voiceReadScope.signal, getTimeoutMs("webgui.plugins.read", 15000), signal => readRequiredPair(signal,
          request => personaVoiceIdentityClient.summary(roleId, from, to, request),
          request => personaVoiceIdentityClient.identities(roleId, request),
          cause => previewAccessDenied((cause as { status?: number } | null)?.status)
        )
      );
      if (disposed || roleId !== props.roleId) return;
      voiceReadFailed.value = false;
      voiceIdentitySummary.value = summary.summary;
      voiceIdentities.value = identities.identities;
      if (shouldObserveConfirmation) {
        voiceConfirmation.value = observePersonaVoiceConfirmation(
          voiceConfirmation.value,
          summary.summary.unresolvedVoiceprints
        );
      }
    } while (voiceIdentityRefreshQueued);
  } catch (error) {
    if (disposed) return;
    voiceReadFailed.value = true;
    if (previewAccessDenied((error as { status?: number } | null)?.status)) {
      voiceIdentitySummary.value = null;
      voiceIdentities.value = [];
      voiceParticipantSelections.value = {};
      cancelVoiceConfirmation();
    }
    voiceIdentityError.value = userFacingError(error);
  } finally {
    voiceIdentityLoading.value = false;
    voiceIdentityRefreshRunning = false;
  }
}

function voiceIdentityKey(sourceHostId: string | undefined, voiceprintId: string): string {
  return personaVoiceprintEvidenceKey(sourceHostId, voiceprintId);
}

async function startVoiceConfirmation(): Promise<void> {
  if (!voiceIdentityLoaded.value || voiceReadFailed.value) await refreshVoiceIdentityReview();
  if (!canUpdateVoice.value || disposed) return;
  voiceIdentityNotice.value = "";
  voiceIdentityError.value = "";
  voiceConfirmation.value = beginPersonaVoiceConfirmation(unresolvedVoiceprints.value);
}

function cancelVoiceConfirmation(): void {
  voiceConfirmation.value = idlePersonaVoiceConfirmation();
}

function shortVoiceprint(value: string): string {
  if (value.length <= 14) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function shortHost(value: string | undefined): string {
  if (!value) return "缺少主机标识";
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function compactDuration(value: number): string {
  const seconds = Math.max(0, Number(value) || 0);
  return `${seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 10) / 10} s`;
}

function voiceIdentityLabel(identity: PersonaVoiceIdentity): string {
  if (identity.conflicted) return "有冲突";
  if (identity.isUser === true) return "这是我";
  if (identity.isUser === false) return "其他人";
  return "未判断";
}

function voiceIdentityColor(identity: PersonaVoiceIdentity): string | undefined {
  if (identity.conflicted) return "warning";
  if (identity.isUser === true) return "success";
  if (identity.isUser === false) return "secondary";
  return undefined;
}

function voiceParticipantOptions(items: IdentityParticipant[]): Array<{ title: string; value: string }> {
  return items
    .filter(item => !item.conflicted && (item.status === "confirmed" || item.status === "corrected"))
    .map(item => ({ title: item.displayName || item.id, value: item.id }));
}

function updateIdentityParticipants(items: IdentityParticipant[]): void {
  identityParticipants.value = items;
}

function updateIdentityEndpointAccounts(items: IdentityEndpointAccount[]): void {
  identityEndpointAccounts.value = items;
}

function voiceIdentityAssignmentIssue(items: IdentityParticipant[], identity: PersonaVoiceIdentity): string {
  if (!identity.participantId) return "";
  const participant = items.find(item => item.id === identity.participantId);
  if (!participant) return "原来关联的身份已不存在，需要重新确认。";
  if (participant.conflicted) return "原来关联的身份存在冲突，需要重新确认。";
  if (participant.status === "retired") return "原来关联的身份已停用，需要重新确认。";
  if (participant.status === "candidate") return "原来关联的身份仍是候选，不能作为已识别身份。";
  return "";
}

async function openVoiceTools(): Promise<void> {
  voiceToolsDialog.value = true;
  if (!voiceIdentityLoaded.value || voiceReadFailed.value) await refreshVoiceIdentityReview();
}

async function setVoiceIdentity(
  sourceHostId: string | undefined,
  sourceHostName: string | undefined,
  voiceprintId: string,
  isUser?: boolean | null,
  participantId?: string | null
): Promise<void> {
  const roleId = props.roleId;
  if (!roleId || !sourceHostId || !canUpdateVoice.value || disposed) return;
  const key = voiceIdentityKey(sourceHostId, voiceprintId);
  voiceIdentityBusyKey.value = key;
  voiceIdentityError.value = "";
  voiceIdentityNotice.value = "";
  try {
    const patch: PersonaVoiceIdentityPatch = {
      sourceHostId,
      sourceHostName,
      voiceprintId
    };
    if (isUser !== undefined) patch.isUser = isUser;
    if (participantId !== undefined) patch.participantId = participantId;
    const result = await personaVoiceIdentityClient.update(roleId, patch);
    if (disposed) return;
    voiceIdentityNotice.value = result.appended ? "语音消息端账号归类已更新。" : "当前角色已经是这个判断。";
    if (participantId) delete voiceParticipantSelections.value[key];
    if (voiceConfirmation.value.candidateKeys.includes(key)) cancelVoiceConfirmation();
    await refreshVoiceIdentityReview();
  } catch (error) {
    voiceIdentityError.value = userFacingError(error);
  } finally {
    voiceIdentityBusyKey.value = "";
  }
}


async function linkVoiceIdentity(
  sourceHostId: string | undefined,
  sourceHostName: string | undefined,
  voiceprintId: string
): Promise<void> {
  const key = voiceIdentityKey(sourceHostId, voiceprintId);
  const participantId = voiceParticipantSelections.value[key];
  if (!participantId) {
    voiceIdentityError.value = "请先选择要关联的身份。";
    return;
  }
  await setVoiceIdentity(sourceHostId, sourceHostName, voiceprintId, undefined, participantId);
}

async function unlinkVoiceIdentity(identity: PersonaVoiceIdentity): Promise<void> {
  await setVoiceIdentity(identity.sourceHostId, identity.sourceHostName, identity.voiceprintId, undefined, null);
}

function personaEventData(raw: Event): { roleId?: string; path?: string } | null {
  try {
    return JSON.parse((raw as MessageEvent).data || "{}") as { roleId?: string; path?: string };
  } catch {
    return null;
  }
}

function relevantPersonaEvent(raw: Event): boolean {
  const data = personaEventData(raw);
  if (!data) return false;
  try {
    const roleId = props.roleId;
    if (!roleId || data.roleId !== roleId) return false;
    const relativePath = String(data.path || "").replace(/\\/g, "/");
    return !relativePath
      || relativePath === "voice/voice-identities.jsonl"
      || relativePath === "voice-transcripts.jsonl"
      || relativePath.startsWith("conversation/");
  } catch {
    return false;
  }
}


watch(() => speech.recordsVersion, () => {
  if (voiceIdentityLoaded.value) void refreshVoiceIdentityReview(true);
});

onMounted(() => {
  events = personaService.events("/api/events");
  events.addEventListener("ready", () => {
    if (eventsReady) {
      identityRelationsVersion.value += 1;
      if (voiceIdentityLoaded.value) void refreshVoiceIdentityReview();
    }
    eventsReady = true;
  });
  events.addEventListener("identity_relation_changed", raw => {
    if (relevantPersonaEvent(raw)) identityRelationsVersion.value += 1;
  });
  events.addEventListener("persona_voice_identity_changed", raw => {
    if (voiceIdentityLoaded.value && relevantPersonaEvent(raw)) void refreshVoiceIdentityReview();
  });
});

onBeforeUnmount(() => {
  disposed = true;
  voiceReadScope.abort();
  events?.close();
  releaseSpeech?.();
});
</script>

<template>
  <div>
    <PersonaIdentityRelationsCard
      :role-id="roleId"
      :version="identityRelationsVersion"
      :voice-identities="voiceIdentities"
      :unidentified-voice-count="unidentifiedVoiceCount"
      :voice-actions-disabled="!canUpdateVoice"
      @unlink-voice="unlinkVoiceIdentity"
      @participants-change="updateIdentityParticipants"
      @accounts-change="updateIdentityEndpointAccounts"
    >
      <template #unidentified-actions>
        <v-btn size="small" variant="text" prepend-icon="mdi-account-voice" @click="openVoiceTools">声纹工具</v-btn>
      </template>
      <template #voice-endpoint="{ participants }">
        <div class="identity-voice-channel">
          <div class="identity-channel-panel-head">
            <div><strong>待确认声纹</strong><span>声纹只显示缩写、出现情况和处理主机；关联后会进入对应的人物卡。</span></div>
            <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="voiceIdentityLoading" @click="refreshVoiceIdentityReview(true)">刷新声纹</v-btn>
          </div>
          <v-alert v-if="voiceIdentityError" type="error" variant="tonal" density="compact" class="mb-3">{{ voiceIdentityError }}</v-alert>
          <v-alert v-if="voiceIdentityNotice" type="success" variant="tonal" density="compact" class="mb-3">{{ voiceIdentityNotice }}</v-alert>
          <div v-if="voiceIdentityLoading && !voiceIdentitySummary" class="mb-3" role="status" aria-label="正在读取详情…">
            <RrSkeleton variant="cards" :lines="3" />
          </div>

          <TransitionGroup name="rr-list" tag="div" class="identity-unrecognized-grid">
            <article
              v-for="item in orderedUnresolvedVoiceprints"
              :key="voiceIdentityKey(item.sourceHostId, item.voiceprintId)"
              class="identity-endpoint-card identity-voice-card"
            >
              <div class="identity-endpoint-card-main">
                <div class="min-w-0">
                  <div class="d-flex ga-2 align-center flex-wrap">
                    <strong data-no-i18n>{{ shortVoiceprint(item.voiceprintId) }}</strong>
                    <RrStatusBadge size="small" :label="item.classification === 'conflict' ? '有冲突' : '未判断'" :tone="item.classification === 'conflict' ? 'error' : 'neutral'" />
                    <RrStatusBadge v-if="isPersonaVoiceConfirmationCandidate(voiceConfirmation, item)" label="本次出现" tone="success" size="small" />
                  </div>
                  <div class="identity-endpoint-id">{{ item.segments }} 段 · <span data-no-i18n>{{ compactDuration(item.speakerDurationSeconds) }}</span> · <span data-no-i18n>{{ item.sourceHostName || shortHost(item.sourceHostId) }}</span></div>
                  <div v-if="!item.sourceHostId" class="text-warning text-caption mt-1">旧记录缺少处理主机标识，不能建立稳定关联。</div>
                </div>
              </div>
              <div class="identity-voice-actions">
                <v-autocomplete v-model="voiceParticipantSelections[voiceIdentityKey(item.sourceHostId, item.voiceprintId)]" :items="voiceParticipantOptions(participants)" label="关联到身份" density="compact" hide-details :disabled="!item.sourceHostId" />
                <v-btn size="small" color="secondary" variant="tonal" :disabled="!canUpdateVoice || !item.sourceHostId || !voiceParticipantSelections[voiceIdentityKey(item.sourceHostId, item.voiceprintId)]" :loading="voiceIdentityBusyKey === voiceIdentityKey(item.sourceHostId, item.voiceprintId)" @click="linkVoiceIdentity(item.sourceHostId, item.sourceHostName, item.voiceprintId)">关联</v-btn>
                <v-btn size="small" variant="text" :disabled="!canUpdateVoice || !item.sourceHostId" :loading="voiceIdentityBusyKey === voiceIdentityKey(item.sourceHostId, item.voiceprintId)" @click="setVoiceIdentity(item.sourceHostId, item.sourceHostName, item.voiceprintId, true)">这是我</v-btn>
                <v-btn size="small" variant="text" :disabled="!canUpdateVoice || !item.sourceHostId" :loading="voiceIdentityBusyKey === voiceIdentityKey(item.sourceHostId, item.voiceprintId)" @click="setVoiceIdentity(item.sourceHostId, item.sourceHostName, item.voiceprintId, false)">其他人</v-btn>
              </div>
            </article>

            <article v-for="identity in storedUnassignedVoiceIdentities" :key="identity.identityKey" class="identity-endpoint-card identity-voice-card">
              <div class="identity-endpoint-card-main">
                <div class="min-w-0">
                  <div class="d-flex ga-2 align-center flex-wrap">
                    <strong data-no-i18n>{{ shortVoiceprint(identity.voiceprintId) }}</strong>
                    <RrStatusBadge size="small" :label="voiceIdentityLabel(identity)" tone="neutral" />
                  </div>
                  <div class="identity-endpoint-id"><span data-no-i18n>{{ identity.sourceHostName || shortHost(identity.sourceHostId) }}</span><template v-if="identity.displayName"> · <span data-no-i18n>{{ identity.displayName }}</span></template></div>
                  <div v-if="voiceIdentityAssignmentIssue(participants, identity)" class="text-warning text-caption mt-1">{{ voiceIdentityAssignmentIssue(participants, identity) }}</div>
                </div>
              </div>
              <div class="identity-voice-actions">
                <v-autocomplete v-model="voiceParticipantSelections[voiceIdentityKey(identity.sourceHostId, identity.voiceprintId)]" :items="voiceParticipantOptions(participants)" label="关联到身份" density="compact" hide-details />
                <v-btn size="small" color="secondary" variant="tonal" :disabled="!canUpdateVoice || !voiceParticipantSelections[voiceIdentityKey(identity.sourceHostId, identity.voiceprintId)]" :loading="voiceIdentityBusyKey === voiceIdentityKey(identity.sourceHostId, identity.voiceprintId)" @click="linkVoiceIdentity(identity.sourceHostId, identity.sourceHostName, identity.voiceprintId)">关联</v-btn>
                <v-btn size="small" variant="text" :disabled="!canUpdateVoice" :loading="voiceIdentityBusyKey === voiceIdentityKey(identity.sourceHostId, identity.voiceprintId)" @click="setVoiceIdentity(identity.sourceHostId, identity.sourceHostName, identity.voiceprintId, true)">这是我</v-btn>
                <v-btn size="small" variant="text" :disabled="!canUpdateVoice" :loading="voiceIdentityBusyKey === voiceIdentityKey(identity.sourceHostId, identity.voiceprintId)" @click="setVoiceIdentity(identity.sourceHostId, identity.sourceHostName, identity.voiceprintId, false)">其他人</v-btn>
              </div>
            </article>
          </TransitionGroup>
        </div>
      </template>
    </PersonaIdentityRelationsCard>

    <v-dialog v-model="voiceToolsDialog" max-width="780">
      <v-card class="app-card identity-support-dialog">
        <v-card-title class="identity-dialog-title">
          <div><strong>声纹识别工具</strong><span>辅助找到待确认声纹；统计和捕获结果都不会自动判断一个人是谁。</span></div>
          <v-btn icon="mdi-close" variant="text" @click="voiceToolsDialog = false" />
        </v-card-title>
        <v-card-text>
          <div class="d-flex justify-end mb-3"><v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="voiceIdentityLoading" @click="refreshVoiceIdentityReview(true)">刷新最近 24 小时</v-btn></div>
          <v-alert v-if="voiceIdentityError" type="error" variant="tonal" density="compact" class="mb-3">{{ voiceIdentityError }}</v-alert>
          <v-alert v-if="voiceIdentityNotice" type="success" variant="tonal" density="compact" class="mb-3">{{ voiceIdentityNotice }}</v-alert>
          <div v-if="voiceIdentityLoading && !voiceIdentitySummary" class="mb-3" role="status" aria-label="正在读取详情…">
            <RrSkeleton variant="cards" :lines="3" />
          </div>
          <div v-if="voiceIdentitySummary" class="persona-speech-summary">
            <div><span>归类覆盖率</span><b>{{ Math.round((voiceIdentitySummary?.coverageRate || 0) * 100) }}%</b></div>
            <div><span>我的发言</span><b>{{ voiceIdentitySummary?.byClassification.user.segments || 0 }} 个分段</b><small data-no-i18n>{{ compactDuration(voiceIdentitySummary?.byClassification.user.speakerDurationSeconds || 0) }}</small></div>
            <div><span>其他人</span><b>{{ voiceIdentitySummary?.byClassification.other.segments || 0 }} 个分段</b><small data-no-i18n>{{ compactDuration(voiceIdentitySummary?.byClassification.other.speakerDurationSeconds || 0) }}</small></div>
            <div><span>未判断 / 冲突</span><b>{{ (voiceIdentitySummary?.byClassification.unknown.segments || 0) + (voiceIdentitySummary?.byClassification.conflict.segments || 0) }} 个分段</b><small data-no-i18n>{{ compactDuration((voiceIdentitySummary?.byClassification.unknown.speakerDurationSeconds || 0) + (voiceIdentitySummary?.byClassification.conflict.speakerDurationSeconds || 0)) }}</small></div>
          </div>
          <v-alert class="mt-4" :type="voiceConfirmation.status === 'found' ? 'success' : 'info'" variant="tonal" density="compact">
            <div class="d-flex justify-space-between ga-3 align-center flex-wrap">
              <div v-if="voiceConfirmation.status === 'idle'"><strong>不知道哪个声纹是自己？</strong><div>开始后，只让本人连续说一句；下一次录音会把本次新出现的未归类声纹标出来。</div></div>
              <div v-else-if="voiceConfirmation.status === 'waiting'"><strong>正在等待下一段未归类声纹</strong><div>请尽量保持环境安静，只让本人说话。系统只标记候选，不会自动确认身份。</div></div>
              <div v-else><strong>已找到 {{ voiceConfirmationCandidateCount }} 个本次候选</strong><div>返回“未识别身份”的声纹分类，只确认你能确定的项。</div></div>
              <div class="d-flex ga-2 flex-wrap">
                <v-btn v-if="voiceConfirmation.status !== 'waiting'" size="small" color="secondary" variant="tonal" prepend-icon="mdi-account-voice" :disabled="!canUpdateVoice" @click="startVoiceConfirmation">{{ voiceConfirmation.status === "found" ? "重新捕获" : "标记下一段" }}</v-btn>
                <v-btn v-if="voiceConfirmation.status !== 'idle'" size="small" variant="text" @click="cancelVoiceConfirmation">取消</v-btn>
              </div>
            </div>
          </v-alert>
          <div class="section-note mt-3">页面只读取统计、声纹缩写和角色关系，不读取或展示转写正文。</div>
        </v-card-text>
      </v-card>
    </v-dialog>
  </div>
</template>
