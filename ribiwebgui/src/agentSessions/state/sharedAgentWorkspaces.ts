import { computed, inject, onScopeDispose, ref, shallowRef, watch, type InjectionKey } from 'vue';
import { sessionState } from '../../historySessionState';
import type { HistoryConversationItem } from '../../historyConversationPresentation';

export type SharedPerson = { id: string; name: string; mine: boolean; creator: boolean };
export type ScopeKind = 'project' | 'thread' | 'agent';
export type SharedGrant = { id: string; kind: ScopeKind; name: string; label: string; provider: string; device: string; owner: SharedPerson; canSend: boolean };
export type SharedSpace = { id: string; name: string; admin: boolean; hasInvite: boolean; members: SharedPerson[]; grants: SharedGrant[] };
export type SharedComputer = { address: string; name: string; online: boolean; local: boolean };
export type WorkspaceList = { cursor?: string; me: string; spaces: SharedSpace[]; computers: SharedComputer[] };
export type SharedAccess = { spaceId: string; grantId: string; name: string; canSend: boolean };
export type SharedSession = { key: string; threadKey: string; title: string; project: string; device: string;
  provider: string; label: string; state?: string; updatedAt: string; access: SharedAccess[]; owner: string; mine: boolean;
  native?: { local: boolean; sourceId: string; id: string; instanceId: string; agentId: string } };
export type SharedCatalog = { sourceId: string; key: string; provider: string; label: string; computer: string;
  canSend: boolean; complete: boolean; projects: { key: string; name: string; path: string; count: number }[];
  threads: { key: string; name: string; projectKey?: string; canSend: boolean; updatedAt?: string }[] };
export type SharedMessage = { id: string; time: string; role: 'user' | 'assistant'; text: string; deliveryId?: string;
  sender?: Pick<SharedPerson, 'name' | 'mine' | 'id'>; queued?: boolean };
export type SharedHistory = { messages: SharedMessage[]; nextCursor?: string; canSend: boolean };
export type SharedReceipt = { deliveryId: string; state: 'accepted' | 'uncertain' | 'queued' | 'failed' | 'unknown' };
const errors: Record<string, string> = {
  WORKSPACE_LOGIN_REQUIRED: '请先登录 RabiLink 账号，再使用共享工作区。',
  WORKSPACE_INVALID_REQUEST: '请检查工作区名称、邀请码或所选来源。',
  WORKSPACE_INVITE_INVALID: '邀请码已使用或已撤销，请向创建者获取新邀请码。',
  WORKSPACE_ACCESS_DENIED: '你已无法访问此工作区或会话，请刷新。',
  WORKSPACE_SOURCE_UNAVAILABLE: '原会话已移动、归档或停止共享。',
  WORKSPACE_OWNER_UNAVAILABLE: '原电脑暂时无法响应，请确认已更新 Rabi 并保持在线。',
  WORKSPACE_DEVICE_OFFLINE: '原电脑已离线，请在它上线后重试。',
  WORKSPACE_HISTORY_UNAVAILABLE: 'Agent 暂时无法读取这条会话的历史记录。',
  WORKSPACE_READ_ONLY: '此会话当前仅可查看。',
  WORKSPACE_REQUEST_CONFLICT: '消息编号已使用，请查看原消息。',
  WORKSPACE_LIMIT_REACHED: '已达到工作区、成员或共享来源数量上限。',
  WORKSPACE_BUSY: '原电脑正在处理其他请求，请稍后重试。',
  WORKSPACE_UNAVAILABLE: '共享服务暂不可用，请检查 RabiLink 连接和版本。'
};
// Match manager.agent.shared-workspaces' read effects and request deadline.
// A stalled transport must release the view without cancelling or replaying a write.
const workspaceReads = new Set(['list', 'watch', 'sessions', 'catalog', 'preview', 'read', 'receipt']);
export async function workspaceRequest<T>(action: string, fields: object = {}, signal?: AbortSignal): Promise<T> {
  const readOnly = workspaceReads.has(action);
  if (readOnly) {
    const deadline = AbortSignal.timeout(55_000);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  }
  const response = await fetch('/api/agent/shared-workspaces', { method: 'POST', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...fields, action }) });
  const reply = await response.json().catch(() => ({}));
  if (!response.ok || reply?.code !== 0 || !reply.data) {
    const code = String(reply?.errorCode || 'WORKSPACE_UNAVAILABLE');
    throw Object.assign(new Error(errors[code] || errors.WORKSPACE_UNAVAILABLE), { code, status: response.status });
  }
  // Preserve HTTP denials above even when the body is interrupted.
  if (readOnly) signal?.throwIfAborted();
  return reply.data as T;
}
export const sharedError = (error: unknown) => errors[(error as { code?: string })?.code || ''] || errors.WORKSPACE_UNAVAILABLE;
export function sharedQuery(session: SharedSession, spaceId?: string) {
  return { tab: 'shared', space: spaceId || session.access[0].spaceId, sharedThread: session.key,
    thread: undefined, sessionSource: undefined, agent: undefined };
}
export function sharedItem(row: SharedSession, workspace?: string): HistoryConversationItem {
  const source = row.owner + ' · ' + row.device;
  const state = sessionState(row, true, true);
  return { key: 'shared:' + row.key, title: row.title, time: row.updatedAt || '', preview: '', agentProvider: row.provider,
    subtitle: [!workspace && '共享 · ' + row.access.map(a => a.name).join(' / '), source, row.project, row.label].filter(Boolean).join(' · '),
    device: { key: 'shared:' + source, title: source, online: true }, state, running: state === 'running' };
}

export const sharedDirectoryKey: InjectionKey<ReturnType<typeof useSharedDirectory>> = Symbol('agent-workspaces');
// Keep account data out of the persona's local history cache. A late response must
// never repopulate a released view, including after permission loss or sign-out.
export function useSharedDirectory(enabled: () => boolean) {
  const profile = inject<{ accountId?: string | null } | null>('rr-chat-profile', null);
  const accountId = computed(() => profile?.accountId);
  const list = shallowRef<WorkspaceList>({ me: '', spaces: [], computers: [] });
  const sessions = shallowRef<SharedSession[]>([]);
  const unavailable = shallowRef<string[]>([]);
  const loading = ref(false), loaded = ref(false), error = ref('');
  const loginRequired = ref(false);
  const confirmedEmpty = computed(() => loaded.value && !loading.value && !sessions.value.length && !unavailable.value.length
    && (!error.value || (accountId.value === null && loginRequired.value)));
  const byKey = computed(() => new Map(sessions.value.map(row => ['shared:' + row.key, row])));
  const byNative = computed(() => new Map(sessions.value.flatMap(s => s.native?.local
    ? [[s.native.sourceId + '\u0000' + s.native.id, s] as const] : [])));
  let job: AbortController | undefined;
  const revision = ref(0);
  let listening: AbortController | undefined;
  let retry: number | undefined;
  function disconnect() {
    listening?.abort();
    listening = undefined;
    clearTimeout(retry);
  }
  async function listen(cursor: string) {
    if (!cursor || !enabled() || document.hidden) return;
    const task = listening = new AbortController();
    try {
      while (enabled() && !document.hidden && !task.signal.aborted) {
        const event = await workspaceRequest<{ cursor: string }>('watch', { cursor }, task.signal);
        if (task.signal.aborted) return;
        if (event.cursor !== cursor) {
          await refresh(false, true);
          return;
        }
      }
    } catch (reason) {
      if (task.signal.aborted) return;
      if ([401, 403].includes((reason as { status?: number })?.status || 0)) {
        clear();
        error.value = sharedError(reason);
      } else if (enabled() && !document.hidden) {
        // Reconnect from the last acknowledged cursor. No directory read on idle timeouts.
        retry = window.setTimeout(() => { void listen(cursor); }, 4000);
      }
    }
  }
  function clear() {
    loginRequired.value = false;
    sessions.value = []; unavailable.value = [];
    list.value = { me: '', spaces: [], computers: [] };
  }
  async function refresh(force = false, changed = false) {
    if (!enabled() || (job && !force)) return;
    disconnect();
    job?.abort();
    const task = job = new AbortController();
    loading.value = true;
    loginRequired.value = false;
    let receivedList = false;
    try {
      const current = await workspaceRequest<WorkspaceList>('list', {}, task.signal);
      if (task.signal.aborted) return;
      receivedList = true;
      list.value = current;
      const allowed = new Set(current.spaces.flatMap(s => s.grants.map(g => g.id)));
      sessions.value = sessions.value.filter(row => row.access.every(a => allowed.has(a.grantId)));
      error.value = '';
      const result = allowed.size ? await workspaceRequest<{ sessions: SharedSession[]; unavailable: string[] }>('sessions', {}, task.signal)
        : { sessions: [], unavailable: [] };
      if (task.signal.aborted) return;
      sessions.value = result.sessions;
      unavailable.value = result.unavailable;
      if (changed) revision.value++;
      if (current.cursor) void listen(current.cursor);
    } catch (reason) {
      if (task.signal.aborted) return;
      clear();
      // A first local delivery needs no account. Never treat a failed session read or an expired login as an empty directory.
      const failure = reason as { code?: string; status?: number } | null;
      loginRequired.value = !receivedList && failure?.status === 401 && failure.code === 'WORKSPACE_LOGIN_REQUIRED';
      error.value = sharedError(reason);
    } finally {
      if (job === task) { job = undefined; loaded.value = true; loading.value = false; }
    }
  }
  function visible() { if (document.hidden) disconnect(); else void refresh(false, true); }
  watch([enabled, accountId], ([active], _, cleanup) => {
    clear();
    loaded.value = false;
    error.value = '';
    if (!active) return;
    void refresh();
    document.addEventListener('visibilitychange', visible);
    cleanup(() => {
      job?.abort(); job = undefined; loading.value = false;
      disconnect();
      document.removeEventListener('visibilitychange', visible);
    });
  }, { immediate: true });
  onScopeDispose(() => { disconnect(); job?.abort(); });
  return { accountId, list, sessions, unavailable, byKey, byNative, loading, loaded, error, confirmedEmpty, refresh, revision };
}
