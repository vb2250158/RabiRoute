import { agentMessageText, agentMessageTime as timestamp, codexInstructionHeading, codexVisibleMessage } from '@shared/agentSessionMessages';

import { webAddress, chatImageData, type ChatAttachment } from './chatMarkdown';

function mediaAddress(value: unknown) {
  return typeof value === 'string' && (webAddress(value) || chatImageData(value)) ? value : undefined;
}

function visibleParts(content: unknown, files?: unknown) {
  const attachments: ChatAttachment[] = [];
  const text: unknown[] = [];
  for (const part of Array.isArray(content) ? content : []) {
    const item = object(part);
    if (!['input_image','image','image_url','input_file','file'].includes(item.type)) { text.push(part); continue; }
    const image = item.type.includes('image');
    const source = object(item.source);
    const url = item.image_url?.url ?? item.image_url ?? item.file_url ?? item.url ?? source.url ??
      (image && source.type === 'base64' ? 'data:' + source.media_type + ';base64,' + source.data : undefined);
    attachments.push({ kind: image ? 'image' : 'file', name: item.filename || item.name, url: mediaAddress(url) });
  }
  if (Array.isArray(files)) for (const file of files) {
    const item = object(file);
    const url = typeof file === 'string' ? file : item.url;
    attachments.push({ kind: item.kind || (typeof file === 'string' ? 'image' : 'file'), name: item.name || item.filename,
      mimeType: item.mimeType, url: mediaAddress(url) });
  }
  return { text: agentMessageText(Array.isArray(content) ? text : content), ...(attachments.length ? { attachments } : {}) };
}

export type SessionImage = { id?: string; mimeType: string };
export type AgentSessionMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: string;
  attachments?: ChatAttachment[];
  images?: SessionImage[];
  instructionHeading?: string;
  commentary?: boolean;
};
export type AgentHistoryEvent = AgentSessionMessage & {
  sequence: number;
  turn?: number;
  completed?: boolean;
  boundary?: boolean;
  stream?: string;
};
type JsonRecord = Record<string, any>;
function object(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
/** Retain public messages and DSH turn boundaries. Progress visibility is per conversation. */
export function agentHistoryEvents(provider: string, page: JsonRecord): AgentHistoryEvent[] {
  if (provider === 'codex') {
    return (page.entries ?? []).flatMap((entry: unknown) => {
      const row = object(entry), record = object(row.record);
      const sequence = Number(row.sequence);
      if (!Number.isSafeInteger(sequence)) return [];
      const payload = object(record.payload);
      const commentary = page.includesProgress === true && record.type === 'response_item' && payload.type === 'message'
        && payload.role === 'assistant' && payload.phase === 'commentary' && (payload.recipient == null || payload.recipient === 'all');
      const visible = commentary ? { role: 'assistant' as const, text: '' } : codexVisibleMessage(record);
      if (!visible) return [];
      const body = visibleParts(record.type === 'response_item' ? payload.content : visible.text, payload.images ?? payload.attachments);
      const images: SessionImage[] = Array.isArray(row.images) ? row.images.flatMap((image: unknown) => {
        const { id, mimeType } = object(image);
        return typeof mimeType === 'string' && mimeType.startsWith('image/')
          ? [{ mimeType, ...(typeof id === 'string' && id ? { id } : {}) }] : [];
      }) : [];
      if (!body.text.trim() && !body.attachments && !images.length) return [];
      return [{ id: `codex:${sequence}`, role:visible.role, ...body, sequence, stream: record.type, time: timestamp(record.timestamp),
        ...(images.length ? { images } : {}),
        ...(commentary && { commentary: true }) }];
    });
  }
  if (provider !== 'dsh') {
    const entries: unknown[] = Array.isArray(page.entries) ? page.entries : [];
    return entries.flatMap(entry => {
      const row = object(entry), record = object(row.record), sequence = Number(row.sequence);
      if (!Number.isSafeInteger(sequence) || record.type !== 'message' || !['user','assistant'].includes(record.role)) return [];
      const body = visibleParts(record.content, record.attachments);
      if (!body.text.trim() && !body.attachments) return [];
      return [{ id: `${provider}:${sequence}`, role: record.role, ...body, sequence, time: timestamp(record.timestamp) }];
    });
  }
  if (provider === 'dsh') {
    return (page.records ?? []).flatMap((entry: unknown) => {
      const event = object(object(entry).event), data = object(event.data);
      const sequence = Number(event.seq), time = timestamp(event.time);
      if (!Number.isSafeInteger(sequence)) return [];
      if (event.type === 'turn/end') return [{ id: `dsh:${sequence}`, role: 'assistant', text: '', time,
        sequence, turn: data.turn, boundary: true, completed: object(data.reason).kind === 'completed' }];
      const user = event.type === 'user/message';
      if (!user && event.type !== 'assistant/message') return [];
      const message = user ? data : object(data.message);
      if (user && object(message.source).kind !== 'user') return [];
      const body = visibleParts(message.content, message.attachments);
      if ((user && !body.text.trim() && !body.attachments) || data.interrupted) return [];
      return [{ id: `dsh:${sequence}`, role: user ? 'user' : 'assistant', ...body, time, sequence,
        ...(!user ? { turn: data.turn } : {}) }];
    });
  }
  return [];
}

export function agentHistoryMessages(provider: string, events: readonly AgentHistoryEvent[], includeProgress = false): AgentSessionMessage[] {
  const ordered = [...events].sort((left, right) => left.sequence - right.sequence);
  const completed = new Set(ordered.filter(event => event.boundary && event.completed).map(event => event.turn));
  const finalByTurn = new Map<number | undefined, string>();
  if (provider === 'dsh') {
    for (const event of ordered) {
      if (!event.boundary && event.role === 'assistant' && completed.has(event.turn)) finalByTurn.set(event.turn, event.id);
    }
  }
  const messages: AgentSessionMessage[] = [];
  let previousEvent: AgentHistoryEvent | undefined;
  for (const event of ordered) {
    if (event.boundary) continue;
    const commentary = event.commentary || (provider === 'dsh' && event.role === 'assistant' && finalByTurn.get(event.turn) !== event.id);
    if (commentary && !includeProgress) continue;
    if (!event.text.trim() && !event.attachments && !event.images) continue;
    const previous = messages.at(-1);
    // Codex records the same user/final message in both its event and response streams.
    if (provider === 'codex' && !commentary && !previous?.commentary && previousEvent?.stream !== event.stream && previous?.role === event.role && previous.text === event.text) {
      if (event.attachments && !previous.attachments) previous.attachments = event.attachments;
      if (event.images && !previous.images?.some(image => image.id)) previous.images = event.images;
      continue;
    }
    const instructionHeading = provider === 'codex' && event.role === 'user' ? codexInstructionHeading(event.text) : undefined;
    messages.push({ id: event.id, role: event.role, text: event.text, time: event.time, ...(commentary && { commentary: true }),
      ...(event.images ? { images: event.images } : {}),
      ...(event.attachments ? { attachments: event.attachments } : {}), ...(instructionHeading ? { instructionHeading } : {}) });
    previousEvent = event;
  }
  return messages;
}

export function agentHistoryNextCursor(provider: string, page: JsonRecord): string | null {
  if (provider !== 'dsh') return typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null;
  if (provider === 'dsh' && page.hasMore) {
    const sequences = (page.records ?? []).map((row: unknown) => object(object(row).event).seq).filter(Number.isSafeInteger);
    if (!sequences.length) throw new Error('历史分页未返回下一页位置。');
    return String(Math.min(...sequences));
  }
  return null;
}

type ReadAgentHistoryPage = (cursor: string | undefined, signal: AbortSignal) => Promise<JsonRecord>;
export type LoadOlderAgentHistory = (signal: AbortSignal) => Promise<AgentConversationPage>;
type AgentConversationPage = {
  events: AgentHistoryEvent[];
  older: LoadOlderAgentHistory | null;
  partial: boolean;
};

/** The conversation opens at the latest page even for native files read forwards. */
export async function latestAgentConversationPage(
  provider: string, read: ReadAgentHistoryPage, signal: AbortSignal
): Promise<AgentConversationPage> {
  const isPartial = (page: JsonRecord) => Boolean(page.warnings?.length || page.coverage?.partial);
  const next = (page: JsonRecord, cursor?: string) => {
    const position = agentHistoryNextCursor(provider, page);
    if (position !== null && position === cursor) throw new Error('历史分页位置未前进，请刷新后重试。');
    return position;
  };
  async function readBackwards(cursor: string | undefined, requestSignal: AbortSignal, first?: JsonRecord): Promise<AgentConversationPage> {
    const page = first ?? await read(cursor, requestSignal);
    const position = next(page, cursor);
    return { events: agentHistoryEvents(provider, page), partial: isPartial(page),
      older: position === null ? null : olderSignal => readBackwards(position, olderSignal) };
  }
  if (provider !== 'codex' && provider !== 'workbuddy') {
    return readBackwards(undefined, signal);
  }

  const first = await read(undefined, signal);
  if (first.direction === 'older') return readBackwards(undefined, signal, first);
  // Keep page positions so older pages can be read on demand without retaining the whole transcript.
  const positions: (string | undefined)[] = [];
  let cursor: string | undefined, latest: AgentHistoryEvent[] = [], partial = false;
  while (true) {
    signal.throwIfAborted();
    const page = cursor === undefined ? first : await read(cursor, signal);
    const events = agentHistoryEvents(provider, page);
    partial ||= isPartial(page);
    if (events.length) {
      positions.push(cursor);
      latest = events;
    }
    if (page.coverage?.pendingTail) break;
    const position = next(page, cursor);
    if (position === null) break;
    cursor = position;
  }
  const olderPage = (index: number): LoadOlderAgentHistory | null => index < 0 ? null : async requestSignal => {
    const page = await read(positions[index], requestSignal);
    return { events: agentHistoryEvents(provider, page), partial: isPartial(page), older: olderPage(index - 1) };
  };
  return { events: latest, partial, older: olderPage(positions.length - 2) };
}
