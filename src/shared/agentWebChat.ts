export const WEB_CHAT_ADAPTER = 'WebChat';
export const WEB_CHAT_ATTACHMENT_COUNT = 8;
export const WEB_CHAT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const WEB_CHAT_ATTACHMENTS_MAX_BYTES = 25 * 1024 * 1024;
export const WEB_CHAT_REQUEST_MAX_BYTES = 36 * 1024 * 1024;

export type WebChatEnvelope = { deliveryId: string; text: string; attachments?: { name: string; size: number; kind: string }[] };

// Only the transport header identifies an outgoing message. Body text and timestamps are not keys.
export function webChatEnvelope(raw: string): WebChatEnvelope | undefined {
  if (!raw.startsWith('## 消息源\n') && !raw.startsWith('## 消息源\r\n')) return;
  const source = raw.replace(/\r\n/g, '\n');
  const divider = '\n\n## 消息内容\n';
  const end = source.indexOf(divider);
  if (end < 0) return;
  const header = source.slice(0, end);
  if (!/^- 消息端：WebChat$/m.test(header) || !/^- 会话类型：agent_session$/m.test(header)) return;
  const deliveryId = /^- 消息 ID：(webchat-[a-f0-9]{32})$/m.exec(header)?.[1];
  if (!deliveryId) return;
  const [text, ...blocks] = source.slice(end + divider.length).split(/\n\n(?=\[(?:相关上下文|WebChat 附件|回传参数)\](?:\n|$))/);
  const files = blocks.find(block => block.startsWith('[WebChat 附件]\n'));
  const attachments = files?.split('\n').slice(1).flatMap(line => {
    const match = /^- (.+) · (\d+) B · /.exec(line);
    return match ? [{ name: match[1], size: Number(match[2]), kind: 'file' }] : [];
  });
  return { deliveryId, text: text!.trimEnd(), ...(attachments?.length ? { attachments } : {}) };
}

export type WebChatAttachment = { name: string; contentBase64: string };

export function webChatHostCanReadUploads(agentBaseUrl?: string): boolean {
  if (!agentBaseUrl) return true;
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(agentBaseUrl).hostname); }
  catch { return false; }
}
