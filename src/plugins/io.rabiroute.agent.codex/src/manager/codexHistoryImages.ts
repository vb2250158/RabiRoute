import { createHash } from 'node:crypto';
import { agentMessageText } from '../../../../shared/agentSessionMessages.js';

type Part = { type?: string; text?: unknown; image_url?: unknown; url?: unknown };
type RecordRow = { type?: string; timestamp?: string; payload?: {
  type?: string; role?: string; phase?: string; recipient?: string | null;
  content?: unknown; output?: unknown; message?: string; images?: unknown;
} };
export type HistoryImage = { id?: string; mimeType: string };
export type HistoryEntry = { sequence: number; record: unknown; images?: HistoryImage[] };
export const imageRecordBytes = 32 * 1024 * 1024;

// Only inline raster images belong to the transcript. Never open a file or fetch a
// URL mentioned by a user, a tool or a generated Markdown link.
function inlineImage(value: unknown) {
  if (typeof value !== 'string' || value.length > 16 * 1024 * 1024) return;
  const type = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,/i.exec(value);
  if (type && /^[a-z0-9+/]+={0,2}$/i.test(value.slice(type[0].length))) {
    return { mimeType: type[1]!.toLowerCase(), image: value };
  }
}

function imagePart(part: Part | null) {
  return part?.type === 'input_image' || part?.type === 'image' || part?.type === 'image_url';
}

function userText(text: string) {
  const template = text.trimStart();
  if (!template.startsWith('# Files mentioned by the user:')) return text;
  const request = /^## My request:\s*$/m.exec(template);
  if (!request) return text;
  const header = template.slice(0, request.index);
  const files = header.split(/^## /m).slice(1);
  // Mixed attachments still need their document names.
  if (!files.length || !files.every(file => /^Image attachment: true\s*$/m.test(file))) return text;
  return template.slice(request.index + request[0].length).trimStart();
}

/** Project before applying the byte budget. The raw view remains lossless. */
export function historyImages(value: unknown, progress: boolean, source: string, offset: number) {
  const row = value as RecordRow | null, item = row?.payload;
  if (!item) return;
  const event = row?.type === 'event_msg' && item.type === 'user_message';
  const response = row?.type === 'response_item';
  const tool = response && progress && (item.type === 'custom_tool_call_output' || item.type === 'function_call_output');
  const message = response && item.type === 'message' && (item.role === 'user' || (item.role === 'assistant'
    && (item.recipient == null || item.recipient === 'all') && (item.phase === 'final_answer' || progress && item.phase === 'commentary')));
  if (!event && !message && !tool) return;
  const content = tool ? item.output : item.content;
  const parts: Part[] = Array.isArray(content) ? content : [];
  const values: unknown[] = event && Array.isArray(item.images) ? item.images : parts.filter(imagePart).map(part => {
    const url = part.image_url ?? part.url;
    return typeof url === 'object' && url !== null && 'url' in url ? url.url : url;
  });
  if (!values.length) return;
  const data = values.map(inlineImage);
  if (tool && !data.some(Boolean)) return;
  const images = data.map((file, index): HistoryImage => {
    if (!file) return { mimeType: 'image/unknown' };
    const digest = createHash('sha256').update(source + ':' + offset + ':' + index + ':').update(file.image).digest('base64url');
    return { id: offset + '.' + index + '.' + digest, mimeType: file.mimeType };
  });
  const timestamp = row?.timestamp;
  if (event) {
    const text = userText(typeof item.message === 'string' ? item.message : '');
    return { images, data, record: { type: 'event_msg', timestamp, payload: { type: 'user_message', message: text } } };
  }
  const user = item.role === 'user' && !tool;
  const text = tool ? '' : agentMessageText(parts.filter((part, i) => {
    if (imagePart(part)) return false;
    if (!user || typeof part?.text !== 'string') return true;
    return !(imagePart(parts[i + 1]!) && /^<image(?:\s[^>]*)?>$/.test(part.text.trim())
      || imagePart(parts[i - 1]!) && part.text.trim() === '</image>');
  }));
  const record = { type: 'response_item', timestamp, payload: {
    type: 'message', role: user ? 'user' : 'assistant', phase: tool ? 'commentary' : item.phase,
    content: tool ? [] : [{ type: user ? 'input_text' : 'output_text', text: user ? userText(text) : text }]
  } };
  return { record, images, data };
}
