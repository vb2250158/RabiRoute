<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { groupAdjacentMessages, sameMessageGroupTime } from "../../../../../ribiwebgui/src/historyConversationPresentation";
import { previewAccessDenied, readPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import {
  loadWorkbenchAgentHistory, sendWorkbenchAgentMessage,
  type WorkbenchAgentMessage, type WorkbenchAgentSelection,
} from "./workbenchAgentCatalog";

const props = defineProps<{ selection?: WorkbenchAgentSelection; title?: string; conversation?: { role: string; text: string }[];
  multiTurn?: boolean; locked?: boolean; submitAsRun?: boolean; refreshKey?: string }>();
const emit = defineEmits<{ append: [text: string] }>();
const messages = ref<WorkbenchAgentMessage[]>([]);
const grouping = computed(() => groupAdjacentMessages(messages.value, message => message.id, (previous, next) =>
  previous.role === next.role && sameMessageGroupTime(Date.parse(previous.time ?? '') / 1000, Date.parse(next.time ?? '') / 1000)));
const draft = ref("");
const loading = ref(false);
const sending = ref(false);
const error = ref("");
const receipt = ref("");
const cursor = ref<string | null>(null);
let flight = 0, disposed = false, controller: AbortController | undefined;
let refreshAfterRead = false, readOlder = false, previousAssistant: string | undefined;
const readOnce = ref(false);
const history = ref<HTMLElement>();

const isSession = computed(() => props.selection?.kind === "session");
const sessionSelection = computed(() => (props.selection?.kind === "session" ? props.selection : undefined));
const targetKey = computed(() => {
  const session = sessionSelection.value;
  if (!session) return "";
  const binding = session.instanceBinding;
  return JSON.stringify([session.provider, session.threadId, binding?.ownerDeviceId, binding?.instanceId, binding?.agentId]);
});
const trimmed = computed(() => draft.value.trim());
const canSend = computed(() => Boolean(isSession.value && trimmed.value && !props.locked && !sending.value));
const localMessages = computed(() => (Array.isArray(props.conversation) ? props.conversation : []).filter(row => row && typeof row.text === "string" && row.text.trim()));
const canAppend = computed(() => Boolean(!isSession.value && props.multiTurn === true && trimmed.value && !props.locked));
const cacheKey = (key: string) => ["workbench", "agent-conversation", key];

async function revealLatest() {
  await nextTick();
  if (history.value) history.value.scrollTop = history.value.scrollHeight;
}
watch(() => localMessages.value.length, revealLatest);

function reset() {
  messages.value = [];
  cursor.value = null;
  error.value = "";
  receipt.value = "";
  readOnce.value = readOlder = refreshAfterRead = false;
  previousAssistant = undefined;
}

function discardDeniedHistory(key: string, cause: unknown) {
  if (!previewAccessDenied((cause as { status?: number } | null)?.status)) return;
  writePreview(cacheKey(key), undefined);
  reset();
}

function restoreHistory() {
  if (!targetKey.value) return;
  const page = readPreview<Awaited<ReturnType<typeof loadWorkbenchAgentHistory>>>(cacheKey(targetKey.value));
  if (!page || !Array.isArray(page.messages) || (page.cursor !== null && typeof page.cursor !== "string")) return;
  messages.value = page.messages;
  cursor.value = page.cursor;
  readOnce.value = true;
  void revealLatest();
}

restoreHistory();

async function load(older = false) {
  if (!isSession.value) { loading.value = false; reset(); return; }
  if (sending.value || loading.value) {
    if (!older) refreshAfterRead = true;
    return;
  }
  const key = targetKey.value, token = ++flight;
  const request = controller = new AbortController();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  const position = history.value;
  const followNewest = !readOnce.value || !position ||
    position.scrollHeight - position.scrollTop - position.clientHeight < 60;
  loading.value = true;
  error.value = "";
  try {
    const page = await loadWorkbenchAgentHistory(props.selection, older ? cursor.value ?? undefined : undefined, 30, signal);
    if (signal.aborted || disposed || token !== flight || key !== targetKey.value) return;
    if (older) {
      messages.value = [...new Map([...page.messages, ...messages.value].map(row => [row.id, row])).values()];
      cursor.value = page.cursor;
      readOlder = true;
    } else {
      writePreview(cacheKey(key), page);
      const fresh = new Set(page.messages.map(row => row.id));
      const overlap = readOlder ? messages.value.findIndex(row => fresh.has(row.id)) : -1;
      messages.value = overlap > 0 ? [...messages.value.slice(0, overlap), ...page.messages] : page.messages;
      if (overlap <= 0) { cursor.value = page.cursor; readOlder = false; }
      const latestAssistant = latestAssistantId();
      if (receipt.value && latestAssistant && latestAssistant !== previousAssistant) receipt.value = "";
      if (followNewest) void revealLatest();
    }
    readOnce.value = true;
  } catch (cause) {
    if (disposed || token !== flight || request.signal.aborted) return;
    discardDeniedHistory(key, cause);
    error.value = signal.aborted ? "会话读取超时。" : cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (token === flight && !disposed) {
      loading.value = false;
      if (refreshAfterRead) { refreshAfterRead = false; void load(); }
    }
  }
}

function appendLocal() {
  if (!canAppend.value) return;
  emit("append", trimmed.value);
  draft.value = "";
}

function latestAssistantId() {
  for (let index = messages.value.length - 1; index >= 0; index--) {
    const message = messages.value[index];
    if (message.role === "assistant") return message.id;
  }
}

async function send() {
  if (!canSend.value) return;
  if (props.submitAsRun) {
    emit("append", trimmed.value);
    draft.value = "";
    return;
  }
  const text = trimmed.value, key = targetKey.value, token = ++flight;
  controller?.abort();
  loading.value = false;
  previousAssistant = latestAssistantId();
  sending.value = true;
  error.value = "";
  receipt.value = "";
  try {
    const result = await sendWorkbenchAgentMessage(props.selection, text, browserUuid());
    if (disposed || token !== flight) return;
    draft.value = "";
    const status = result?.data?.statusCode ?? result?.statusCode;
    const state = result?.data ?? result;
    receipt.value = state?.status === "queued" && state?.acceptance === "manager-durable" ? "已排队，等待执行。" :
      state?.status === "delivery_unconfirmed" ? "投递结果待确认。" :
        status === 202 || state?.status === "accepted" ? "已投递，等待对方回复。" : "已发送。";
    messages.value = [...messages.value, { id: `local:${browserUuid()}`, role: "user", text }];
    void revealLatest();
  } catch (cause) {
    if (!disposed && token === flight) {
      discardDeniedHistory(key, cause);
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (token === flight && !disposed) {
      sending.value = false;
      if (refreshAfterRead) { refreshAfterRead = false; void load(); }
    }
  }
}

onMounted(() => { void load(); });
watch(targetKey, () => {
  flight++;
  controller?.abort();
  loading.value = false;
  sending.value = false;
  draft.value = "";
  reset();
  restoreHistory();
  void load();
});
watch(() => props.refreshKey, () => { if (isSession.value) void load(); });
onBeforeUnmount(() => { disposed = true; flight++; controller?.abort(); });
</script>

<template>
  <section class="agent-chat" aria-label="Agent 对话">
    <header>
      <strong>{{ sessionSelection?.agentName || title || 'Agent 对话' }}</strong>
      <small v-if="sessionSelection?.deviceName">{{ sessionSelection.deviceName }}</small>
      <button v-if="isSession" type="button" :disabled="sending || (loading && !readOnce)" @click="load()">刷新</button>
    </header>
    <p v-if="!isSession && !multiTurn" class="hint">{{ submitAsRun ? '正在打开对应 Agent 会话…' :
      '先在上面选择一个已接入的 Agent 会话，这里会显示它的真实对话；CLI 节点可在节点设置里打开“多轮迭代”保留本地对话。' }}</p>
    <template v-else-if="!isSession">
      <div ref="history" class="messages" role="log">
        <p v-if="!localMessages.length" class="hint">还没有对话。加入第一条后，运行时会按节点设置把这段上下文带上。</p>
        <article v-for="(message, index) in localMessages" :key="index" :class="message.role">
          <span class="role">{{ message.role === 'assistant' ? 'Agent' : '我' }}</span>
          <p>{{ message.text }}</p>
        </article>
      </div>
      <div class="composer">
        <textarea v-model="draft" rows="2" placeholder="继续对 Agent 说…" aria-label="加入节点对话的内容" @keydown.ctrl.enter.prevent="appendLocal"/>
        <button type="button" class="send" :disabled="!canAppend" @click="appendLocal">发送</button>
      </div>
    </template>
    <template v-else>
      <p v-if="receipt" class="hint ok">{{ receipt }}</p>
      <p v-if="error" class="hint error">{{ error }}</p>
      <div ref="history" class="messages" role="log">
        <p v-if="loading && !readOnce" class="hint" role="status">正在读取会话…</p>
        <p v-else-if="readOnce && !messages.length && !error" class="hint">这个会话还没有可读取的消息。</p>
        <article v-for="message in messages" :key="message.id"
          :class="[message.role, {'joins-previous':grouping.joinsPrevious.has(message.id),'joins-next':grouping.joinsNext.has(message.id)}]">
          <span v-if="!grouping.joinsPrevious.has(message.id)" class="role">{{ message.role === 'user' ? '我' : (sessionSelection?.agentName || 'Agent') }}</span>
          <p>{{ message.text }}</p>
          <time v-if="message.time">{{ new Date(message.time).toLocaleString() }}</time>
        </article>
        <button v-if="cursor" class="older" type="button" :disabled="loading" @click="load(true)">读取更早的消息</button>
      </div>
      <div class="composer">
        <textarea v-model="draft" rows="2" placeholder="继续对 Agent 说…" aria-label="要发送给 Agent 的消息" @keydown.ctrl.enter.prevent="send"/>
        <button type="button" class="send" :disabled="!canSend" @click="send">{{ sending ? '发送中…' : '发送' }}</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.agent-chat { display:grid; gap:10px; color:var(--wb-text,#edf3f7); }
header { display:flex; align-items:center; gap:8px; }
header strong { font-size:12px; font-weight:550; }
header small { color:var(--wb-muted,#aebdca); font-size:11px; }
header button { margin-left:auto; border:1px solid var(--wb-border,#405363); background:transparent; color:inherit; border-radius:6px; padding:4px 9px; font:inherit; font-size:11px; }
.hint { margin:0; color:var(--wb-muted,#aebdca); font-size:11px; line-height:1.7; }
.hint.error { color:#e9958a; }
.hint.ok { color:var(--wb-accent,#80cecc); }
.messages { max-height:min(48vh, 520px); overflow:auto; overscroll-behavior:contain; display:grid; gap:8px; padding:4px 0; }
article { display:grid; gap:4px; padding:8px 10px; border-radius:8px; background:var(--rr-surface); }
article.user { justify-self:end; max-width:90%; background:var(--wb-input); border:1px solid var(--wb-border); }
article.joins-next { margin-block-end:-5px; }
article.joins-previous:not(.user) { border-start-start-radius:3px; }
article.joins-next:not(.user) { border-end-start-radius:3px; }
article.user.joins-previous { border-start-end-radius:3px; }
article.user.joins-next { border-end-end-radius:3px; }
article .role { font-size:10px; letter-spacing:1px; color:var(--wb-muted,#aebdca); }
article p { margin:0; font-size:13px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; }
article time { font-size:10px; color:var(--rr-muted); }
.older { justify-self:center; border:0; background:transparent; color:var(--wb-accent,#80cecc); font-size:11px; }
.composer { display:grid; gap:8px; }
textarea { width:100%; padding:9px 10px; background:var(--wb-input,#192630); border:1px solid var(--wb-border,#405363); border-radius:6px; color:inherit; font:inherit; font-size:13px; resize:vertical; }
.send { justify-self:end; border:1px solid var(--wb-accent,#80cecc); background:transparent; color:var(--wb-accent,#80cecc); border-radius:6px; padding:6px 14px; font:inherit; font-size:12px; }
.send:disabled { opacity:.45; }
</style>
