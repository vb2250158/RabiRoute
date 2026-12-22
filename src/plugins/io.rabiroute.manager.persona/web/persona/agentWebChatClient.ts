import { webChatHostCanReadUploads, type WebChatAttachment } from '@shared/agentWebChat';
import { getTimeoutMs } from '../../../../../ribiwebgui/src/timeoutSettingsClient';
import type { PersonaSessionAgent } from './agentSessionClient';

export type WebChatTarget = { key: string; agent: PersonaSessionAgent; threadId: string };
export type WebChatIntent = { deliveryId: string; prompt: string; webChatAttachments: WebChatAttachment[] };
export type WebChatResult = { state: 'accepted' | 'failed' | 'uncertain' | 'retry'; message?: string; reason?: 'codexDesktopUnavailable' };
type WebChatCallerReceipt = {
  data?: { state?: string; deliveryId?: string; canSubmitSameIntent?: boolean; receipt?: { endpoint?: { sessionId?: string } } };
  message?: string;
  errorCode?: string;
  canSubmitSameIntent?: boolean;
};

export function canAttachToWebChat(agent: PersonaSessionAgent): boolean {
  return !agent.binding && !agent.manualHandoff && agent.acceptsImages !== false
    && agent.usesOwnerDirectory !== false && webChatHostCanReadUploads(agent.dshBaseUrl);
}

function encodeAttachment(file: File): Promise<WebChatAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, contentBase64: String(reader.result).split(',', 2)[1] ?? '' });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function webChatDeliveryId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `webchat-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

export async function createWebChatIntent(deliveryId: string, prompt: string, files: readonly File[]): Promise<WebChatIntent> {
  return { deliveryId, prompt: prompt.trim(), webChatAttachments: await Promise.all(files.map(encodeAttachment)) };
}

export function createAgentWebChatClient(request: typeof fetch) {
  const acceptedReceipt = (body: WebChatCallerReceipt, threadId: string) => body.data?.state === 'committed'
    && body.data.receipt?.endpoint?.sessionId === threadId;
  async function receipt(target: WebChatTarget, intent: Pick<WebChatIntent, 'deliveryId'>, mode: 'lookup' | 'reconcile' = 'reconcile'): Promise<WebChatResult> {
    try {
      const signal = AbortSignal.timeout(getTimeoutMs('agent.client.request', 30_000));
      const lookup = () => request(`/api/agent/deliveries/caller/${encodeURIComponent(intent.deliveryId)}`, { signal, cache: 'no-store' });
      const response = await lookup();
      const body = await response.json() as WebChatCallerReceipt;
      if (response.ok && acceptedReceipt(body, target.threadId)) return { state: 'accepted' };
      if (response.ok && body.data?.state === 'prepared' && body.data.canSubmitSameIntent === true
        || mode === 'reconcile' && response.status === 404 && body.errorCode === 'DELIVERY_NOT_RESERVED'
          && body.canSubmitSameIntent === true) return { state: 'retry' };

      // Resolve the original Manager ID from the authenticated caller lookup.
      // This endpoint checks native evidence without re-dispatching the message.
      const originalId = body.data?.deliveryId;
      if (mode === 'reconcile' && response.ok && body.data?.state === 'dispatching' && typeof originalId === 'string' && originalId) {
        const reconciled = await request(`/api/agent/deliveries/${encodeURIComponent(originalId)}/reconcile`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal
        });
        if (reconciled.ok) {
          const confirmed = await lookup();
          if (confirmed.ok && acceptedReceipt(await confirmed.json(), target.threadId)) return { state: 'accepted' };
        }
      }
      return { state: 'uncertain', message: body.message };
    } catch { return { state: 'uncertain' }; }
  }
  return {
    async send(target: WebChatTarget, intent: WebChatIntent): Promise<WebChatResult> {
      const { agent, threadId } = target;
      try {
        const response = await request('/api/agent/webchat', {
          signal: AbortSignal.timeout(getTimeoutMs('agent.client.send', 1_800_000)),
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...intent, threadId, agentAdapter: agent.provider,
            instanceBinding: agent.binding, dshBaseUrl: agent.dshBaseUrl })
        });
        const body = await response.json();
        const message = body.message ?? body.error?.message;
        if (response.ok && body.status === 'delivered' && body.delivery?.targetThreadId === threadId) return { state: 'accepted' };
        // The owner can prove that no prompt crossed the boundary even when the HTTP request failed.
        if (response.status === 503 && !body.uncertain && body.status === 'failed'
          && body.delivery?.targetThreadId === threadId && body.delivery.status === 'prepared' && body.delivery.retryable === true
          && body.error?.code === 'DELIVERY_NOT_SENT' && body.error.commitState === 'not_started' && body.error.retryable !== false) {
          const desktopUnavailable = agent.provider === 'codex' && /Codex Desktop (?:未就绪|IPC pipe is not present)/i.test(body.error.message);
          return desktopUnavailable ? { state: 'retry', reason: 'codexDesktopUnavailable' } : { state: 'retry', message };
        }
        if (agent.provider === 'workbuddy' && body.status === 'delivery_unconfirmed') {
          const checked = await receipt(target, intent);
          if (checked.state === 'accepted') return checked;
        }
        if (body.uncertain || body.status === 'delivered_tracking_failed' || body.status === 'delivered'
          || body.status === 'delivery_unconfirmed' || response.status >= 500 || response.status === 409 || response.status === 408) {
          return { state: 'uncertain', message };
        }
        if (body.delivery?.status === 'prepared') return { state: 'retry', message };
        return { state: response.ok ? 'uncertain' : 'failed', message };
      } catch { return { state: 'uncertain' }; }
    },
    receipt
  };
}
