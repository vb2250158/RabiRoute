<script setup lang="ts">
import LoadOlderHistory from './LoadOlderHistory.vue';
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, ref, watch, type VNodeRef } from "vue";
import ChatMessageBody from './ChatMessageBody.vue';
import { qqTimeBreak, qqMessageTime } from '../../../../../ribiwebgui/src/qqChatLayout';
import { groupAdjacentMessages, taskHistoryJoins, taskHistoryOutgoing } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { historyMessageAgentProvider } from '../../../../../ribiwebgui/src/agentAdapters/agentAvatarPresentation';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import type { PersonaChatHistoryPage, PersonaChatReply } from "@shared/personaChatHistory";
import type { ChatHistoryCategory } from '@shared/personaHistoryChannels';
import { mergeChatHistoryBatch, readChatHistoryAddition, retainChatHistoryWindow } from "../../../../../ribiwebgui/src/personaChatHistoryUpdates";
import { waitForChatHistoryFrame, chatHistoryScroller, chatHistoryViewport } from "../../../../../ribiwebgui/src/personaChatHistoryLayout";
import { renderMarkdownPreview } from "../../../../../ribiwebgui/src/markdownPreview";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { usePersonaService } from "../persona/personaServiceClient";
const fetch = usePersonaService().fetch;

const props = defineProps<{ roleId: string; version: number; category?: ChatHistoryCategory; title?: string; active?: boolean;taskKey?:string;conversation?:boolean }>();
const { t, locale } = useI18n();
const entries = ref<PersonaChatReply[]>([]);
const displayedEntries=computed(()=>entries.value.slice().reverse());
const detailsEntry = ref<PersonaChatReply>();
const messageTime = (entry:PersonaChatReply) => new Date(entry.receivedAt).getTime()/1000;
const timeBreaks = computed(() => new Set(displayedEntries.value.filter((entry,index) => qqTimeBreak(messageTime(entry), index ? messageTime(displayedEntries.value[index-1]!) : undefined)).map(entry=>entry.id)));
const senderName = (entry:PersonaChatReply) => entry.kind==='user_delivery' || entry.kind==='aiui_user'
  ? entry.sourceLabel || t('来自用户') : entry.sessionTitle || entry.sourceTaskOwner?.provider || 'Agent';
const nextCursor = ref<number | null>(null);
const newerCursor = ref<number | null>(null);
const invalidRecords = ref(0);
const bodyCache = ref(new Map<string, string>());
const bodyLoading = ref<string>();
let bodyRequest: AbortController | undefined;
const loading = ref(false);
const error = ref("");
const listElement = ref<HTMLElement>();
const virtualList = ref<{ scrollToIndex: (index: number) => void }>();
const showLatestButton = ref(false);
const freshEntryIds = ref(new Set<string>());
let latestScrollTarget: HTMLElement | undefined;
const expandedBodies = ref(new Set<string>());
const gapCursor = ref<number | null>(null);
let gapBoundaryId: string | undefined;
let gapAfterId: string | undefined;
let request: AbortController | undefined;
let pendingUpdate = false;

const grouping = computed(() => {
  const gapStartId = gapCursor.value === null ? undefined : gapBoundaryId;
  return groupAdjacentMessages(props.conversation ? displayedEntries.value : [], entry => entry.id,
    (previous, next) => previous.id !== gapStartId && taskHistoryJoins(previous, next));
});

function updateLatestAffordance(): void {
  const scroller = chatHistoryScroller(listElement.value);
  if (!scroller) return;
  showLatestButton.value = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 120;
}

function bindLatestAffordance(): void {
  const scroller = chatHistoryScroller(listElement.value);
  if (!scroller || scroller === latestScrollTarget) return;
  latestScrollTarget?.removeEventListener("scroll", updateLatestAffordance);
  latestScrollTarget = scroller;
  scroller.addEventListener("scroll", updateLatestAffordance, { passive: true });
}

async function scrollToLatest(): Promise<void> {
  const scroller = chatHistoryScroller(listElement.value);
  virtualList.value?.scrollToIndex(displayedEntries.value.length - 1);
  await nextTick();
  const controller = new AbortController();
  for (let frame = 0; frame < 12 && !controller.signal.aborted; frame++) {
    if (!await waitForChatHistoryFrame(controller.signal)) break;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }
  showLatestButton.value = false;
}

function clearFreshEntry(event: Event): void {
  if ((event as AnimationEvent).animationName !== "rr-rise-in") return;
  const id = (event.target as HTMLElement | null)?.dataset?.entryId;
  if (id) freshEntryIds.value.delete(id);
}

async function load(older = false, resumeGap = false, newer = false, refreshMetadata = false): Promise<void> {
  if (request) { if (!older) pendingUpdate = true; return; }
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = "";
  const roleId = props.roleId;
  const continuation = resumeGap && gapCursor.value !== null;
  const boundaryId = gapBoundaryId ?? entries.value[0]?.id;
  const afterId = continuation ? gapAfterId : undefined;
  const refreshed = new Map<string, PersonaChatReply>();
  const readPage = async (cursor?: number): Promise<PersonaChatHistoryPage> => {
    const query = new URLSearchParams({ limit: "50", summary: "true", ...(newer ? { direction: "newer" } : {}) });
    if (!refreshMetadata) query.set('metadata', 'recorded');
    if (props.category) query.set('category', props.category);
    if (props.taskKey) query.set('taskKey',props.taskKey);
    if (cursor !== undefined) query.set("cursor", String(cursor));
    const response = await fetch(`/api/roles/${encodeURIComponent(roleId)}/chat-history?${query}`, { signal: controller.signal });
    const result = await response.json() as { code: number; data: PersonaChatHistoryPage; message?: string };
    if (!response.ok || result.code !== 0) throw new Error(result.message || t("消息记录读取失败"));
    for (const entry of result.data.entries) refreshed.set(entry.id, entry);
    return result.data;
  };
  try {
    const hadEntries = entries.value.length > 0;
    const page = newer ? await readPage(newerCursor.value ?? undefined) : older
      ? await readPage(nextCursor.value ?? undefined)
      : await readChatHistoryAddition(gapCursor.value !== null && boundaryId ? new Set([boundaryId]) : new Set(entries.value.map(entry => entry.id)), readPage, { cursor: continuation ? gapCursor.value! : undefined });
    if (controller.signal.aborted) return;
    const known = new Set(entries.value.map(entry => entry.id));
    for (const entry of entries.value) {
      const update = refreshed.get(entry.id);
      if (update) {
        delete entry.taskUrl;
        delete entry.targetTaskUrl;
        Object.assign(entry, update);
      }
    }
    const added = page.entries.filter(entry => !known.has(entry.id));
    if (!older) freshEntryIds.value = new Set(added.map(entry => entry.id));
    // Retain existing keyed nodes and the visible reading anchor during a prepend.
    const readingScroller = chatHistoryScroller(listElement.value);
    const viewport = chatHistoryViewport(readingScroller);
    const anchor = [...(listElement.value?.querySelectorAll<HTMLElement>(".chat-reply") ?? [])]
      .find(element => element.getBoundingClientRect().bottom > viewport.top && element.getBoundingClientRect().top < viewport.bottom);
    const anchorTop = anchor?.getBoundingClientRect().top ?? 0;
    const anchorId = anchor?.dataset.entryId;
    const preservePosition = (readingScroller?.scrollTop ?? 0) > 0;
    const atBottom=readingScroller.scrollHeight-readingScroller.scrollTop-readingScroller.clientHeight<=80;
    if (older) entries.value.push(...added);
    else entries.value = mergeChatHistoryBatch(entries.value, page.entries, afterId);
    const retained = retainChatHistoryWindow(entries.value, anchorId, older);
    entries.value = retained.entries;
    const retainedIds = new Set(entries.value.map(entry => entry.id));
    for (const id of expandedBodies.value) if (!retainedIds.has(id)) { expandedBodies.value.delete(id); bodyCache.value.delete(id); }
    if (older || !hadEntries) nextCursor.value = page.nextCursor;
    if (retained.trimmedOlder) nextCursor.value = entries.value.at(-1)?.historyCursor ?? nextCursor.value;
    if (newer || !hadEntries) newerCursor.value = page.newerCursor ?? null;
    if (retained.trimmedNewer) newerCursor.value = entries.value[0]?.historyEndCursor ?? newerCursor.value;
    invalidRecords.value = page.invalidRecords ?? invalidRecords.value;
    if (!older && !newer && "continuationCursor" in page) {
      gapCursor.value = page.continuationCursor as number | null;
      gapBoundaryId = gapCursor.value === null ? undefined : boundaryId;
      gapAfterId = gapCursor.value === null ? undefined : (page.entries.at(-1)?.id ?? afterId);
    }
    await nextTick();
    if(!older&&!resumeGap&&(!hadEntries||atBottom)){
      let interrupted=false;const interrupt=()=>{interrupted=true;};
      const events=['wheel','touchstart','pointerdown','keydown'] as const;
      for(const event of events)readingScroller.addEventListener(event,interrupt,{passive:true});
      try{
        virtualList.value?.scrollToIndex(displayedEntries.value.length-1);
        for(let frame=0;frame<12&&!controller.signal.aborted&&!interrupted;frame++){
          if(!await waitForChatHistoryFrame(controller.signal))break;
          readingScroller.scrollTop=readingScroller.scrollHeight;
        }
      }finally{for(const event of events)readingScroller.removeEventListener(event,interrupt);}
    }
    if (!controller.signal.aborted && anchorId && added.length && preservePosition && !(!older&&atBottom)) {
      // Vuetify measures dynamic rows with ResizeObserver and updates spacer offsets
      // after Vue's nextTick. Keep the actual rendered anchor, then settle its offset
      // across those measurements; scrollToIndex is only needed if it left the window.
      let userInterrupted = false;
      const interrupt = () => { userInterrupted = true; };
      const interruptionEvents = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
      for (const event of interruptionEvents) readingScroller?.addEventListener(event, interrupt, { passive: true });
      try {
        let stableFrames = 0;
        let requestedIndex = false;
        for (let frame = 0; frame < 16 && !controller.signal.aborted && !userInterrupted; frame++) {
          if (!await waitForChatHistoryFrame(controller.signal) || userInterrupted) break;
          const restored = [...(listElement.value?.querySelectorAll<HTMLElement>(".chat-reply") ?? [])]
            .find(element => element.dataset.entryId === anchorId);
          if (!restored) {
            if (!requestedIndex) {
              virtualList.value?.scrollToIndex(displayedEntries.value.findIndex(entry => entry.id === anchorId));
              requestedIndex = true;
            }
            stableFrames = 0;
            continue;
          }
          const delta = restored.getBoundingClientRect().top - anchorTop;
          if (Math.abs(delta) > 0.5 && readingScroller) {
            readingScroller.scrollTop += delta;
            stableFrames = 0;
          } else if (++stableFrames >= 4) break;
        }
      } finally {
        for (const event of interruptionEvents) readingScroller?.removeEventListener(event, interrupt);
      }
    }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = userFacingError(cause);
  } finally {
    bindLatestAffordance();
    updateLatestAffordance();
    if (request === controller) {
      request = undefined;
      loading.value = false;
      if (pendingUpdate) { pendingUpdate = false; void load(); }
    }
  }
}

async function expandBody(entry: PersonaChatReply) {
  bodyRequest?.abort();
  const controller = new AbortController(); bodyRequest = controller; bodyLoading.value = entry.id;
  const roleId = props.roleId;
  try {
    let text = entry.text;
    if (entry.textTruncated) {
      const query = new URLSearchParams({ limit: '1', direction: 'newer', cursor: String(entry.historyCursor), id: entry.id });
      const response = await fetch(`/api/roles/${encodeURIComponent(roleId)}/chat-history?${query}`, { signal: controller.signal });
      const result = await response.json() as { code: number; data: PersonaChatHistoryPage; message?: string };
      if (!response.ok || result.code !== 0 || result.data.entries[0]?.id !== entry.id) throw new Error(result.message || t('消息记录读取失败'));
      text = result.data.entries[0].text;
    }
    if (controller.signal.aborted || roleId !== props.roleId || !entries.value.some(item => item.id === entry.id)) return;
    if (bodyCache.value.size >= 3) { const oldest = bodyCache.value.keys().next().value!; bodyCache.value.delete(oldest); expandedBodies.value.delete(oldest); }
    bodyCache.value.set(entry.id, text); expandedBodies.value.add(entry.id);
  } catch (cause) { if (!controller.signal.aborted) error.value = userFacingError(cause); }
  finally { if (bodyRequest === controller) { bodyLoading.value = undefined; bodyRequest = undefined; } }
}
function collapseBody(id: string) { expandedBodies.value.delete(id); bodyCache.value.delete(id); }

watch(() => props.roleId, () => {
  request?.abort();
  request = undefined;
  pendingUpdate = false;
  entries.value = []; detailsEntry.value=undefined;
  gapCursor.value = null;
  gapBoundaryId = undefined;
  gapAfterId = undefined;
  expandedBodies.value.clear();
  bodyRequest?.abort(); bodyRequest = undefined; bodyLoading.value = undefined; bodyCache.value.clear();
  newerCursor.value = null; invalidRecords.value = 0;
  nextCursor.value = null;
  void load();
}, { immediate: true });
watch(() => props.version, () => { if (props.active !== false) void load(); });
watch(() => props.active, active => { if (active) void load(); else { request?.abort(); pendingUpdate = false; detailsEntry.value = undefined; bodyRequest?.abort(); bodyRequest = undefined; bodyLoading.value = undefined; } });
onBeforeUnmount(() => { bodyRequest?.abort(); pendingUpdate = false; request?.abort(); request = undefined; latestScrollTarget?.removeEventListener("scroll", updateLatestAffordance); latestScrollTarget = undefined; });
onDeactivated(()=>{detailsEntry.value=undefined;bodyRequest?.abort();request?.abort();pendingUpdate=false;});
onActivated(()=>{if(entries.value.length&&props.active)void load();});
</script>

<template>
  <v-card class="app-card glass-card pa-4" :class="{'conversation-surface':conversation}">
    <div class="d-flex align-center justify-space-between ga-3 mb-3" :class="{'conversation-header':conversation}">
      <div>
        <div class="text-h6" data-no-i18n>{{ props.title || t('消息记录') }}</div>
      </div>
      <v-btn variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="load(false, false, false, true)">{{ t('刷新') }}</v-btn>
    </div>
    <v-alert v-if="error" type="error" variant="tonal" class="mb-3">{{ error }}</v-alert>
    <v-progress-linear v-if="loading && !entries.length" indeterminate color="secondary" :aria-label="t('正在读取消息记录')" />
    <v-alert v-else-if="!entries.length && !error" type="info" variant="tonal">
      {{ nextCursor !== null ? t('当前没有可显示的消息，请继续加载更早的回复。') : t('暂无消息记录。用户提交并投递的消息、Hook 最终回复和 Agent 投递会显示在这里。') }}
    </v-alert>
    <v-alert v-if="gapCursor !== null" type="info" variant="tonal" class="mb-3">
      {{ t('还有消息待加载，当前记录仍可浏览。') }}
      <v-btn variant="text" :disabled="loading" @click="load(false, true)">{{ t('继续加载') }}</v-btn>
    </v-alert>
    <v-alert v-if="invalidRecords" type="warning" variant="tonal" class="mb-3">{{ t('部分消息记录损坏，其他消息仍可浏览。') }}</v-alert>
    <LoadOlderHistory v-if="nextCursor !== null" :active="active !== false" :loading="loading" @load="load(true)" />
    <div ref="listElement" class="chat-history-list" aria-live="polite" :aria-busy="loading">
      <v-virtual-scroll v-if="entries.length" ref="virtualList" :items="displayedEntries" item-key="id" :renderless="true" :item-height="180">
      <template #default="{ item: entry, itemRef }: { item: PersonaChatReply; itemRef?: VNodeRef }">
      <div :ref="itemRef" class="chat-history-item" :class="{'joins-previous':grouping.joinsPrevious.has(entry.id),'joins-next':grouping.joinsNext.has(entry.id)}">
      <div v-if="conversation&&timeBreaks.has(entry.id)" class="history-time-divider" :title="entry.receivedAt">{{qqMessageTime(messageTime(entry),undefined,locale)}}</div>
      <div :class="{'conversation-message-row':conversation,'conversation-row-outgoing':conversation&&taskHistoryOutgoing(entry,taskKey)}">
      <AgentAvatar v-if="conversation&&!grouping.joinsPrevious.has(entry.id)" :size="36" :provider="historyMessageAgentProvider(entry)" :kind="entry.kind==='user_delivery'||entry.kind==='aiui_user'?'user':'agent'" />
      <span v-else-if="conversation" class="conversation-avatar-spacer" aria-hidden="true" />
      <div class="conversation-message-stack" :class="{'conversation-stack-active':conversation}">
      <div v-if="conversation&&!grouping.joinsPrevious.has(entry.id)" class="conversation-sender" :title="senderName(entry)" data-no-i18n>{{senderName(entry)}}<v-icon v-if="entry.deliveryStatus==='unconfirmed'" size="12" class="ml-1" :title="t('记录时尚未确认送达')">mdi-clock-outline</v-icon></div>
      <div :class="{'conversation-bubble-line':conversation}">
      <article :key="entry.id" :data-entry-id="entry.id" class="chat-reply" :class="{'conversation-outgoing':conversation&&taskHistoryOutgoing(entry,taskKey),'chat-reply--fresh':freshEntryIds.has(entry.id)}" @animationend="clearFreshEntry">
        <template v-if="!conversation"><div class="text-caption text-medium-emphasis mb-2">
          <time :datetime="entry.receivedAt">{{ new Date(entry.receivedAt).toLocaleString() }}</time>
          <div class="chat-task-row mt-1" :class="{'conversation-task-row':conversation}">
            <div class="chat-task-source">
            <template v-if="entry.kind === 'user_delivery'">{{ t('来自用户') }} · {{ entry.sourceLabel }}<span v-if="entry.planTitle"> · {{ entry.planTitle }}</span></template>
            <template v-else>
            {{ t('来源任务') }}：
            <a v-if="entry.taskUrl" :href="entry.taskUrl" class="chat-task-link" :title="entry.sessionId" data-no-i18n>{{ entry.sessionTitle || entry.sessionId }}</a>
            <span v-else :title="entry.sessionId" data-no-i18n>{{ entry.sessionTitle || entry.sessionId }}</span>
            <span v-if="entry.sourceTaskOwner?.kind === 'instance'" class="chat-task-node">{{ t('远端节点') }} · <span data-no-i18n>{{ entry.sourceTaskOwner.nodeName || entry.sourceTaskOwner.nodeId }}</span></span>
            </template>
            </div>
            <div v-if="entry.targetSessionId" class="chat-task-target">
              {{ t('目标任务') }}：
              <a v-if="entry.targetTaskUrl" :href="entry.targetTaskUrl" class="chat-task-link" :title="entry.targetSessionId" data-no-i18n>{{ entry.targetSessionTitle || entry.targetSessionId }}</a>
              <span v-else :title="entry.targetSessionId" data-no-i18n>{{ entry.targetSessionTitle || entry.targetSessionId }}</span>
              <span v-if="!entry.targetSessionTitle" class="chat-task-node">{{ t('任务名称暂不可用') }}</span>
              <span v-if="entry.targetTaskOwner?.kind === 'instance'" class="chat-task-node">{{ t('远端节点') }} · <span data-no-i18n>{{ entry.targetTaskOwner.nodeName || entry.targetTaskOwner.nodeId }}</span></span>
            </div>
          </div>
          <div v-if="entry.kind === 'user_delivery'" class="mt-1">{{ t(entry.deliveryStatus === 'unconfirmed' ? '用户投递（记录时尚未确认送达）' : '用户投递') }}</div>
          <div v-if="entry.kind === 'agent_delivery'" class="mt-1">{{ t(entry.deliveryStatus === 'unconfirmed' ? 'Agent 投递（记录时尚未确认送达）' : 'Agent 投递') }}</div>
          <details class="mt-1">
            <summary>ID</summary>
            <div v-if="entry.kind !== 'user_delivery'" data-no-i18n>Task: {{ entry.sessionId }}</div>
            <div v-if="entry.targetSessionId" data-no-i18n>Target: {{ entry.targetSessionId }}</div>
            <div v-if="entry.targetTaskOwner?.nodeId" data-no-i18n>Target node: {{ entry.targetTaskOwner.nodeId }}</div>
            <div v-if="entry.turnId" data-no-i18n>Turn: {{ entry.turnId }}</div>
            <div v-if="entry.feedbackId" data-no-i18n>Feedback: {{ entry.feedbackId }}</div>
            <div v-if="entry.deliveryId" data-no-i18n>Delivery: {{ entry.deliveryId }}</div>
          </details>
        </div>
</template>
        <ChatMessageBody :expanded="expandedBodies.has(entry.id)" :truncated="entry.textTruncated" :loading="bodyLoading===entry.id" @toggle="expandedBodies.has(entry.id)?collapseBody(entry.id):expandBody(entry)">
          <div class="chat-reply-text" data-no-i18n v-html="renderMarkdownPreview(bodyCache.get(entry.id) ?? entry.text)" />
        </ChatMessageBody>
      </article>
      <v-btn v-if="conversation" class="conversation-message-details" icon="mdi-dots-horizontal" size="x-small" variant="text" :aria-label="t('消息详情')" :title="t('消息详情')" @click="detailsEntry=entry" />
      </div></div></div></div>
      </template>
      </v-virtual-scroll>
    </div>
    <v-btn v-if="newerCursor !== null" variant="tonal" :disabled="loading" @click="load(false, false, true)">{{ t('加载较新的回复') }}</v-btn>
    <v-btn v-if="showLatestButton" class="chat-history-latest" color="secondary" prepend-icon="mdi-arrow-down" @click="scrollToLatest">{{ t('回到最新消息') }}</v-btn>
    <v-dialog :model-value="Boolean(detailsEntry)" max-width="640" scrollable @update:model-value="value=>{if(!value)detailsEntry=undefined}"><v-card><v-card-title>{{t('消息详情')}}</v-card-title><v-card-text v-if="detailsEntry"><div class="text-caption text-medium-emphasis mb-2">
          <time :datetime="detailsEntry.receivedAt">{{ new Date(detailsEntry.receivedAt).toLocaleString() }}</time>
          <div class="chat-task-row mt-1" :class="{'conversation-task-row':conversation}">
            <div class="chat-task-source">
            <template v-if="detailsEntry.kind === 'user_delivery'">{{ t('来自用户') }} · {{ detailsEntry.sourceLabel }}<span v-if="detailsEntry.planTitle"> · {{ detailsEntry.planTitle }}</span></template>
            <template v-else>
            {{ t('来源任务') }}：
            <a v-if="detailsEntry.taskUrl" :href="detailsEntry.taskUrl" class="chat-task-link" :title="detailsEntry.sessionId" data-no-i18n>{{ detailsEntry.sessionTitle || detailsEntry.sessionId }}</a>
            <span v-else :title="detailsEntry.sessionId" data-no-i18n>{{ detailsEntry.sessionTitle || detailsEntry.sessionId }}</span>
            <span v-if="detailsEntry.sourceTaskOwner?.kind === 'instance'" class="chat-task-node">{{ t('远端节点') }} · <span data-no-i18n>{{ detailsEntry.sourceTaskOwner.nodeName || detailsEntry.sourceTaskOwner.nodeId }}</span></span>
            </template>
            </div>
            <div v-if="detailsEntry.targetSessionId" class="chat-task-target">
              {{ t('目标任务') }}：
              <a v-if="detailsEntry.targetTaskUrl" :href="detailsEntry.targetTaskUrl" class="chat-task-link" :title="detailsEntry.targetSessionId" data-no-i18n>{{ detailsEntry.targetSessionTitle || detailsEntry.targetSessionId }}</a>
              <span v-else :title="detailsEntry.targetSessionId" data-no-i18n>{{ detailsEntry.targetSessionTitle || detailsEntry.targetSessionId }}</span>
              <span v-if="!detailsEntry.targetSessionTitle" class="chat-task-node">{{ t('任务名称暂不可用') }}</span>
              <span v-if="detailsEntry.targetTaskOwner?.kind === 'instance'" class="chat-task-node">{{ t('远端节点') }} · <span data-no-i18n>{{ detailsEntry.targetTaskOwner.nodeName || detailsEntry.targetTaskOwner.nodeId }}</span></span>
            </div>
          </div>
          <div v-if="detailsEntry.kind === 'user_delivery'" class="mt-1">{{ t(detailsEntry.deliveryStatus === 'unconfirmed' ? '用户投递（记录时尚未确认送达）' : '用户投递') }}</div>
          <div v-if="detailsEntry.kind === 'agent_delivery'" class="mt-1">{{ t(detailsEntry.deliveryStatus === 'unconfirmed' ? 'Agent 投递（记录时尚未确认送达）' : 'Agent 投递') }}</div>
          <details class="mt-1">
            <summary>ID</summary>
            <div v-if="detailsEntry.kind !== 'user_delivery'" data-no-i18n>Task: {{ detailsEntry.sessionId }}</div>
            <div v-if="detailsEntry.targetSessionId" data-no-i18n>Target: {{ detailsEntry.targetSessionId }}</div>
            <div v-if="detailsEntry.targetTaskOwner?.nodeId" data-no-i18n>Target node: {{ detailsEntry.targetTaskOwner.nodeId }}</div>
            <div v-if="detailsEntry.turnId" data-no-i18n>Turn: {{ detailsEntry.turnId }}</div>
            <div v-if="detailsEntry.feedbackId" data-no-i18n>Feedback: {{ detailsEntry.feedbackId }}</div>
            <div v-if="detailsEntry.deliveryId" data-no-i18n>Delivery: {{ detailsEntry.deliveryId }}</div>
          </details>
        </div>
</v-card-text><v-card-actions><v-spacer/><v-btn @click="detailsEntry=undefined">{{t('关闭')}}</v-btn></v-card-actions></v-card></v-dialog>
  </v-card>
</template>

<style scoped>
.chat-history-list { overflow-anchor: none; }
.chat-history-latest { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); z-index: 6; }
.chat-reply--fresh { animation: rr-rise-in var(--rr-duration-base) var(--rr-ease-out) backwards; }
@keyframes rr-rise-in {
  from { opacity: 0; transform: translateY(var(--rr-motion-distance)); }
}
.conversation-surface{border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;backdrop-filter:none!important;padding:0 18px 20px!important;overflow:visible!important;}
.conversation-header{position:sticky;top:0;z-index:4;min-height:58px;background:rgb(var(--v-theme-background));padding:8px 0;border-bottom:1px solid rgba(var(--v-theme-on-surface),.08);}
.conversation-surface .chat-reply{width:fit-content;max-width:88%;border:0;border-radius:10px;background:rgba(var(--v-theme-on-surface),.075);padding:10px 13px;}
.conversation-surface .conversation-outgoing{margin-left:auto;background:rgba(var(--v-theme-secondary),.14);}
.conversation-message-row{display:flex;align-items:flex-start;gap:10px;min-width:0;}
.conversation-message-row.conversation-row-outgoing{flex-direction:row-reverse;}

.conversation-surface .chat-task-row{display:block;}
.conversation-surface .chat-task-source,.conversation-surface .chat-task-target{flex:initial;text-align:left;}
.conversation-surface .chat-task-node{display:inline;margin-left:6px;}
.conversation-surface .chat-history-item{padding-bottom:22px;}
.conversation-surface .chat-history-item.joins-next{padding-bottom:3px;}
.conversation-avatar-spacer{flex:0 0 36px;}
.joins-previous .chat-reply:not(.conversation-outgoing){border-start-start-radius:3px;}
.joins-next .chat-reply:not(.conversation-outgoing){border-end-start-radius:3px;}
.joins-previous .conversation-outgoing{border-start-end-radius:3px;}
.joins-next .conversation-outgoing{border-end-end-radius:3px;}
.conversation-message-meta{display:flex;align-items:baseline;gap:12px;justify-content:space-between;}
.conversation-message-meta>span{min-width:0;overflow-wrap:anywhere;}
.conversation-message-meta>time{flex-shrink:0;}
.conversation-surface details{font-size:11px;opacity:.7;}
@media(max-width:760px){.conversation-surface{padding:0 10px 12px!important;}.conversation-surface .chat-reply{max-width:95%;}}
.chat-reply-summary { white-space: pre-wrap; display: -webkit-box; -webkit-line-clamp: 8; -webkit-box-orient: vertical; overflow: hidden; }
.chat-history-item { padding-bottom: 16px; }
.chat-reply { padding: 16px; border: 1px solid rgba(var(--v-theme-on-surface), .12); border-radius: 12px; min-width: 0; }
.chat-reply-text { overflow-wrap: anywhere; line-height: 1.65; }
.chat-reply-text :deep(> :first-child) { margin-top: 0; }
.chat-reply-text :deep(> :last-child) { margin-bottom: 0; }
.chat-reply-text :deep(p) { margin: .75em 0; }
.chat-reply-text :deep(h1), .chat-reply-text :deep(h2), .chat-reply-text :deep(h3),
.chat-reply-text :deep(h4), .chat-reply-text :deep(h5), .chat-reply-text :deep(h6) { margin: 1.2em 0 .5em; line-height: 1.35; }
.chat-reply-text :deep(h1) { font-size: 1.45em; }
.chat-reply-text :deep(h2) { font-size: 1.3em; }
.chat-reply-text :deep(h3) { font-size: 1.15em; }
.chat-reply-text :deep(ul), .chat-reply-text :deep(ol) { padding-left: 1.5em; margin: .6em 0; }
.chat-reply-text :deep(li + li) { margin-top: .3em; }
.chat-reply-text :deep(code) { padding: .12em .35em; border-radius: 4px; background: rgba(var(--v-theme-on-surface), .07); font-size: .9em; }
.chat-reply-text :deep(pre) { overflow-x: auto; padding: 12px 16px; margin: .8em 0; border-radius: 8px; background: rgba(var(--v-theme-on-surface), .05); }
.chat-reply-text :deep(pre code) { padding: 0; background: none; overflow-wrap: normal; }
.chat-reply-text :deep(blockquote) { border-left: 3px solid rgba(var(--v-theme-secondary), .5); padding-left: 1em; margin: .8em 0; color: rgba(var(--v-theme-on-surface), .75); }
.chat-reply-text :deep(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: .8em 0; }
.chat-reply-text :deep(th), .chat-reply-text :deep(td) { border: 1px solid rgba(var(--v-theme-on-surface), .15); padding: 8px 12px; text-align: left; }
.chat-reply-text :deep(a) { color: rgb(var(--v-theme-secondary)); text-underline-offset: 3px; }
details { overflow-wrap: anywhere; }
summary { cursor: pointer; }
.chat-task-link { color: rgb(var(--v-theme-secondary)); text-underline-offset: 3px; overflow-wrap: anywhere; }
.chat-task-row { display: flex; justify-content: space-between; align-items: baseline; gap: 24px; }
.chat-task-source, .chat-task-target { min-width: 0; overflow-wrap: anywhere; flex: 0 1 50%; }
.chat-task-node { display: block; font-size: .75rem; opacity: .8; }
.chat-task-target { text-align: right; }
@media (max-width: 600px) { .chat-task-row { flex-direction: column; gap: 8px; } .chat-task-target { text-align: left; } }
</style>

<style scoped>
.conversation-message-stack{min-width:0;}
.conversation-stack-active{max-width:min(82%,780px);}
.conversation-sender{font-size:12px;color:rgba(var(--v-theme-on-surface),.6);line-height:18px;margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.conversation-row-outgoing .conversation-sender{text-align:right;}
.conversation-bubble-line{display:flex;align-items:center;gap:3px;}
.conversation-row-outgoing .conversation-bubble-line{flex-direction:row-reverse;}
.conversation-bubble-line>.chat-reply{max-width:100%;margin:0;}
.conversation-message-details{flex:none;opacity:0;}
.conversation-message-row:hover .conversation-message-details,.conversation-message-row:focus-within .conversation-message-details{opacity:1;}
.history-time-divider{text-align:center;font-size:12px;color:rgba(var(--v-theme-on-surface),.45);margin:8px 0 20px;}
@media(hover:none){.conversation-message-details{opacity:1;}}
@media(max-width:760px){.conversation-stack-active{max-width:calc(100% - 46px);}}
</style>
