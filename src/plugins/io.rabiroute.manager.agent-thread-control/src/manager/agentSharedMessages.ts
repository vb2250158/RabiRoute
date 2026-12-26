import { agentMessageText, agentMessageTime, codexInstructionHeading, codexVisibleMessage } from '../../../../shared/agentSessionMessages.js';
import { webChatEnvelope } from '../../../../shared/agentWebChat.js';

type Item = Record<string, unknown>;
const object = (value: unknown): Item => value && typeof value === 'object' && !Array.isArray(value) ? value as Item : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
type Message = { id: string; role: 'user' | 'assistant'; text: string; time: string; deliveryId?: string; queued?: boolean };
type Entry = Message & { sequence: number; stream?: string };

// Only conversation text crosses the member boundary. Never forward tool inputs,
// task metadata, uploaded bytes, internal control blocks or an entire native page.
function publicUserText(raw: string) {
  const envelope = webChatEnvelope(raw);
  if (envelope) return { text: envelope.text, deliveryId: envelope.deliveryId };
  if (codexInstructionHeading(raw) || /^<(?:environment_context|permissions instructions|INSTRUCTIONS)>/.test(raw.trimStart())) return;
  if (raw.startsWith('## 消息源')) {
    const content = raw.replace(/\r\n/g, '\n').split('\n\n## 消息内容\n')[1];
    if (!content) return;
    return { text: content.split(/\n\n\[(?:相关上下文|回传参数|WebChat 附件)\]/)[0]!.trimEnd() };
  }
  return { text: raw };
}

export function sharedMessages(provider: string, page: Item) {
  const rows: Entry[] = [];
  function push(sequence: number, role: Message['role'], raw: string, time: unknown, stream?: string) {
    if (!Number.isSafeInteger(sequence)) return;
    const body = role === 'user' ? publicUserText(raw) : { text: raw };
    if (!body?.text.trim()) return;
    rows.push({ id: provider + ':' + sequence, role, time: agentMessageTime(time), sequence, stream, ...body });
  }
  let nextCursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
  if (provider === 'dsh') {
    const final = new Map<number, { text: string; time: unknown; seq: number }>();
    const queued = new Map<string, Map<number, Entry>>();
    const used = new Set<string>();
    const events = array(page.records).map(row => object(object(row).event)).filter(event => Number.isSafeInteger(event.seq))
      .sort((a, b) => Number(a.seq) - Number(b.seq));
    if (page.hasMore && events.length) nextCursor = String(events[0]!.seq);
    for (const event of events) {
      const data = object(event.data), seq = Number(event.seq), turn = Number(data.turn);
      if (event.type === 'user/message' && object(data.source).kind === 'user' && !data.interrupted) {
        const text = agentMessageText(data.content), body = webChatEnvelope(text);
        if (body) used.add(body.deliveryId);
        push(seq, 'user', text, event.time);
      } else if (event.type === 'assistant/message' && !data.interrupted && Number.isSafeInteger(turn)) {
        final.set(turn, { text: agentMessageText(object(data.message).content), time: event.time, seq });
      } else if (event.type === 'turn/end' && object(data.reason).kind === 'completed') {
        const last = final.get(turn);
        if (last) push(last.seq, 'assistant', last.text, last.time);
        final.delete(turn);
      } else if (event.type === 'agent/inbox/spliced' && typeof data.target === 'string') {
        const start = Number(data.start), removed = Number(data.removedCount ?? 0), inserted = array(data.inserted);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(removed)) continue;
        const pending = new Map<number, Entry>();
        for (const [slot, row] of queued.get(data.target) ?? []) {
          if (slot < start) pending.set(slot, row);
          else if (slot >= start + removed) pending.set(slot + inserted.length - removed, row);
        }
        inserted.forEach((value, index) => {
          const item = object(value);
          if (item.role !== 'user' || object(item.source).kind !== 'user') return;
          const body = webChatEnvelope(agentMessageText(item.content));
          if (body) pending.set(start + index, { id: 'dsh:' + seq + ':' + index, role: 'user', time: agentMessageTime(event.time),
            text: body.text, deliveryId: body.deliveryId, queued: true, sequence: seq });
        });
        queued.set(data.target, pending);
      }
    }
    for (const slots of queued.values()) for (const entry of slots.values()) if (!used.has(entry.deliveryId!)) rows.push(entry);
  } else {
    for (const value of array(page.entries)) {
      const row = object(value), record = object(row.record), sequence = Number(row.sequence);
      if (provider === 'codex') {
        const item = codexVisibleMessage(record);
        if (item) push(sequence, item.role, item.text, record.timestamp, String(record.type));
      } else if (record.type === 'message' && (record.role === 'user' || record.role === 'assistant')) {
        push(sequence, record.role, agentMessageText(record.content), record.timestamp);
      }
    }
  }
  let previous: Entry | undefined;
  const messages = rows.sort((a, b) => a.sequence - b.sequence).flatMap(row => {
    if (provider === 'codex' && previous && previous.stream !== row.stream && previous.role === row.role &&
        previous.text === row.text && previous.deliveryId === row.deliveryId) { previous = undefined; return []; }
    previous = row;
    const { sequence: _seq, stream: _stream, ...message } = row;
    return [message];
  });
  return { messages, nextCursor };
}
