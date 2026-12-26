import { webChatEnvelope } from '@shared/agentWebChat';
import { agentMessageText, agentMessageTime } from '@shared/agentSessionMessages';
import { agentHistoryMessages, type AgentHistoryEvent, type AgentSessionMessage } from '../../../../../ribiwebgui/src/agentSessionHistory';
import type { ChatAttachment } from '../../../../../ribiwebgui/src/chatMarkdown';
import type { Outgoing, WebChatProgress } from './agentWebChatOutbox';

export type SessionQuestionReply = { question?: string; answer: string };
type WebMessage = AgentSessionMessage & { progress?: WebChatProgress; turn?: number; replies?: SessionQuestionReply[] };
type SessionRow = WebMessage & { updates?: WebMessage[]; running?: boolean };

// Only a complete native reply is a form. Keep examples, pasted code and incomplete records intact.
function codexQuestionReplies(text: string): SessionQuestionReply[] | undefined {
  const match = /^(?:## My request:\r?\n)?<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>\s*$/.exec(text);
  if (!match) return;
  let items: unknown;
  try { items = JSON.parse(match[1]!); }
  catch { return; }
  if (!Array.isArray(items) || !items.length) return;
  const replies: SessionQuestionReply[] = [];
  for (const item of items) {
    if (typeof item?.answer !== 'string' || !item.answer.trim()) return;
    if (item.question != null && typeof item.question !== 'string') return;
    replies.push({ question: item.question?.trim(), answer: item.answer });
  }
  return replies;
}

// Preserve the original timeline for receipts, unread checks and outgoing message anchors.
// Codex exposes visible messages in order. DSH can start another turn without a user row.
export function sessionProgressRows(messages: readonly WebMessage[], running: boolean): readonly SessionRow[] {
  if (!messages.some(message => message.commentary)) return messages;
  const rows: SessionRow[] = [];
  for (let index = 0; index < messages.length;) {
    const first = messages[index++]!;
    if (!first.commentary) {
      rows.push(first);
      continue;
    }
    const updates = [first];
    let answer: WebMessage | undefined;
    while (index < messages.length) {
      const next = messages[index]!;
      if (next.role !== 'assistant' || next.turn !== first.turn) break;
      index++;
      if (!next.commentary) {
        answer = next;
        break;
      }
      updates.push(next);
    }
    rows.push(answer ? { ...answer, updates } : { ...first, updates, running: running && index === messages.length });
  }
  return rows;
}
type Envelope = { deliveryId: string; text: string; attachments?: ChatAttachment[] };
type Insertion = { offset: number; body: Envelope };
type QueueEvent =
  | { sequence: number; type: 'start' | 'user' }
  | { sequence: number; type: 'end'; success: boolean; timeout: boolean; connectionRefused: boolean }
  | { sequence: number; type: 'splice'; target: string; start: number; count: number; length: number; time: string; items: Insertion[] };

export { webChatEnvelope } from '@shared/agentWebChat';

/** Keep queue offsets, turn boundaries and WebChat payloads only. Other inbox content stays private. */
export function dshWebChatEvents(page: Record<string, any>): QueueEvent[] {
  const events: QueueEvent[] = [];
  for (const row of page.records ?? []) {
    const event = row?.event, sequence = event?.seq, data = event?.data;
    if (!Number.isSafeInteger(sequence) || !data) continue;
    switch (event.type) {
      case 'turn/start': events.push({ sequence, type: 'start' }); break;
      case 'turn/end':
        events.push({ sequence, type: 'end', success: data.reason?.kind === 'completed',
          timeout: data.reason?.error?.message === 'Rabi binding check exceeded the foreground budget',
          connectionRefused: data.reason?.error?.code === 'TRANSPORT' && /\bECONNREFUSED\b/.test(data.reason.error.message) });
        break;
      case 'user/message':
        if (data.source?.kind === 'user') events.push({ sequence, type: 'user' });
        break;
      case 'agent/inbox/spliced': {
        const { target, start, removedCount: count = 0, inserted = [] } = data;
        if (typeof target !== 'string' || !Number.isSafeInteger(start) || start < 0 ||
          !Number.isSafeInteger(count) || count < 0 || !Array.isArray(inserted)) break;
        const items: Insertion[] = [];
        inserted.forEach((item, offset) => {
          if (item?.source?.kind !== 'user' || item.role !== 'user') return;
          const body = webChatEnvelope(agentMessageText(item.content));
          if (body) items.push({ offset, body });
        });
        events.push({ type: 'splice', sequence, target, start, count, length: inserted.length, items, time: agentMessageTime(event.time) });
        break;
      }
    }
  }
  return events;
}

// Polls normally repeat the same short tail. Compare just that page, including edits
// to the last record. Most fields are primitives; only attachments and queue items nest.
function sameRecord<T extends { sequence: number }>(before: T, after: T) {
  if (before === after) return true;
  if (before.sequence !== after.sequence) return false;
  const keys = Object.keys(after) as (keyof T)[];
  return keys.length === Object.keys(before).length && keys.every(key => {
    const a = before[key], b = after[key];
    return a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));
  });
}

export function mergeBySequence<T extends { sequence: number }>(previous: T[], incoming: T[], replace = false) {
  const offset = previous.length - incoming.length;
  // Revalidating a preview can reuse an identical page, but never preserve
  // deleted rows when the authoritative page shrinks or changes.
  if ((replace ? offset === 0 : offset >= 0) && incoming.every((event, index) => sameRecord(previous[offset + index]!, event))) return previous;
  if (replace) return incoming;
  const merged = new Map(previous.map(event => [event.sequence, event]));
  for (const event of incoming) merged.set(event.sequence, event);
  return [...merged.values()].sort((a, b) => a.sequence - b.sequence);
}

type Tracked = { row?: WebMessage; sequence: number; progress: WebChatProgress };
function trackQueue(events: readonly QueueEvent[], native: Map<number, Envelope>) {
  const tracked = new Map<string, Tracked>();
  // Sparse positions also work when the history window starts in the middle of a non-empty inbox.
  const queues = new Map<string, Map<number, string>>();
  const running = new Set<string>();
  const submitted = new Set<string>();
  let inTurn = false;
  for (const event of events) {
    if (event.type === 'start') {
      running.clear();
      submitted.clear();
      inTurn = true;
    } else if (event.type === 'splice') {
      const { target, start, count, length, items, time, sequence } = event;
      const next = new Map<number, string>();
      for (const [slot, id] of queues.get(target) ?? []) {
        if (slot < start) next.set(slot, id);
        else if (slot >= start + count) next.set(slot + length - count, id);
        else {
          const progress = tracked.get(id)!.progress;
          progress.state = inTurn ? 'processing' : 'accepted';
          progress.message = undefined;
          if (inTurn) running.add(id);
        }
      }
      for (const { offset, body } of items) {
        const id = body.deliveryId;
        next.set(start + offset, id);
        const prior = tracked.get(id);
        if (prior) {
          prior.progress.state = 'queued';
          prior.progress.message = undefined;
        }
        else {
          const progress: WebChatProgress = { deliveryId: id, state: 'queued' };
          tracked.set(id, { sequence, progress, row: { id, role: 'user', text: body.text, time, attachments: body.attachments, progress } });
        }
      }
      queues.set(target, next);
    } else if (event.type === 'user') {
      const body = native.get(event.sequence);
      if (!body || !inTurn) continue;
      const existing = tracked.get(body.deliveryId);
      if (existing) {
        existing.progress.state = 'processing';
        existing.progress.message = undefined;
      } else {
        // The original insertion can lie outside the latest page.
        tracked.set(body.deliveryId, { sequence: event.sequence, progress: { deliveryId: body.deliveryId, state: 'processing' } });
      }
      running.add(body.deliveryId);
      submitted.add(body.deliveryId);
    } else if (event.type === 'end') {
      for (const id of running) {
        const progress = tracked.get(id)?.progress;
        if (!progress) continue;
        if (progress.state === 'queued') {
          if (!event.success) {
            progress.state = 'paused';
            progress.message = event.timeout ? '会话绑定检查超时，消息已回到队列，无需重发。' : '处理已暂停，消息已回到队列，无需重发。';
          }
        } else {
          // A removal can also be a cancellation. A completed turn alone does not prove it processed this message.
          progress.state = !event.success ? 'interrupted' : submitted.has(id) ? 'finished' : 'accepted';
          if (!event.success) progress.message = event.connectionRefused
            ? 'Agent 已收到消息。连接被拒绝，本轮未生成回复。'
            : '本轮处理已中断，请查看会话进度。';
        }
      }
      running.clear();
      inTurn = false;
    }
  }
  return tracked;
}

export function webChatHistory(provider: string, events: AgentHistoryEvent[], queue: QueueEvent[], includeProgress = false) {
  const history: WebMessage[] = agentHistoryMessages(provider, events, includeProgress);
  const byId = new Map(events.map(event => [event.id, event]));
  const native = new Map<number, Envelope>();
  for (const message of history) {
    if (message.role !== 'user') continue;
    const body = webChatEnvelope(message.text);
    if (body) native.set(byId.get(message.id)!.sequence, body);
    else if (provider === 'codex') {
      const replies = codexQuestionReplies(message.text);
      if (replies) message.replies = replies;
    }
  }
  const tracked = trackQueue(queue, native);
  const confirmed = new Set<string>();
  const rows: { sequence: number; row: WebMessage }[] = [];
  for (const row of history) {
    const { sequence, turn } = byId.get(row.id)!;
    const body = native.get(sequence);
    if (!body) {
      rows.push({ sequence, row: includeProgress && turn !== undefined ? { ...row, turn } : row });
      continue;
    }
    const id = body.deliveryId;
    if (confirmed.has(id)) continue;
    confirmed.add(id);
    const item = tracked.get(id);
    rows.push({ sequence: item?.sequence ?? sequence, row: { ...row, id, text: body.text, time: item?.row?.time || row.time,
      attachments: body.attachments ?? row.attachments, progress: item?.progress ?? { deliveryId: id, state: 'accepted' } } });
  }
  const recorded = new Set(confirmed);
  for (const [id, item] of tracked) {
    if (item.row && !confirmed.has(id)) rows.push({ sequence: item.sequence, row: item.row });
    confirmed.add(id);
  }
  return { messages: rows.sort((a, b) => a.sequence - b.sequence).map(item => item.row), confirmed, recorded };
}

// Receipt changes should never require re-reading or parsing the session.
export function webChatTimeline(history: ReturnType<typeof webChatHistory>, outbox: readonly Outgoing[]) {
  if (!outbox.length) return history;
  const { confirmed } = history;
  const messages = [...history.messages];
  for (const row of outbox) {
    if (confirmed.has(row.deliveryId)) continue;
    // A newer reply may reach history before an earlier delivery. Keep the pending bubble in its original slot.
    const anchor = row.after ? messages.findIndex(message => message.id === row.after) : -1;
    messages.splice(anchor === -1 ? messages.length : anchor + 1, 0,
      { id: row.deliveryId, role: 'user', time: row.time, text: row.text, attachments: row.attachments, progress: row });
  }
  return { messages, confirmed };
}
