import { reactive } from 'vue';
import { clearPreviewPrefix, readPreview, writePreview } from '../../../../../ribiwebgui/src/readPreviewCache';
import type { ChatAttachment } from '../../../../../ribiwebgui/src/chatMarkdown';
import { createAgentWebChatClient, createWebChatIntent, webChatDeliveryId, type WebChatResult, type WebChatTarget } from './agentWebChatClient';

export type SendState = WebChatResult['state'] | 'waiting' | 'sending' | 'checking' | 'queued' | 'processing' | 'paused' | 'interrupted' | 'finished';
export type WebChatProgress = { deliveryId: string; state: SendState; message?: string; reason?: WebChatResult['reason'] };
export type Outgoing = WebChatProgress & {
  text: string; time: string; after?: string; attachments: ChatAttachment[]; files?: File[];
};

type Client = ReturnType<typeof createAgentWebChatClient>;
const previewKey = (key: string) => ['agent-session-outbox', key];
const restorable = new Set(['waiting', 'sending', 'accepted', 'uncertain', 'checking', 'retry', 'failed']);

// A single draft may be longer than a preview entry. Store large snapshots in the same
// tab-scoped cache so expiration, sign-out and the shared memory limit still apply.
const partSize = 55_000;
function snapshot(key: string) {
  const address = previewKey(key);
  const value = readPreview<Outgoing[] | number>(address);
  if (typeof value !== 'number') return value;
  if (!Number.isInteger(value) || value < 1 || value > 12) return;
  let body = '';
  for (let i = 0; i < value; i++) {
    const part = readPreview<string>([...address, i]);
    if (typeof part !== 'string') return;
    body += part;
  }
  try { return JSON.parse(body) as Outgoing[]; } catch { return; }
}

function restore(key: string): Outgoing[] {
  const rows = snapshot(key);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    if (!row || !/^webchat-[0-9a-f]{32}$/.test(row.deliveryId) || typeof row.text !== 'string' ||
      typeof row.time !== 'string' || !Number.isFinite(Date.parse(row.time)) || !restorable.has(row.state) || !Array.isArray(row.attachments)) return [];
    // Restoring a view never dispatches a request. A lost response needs the original receipt.
    const state = row.state === 'sending' || row.state === 'checking' ? 'uncertain'
      : row.state === 'waiting' ? 'retry' : row.state;
    const attachments = row.attachments.flatMap(a => typeof a?.name === 'string' ? [{ name: a.name, kind: 'file' }] : []);
    const after = typeof row.after === 'string' ? row.after : undefined;
    const reason = state === 'retry' && row.reason === 'codexDesktopUnavailable' ? row.reason : undefined;
    return [{ deliveryId: row.deliveryId, text: row.text, time: row.time, after, state, attachments, reason }];
  });
}

export function createWebChatOutbox() {
  const boxes = reactive(new Map<string, Outgoing[]>());
  const lanes = new Map<string, Promise<void>>();
  const checked = new WeakMap<Outgoing, symbol>();
  function rows(key: string) {
    if (!boxes.has(key)) boxes.set(key, restore(key));
    return boxes.get(key)!;
  }
  function save(key: string) {
    // The shared per-tab preview is cleared with WebGUI credentials. Never persist uploads or server errors.
    const address = previewKey(key);
    const list = rows(key).map(({ deliveryId, text, time, after, state, attachments, reason }) =>
      ({ deliveryId, text, time, after, state, attachments, reason }));
    if (!list.length) { clearPreviewPrefix(address); return; }
    const body = JSON.stringify(list);
    if (body.length <= 2 * partSize) { writePreview(address, list); return; }
    clearPreviewPrefix(address);
    const count = Math.ceil(body.length / partSize);
    if (count > 12) return;
    for (let i = 0; i < count; i++) writePreview([...address, i], body.slice(i * partSize, (i + 1) * partSize));
    writePreview(address, count);
  }
  function remove(key: string, ids: ReadonlySet<string>) {
    const list = rows(key);
    const next = list.filter(row => !ids.has(row.deliveryId));
    if (next.length === list.length) return;
    boxes.set(key, next);
    // Removing a large delivery can shrink a multi-part preview back to a single entry.
    clearPreviewPrefix(previewKey(key));
    if (next.length) save(key);
  }
  // A queued delivery is already known to the Agent. Keep a local fallback until the native
  // user message is recorded, even if the next read after a tab reload is stale.
  function reconcile(key: string, history: { recorded: ReadonlySet<string>; confirmed: ReadonlySet<string> }) {
    remove(key, history.recorded);
    let changed = false;
    for (const item of rows(key)) {
      if (!history.confirmed.has(item.deliveryId) || item.state === 'accepted') continue;
      item.state = 'accepted';
      item.message = undefined;
      item.reason = undefined;
      item.files = undefined;
      changed = true;
    }
    if (changed) save(key);
  }
  function update(key: string, item: Outgoing, result: WebChatResult) {
    if (!rows(key).includes(item) || item.state === 'accepted') return;
    item.state = result.state;
    item.message = result.message;
    item.reason = result.reason;
    if (result.state === 'accepted') item.files = undefined;
    save(key);
  }
  function dispatch(target: WebChatTarget, item: Outgoing, client: Client) {
    const key = target.key;
    checked.delete(item);
    item.state = 'waiting';
    item.message = undefined;
    item.reason = undefined;
    save(key);
    // Reloading can reject the active fetch and wake the next job before the old page is gone.
    // Only stop work that has not issued a POST. In-flight delivery still needs its own receipt.
    const page = typeof window === 'undefined' ? undefined : window;
    let stopped = false;
    const stop = () => {
      stopped = true;
      update(key, item, { state: 'retry' });
    };
    page?.addEventListener?.('pagehide', stop, { once: true });
    const detach = () => page?.removeEventListener?.('pagehide', stop);
    // Serialize attachment reads and POSTs for this conversation only. The next draft is independent.
    const run = async () => {
      if (stopped || !rows(key).includes(item) || item.state !== 'waiting') return;
      item.state = 'sending';
      save(key);
      let intent;
      try { intent = await createWebChatIntent(item.deliveryId, item.text, item.files ?? []); }
      catch {
        if (!stopped) update(key, item, { state: 'failed', message: '无法读取附件。' });
        return;
      }
      if (stopped || !rows(key).includes(item) || item.state !== 'sending') return;
      detach();
      update(key, item, await client.send(target, intent));
    };
    // An aborted fetch can settle between two pagehide listeners. Start the next
    // POST in a new task so the outgoing document can cancel its waiting items.
    const previous = lanes.get(key);
    const ready = previous && page
      ? previous.then(() => new Promise<void>(resolve => setTimeout(resolve, 0)))
      : previous ?? Promise.resolve();
    const request = ready.then(run).catch(() => {
      update(key, item, { state: 'uncertain' });
    });
    lanes.set(key, request);
    void request.then(() => {
      detach();
      if (lanes.get(key) === request) lanes.delete(key);
    });
    return request;
  }
  function enqueue(target: WebChatTarget, text: string, files: File[], request: typeof fetch, after?: string) {
    const item = reactive<Outgoing>({ deliveryId: webChatDeliveryId(), text: text.trim(), files: [...files],
      attachments: files.map(({ name, size, type }) => ({ kind: 'file', name, size, mimeType: type })),
      time: new Date().toISOString(), after, state: 'waiting' });
    rows(target.key).push(item);
    return dispatch(target, item, createAgentWebChatClient(request));
  }
  async function act(target: WebChatTarget, deliveryId: string, request: typeof fetch) {
    const item = rows(target.key).find(row => row.deliveryId === deliveryId);
    if (!item) return;
    const client = createAgentWebChatClient(request);
    if (item.state === 'uncertain') {
      checked.set(item, Symbol());
      item.state = 'checking';
      update(target.key, item, await client.receipt(target, item));
    } else if ((item.state === 'retry' || item.state === 'failed') && (!item.attachments.length || item.files?.length === item.attachments.length)) {
      await dispatch(target, item, client);
    }
  }
  async function check(target: WebChatTarget, id: string, request: typeof fetch) {
    const item = rows(target.key).find(row => row.deliveryId === id);
    if (item?.state !== 'uncertain' || checked.has(item)) return;
    const lookup = Symbol();
    checked.set(item, lookup);
    const result = await createAgentWebChatClient(request).receipt(target, item, 'lookup');
    // A prepared receipt predating a manual check or a new attempt cannot authorize another retry.
    if (result.state === 'accepted' || result.state === 'retry' && checked.get(item) === lookup) update(target.key, item, result);
  }
  return { rows, enqueue, act, check, reconcile, remove };
}
