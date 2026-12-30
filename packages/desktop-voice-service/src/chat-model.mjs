import { createWorkBuddyModel } from './workbuddy-cli.mjs';
import {readLiveModelImage,snapshotModelContext} from './model-context.mjs';
import {compatibleUsage} from './model-usage.mjs';
import { arkTransport } from './ark-chat.mjs';
export { arkReasoningLevels } from './ark-chat.mjs';

/** Host model port for the shared assistant loop; no browser-owned keys. */
export function createChatModel({ endpoint, model, initialPrompts = [], resolveCredential, arkProtocol, reasoningEffort,
  fetcher = fetch, signal, timeoutMs = 60000, provider = 'compatible',workbuddyCli,initialHistory=[],onHistoryChange=()=>{},projectAssistantHistory,onUsage }) {
  if(provider==='workbuddy-cli') {
    if(endpoint!=='codebuddy://cn')throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
    return createWorkBuddyModel({model,initialPrompts,signal,cli:workbuddyCli,initialHistory,onHistoryChange,projectAssistantHistory,onUsage});
  }
  const ark = provider === 'volcengine' ? arkTransport(endpoint, arkProtocol, reasoningEffort) : undefined;
  const address = new URL(endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname);
  if (address.username || address.password || address.search || address.hash ||
      (address.protocol !== 'https:' && !(local && address.protocol === 'http:'))) throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
  if (typeof model !== 'string' || !model.trim()) throw Error('ASSISTANT_MODEL_REQUIRED');
  const lifetime = new AbortController();
  let history = snapshotModelContext(initialHistory), busy = false;
  return {
    async promptStreaming(input, { retainHistory = true, readCompanionImage, readToolImage } = {}) {
      if (busy) throw Error('ASSISTANT_MODEL_BUSY');
      busy = true;
      const requestSignal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
      async function transportIO(action) {
        if (!ark) return action();
        try { return await action(); }
        catch {
          // Network libraries may include the raw request headers in their error.
          requestSignal.throwIfAborted();
          throw Error('ASSISTANT_MODEL_PROVIDER_ERROR');
        }
      }
      let reader;
      try {
        requestSignal.throwIfAborted();
        const key = await resolveCredential(address.href);
        requestSignal.throwIfAborted();
        if (ark && (typeof key !== 'string' || !key.trim() || /[\r\n]/.test(key))) throw Error('ASSISTANT_MODEL_CREDENTIAL_REQUIRED');
        if ((ark || address.hostname === 'api.openai.com') && key?.startsWith('ck_')) throw Error('MODEL_CREDENTIAL_PROVIDER_MISMATCH');
        const frame = readLiveModelImage(readCompanionImage,readToolImage);
        const liveInput = frame ? [...input.slice(0, -1), { ...input.at(-1), content: [
          ...(ark && Array.isArray(input.at(-1).content) ? input.at(-1).content : [{ type: 'text', text: input.at(-1).content }]),
          { type: 'image_url', image_url: { url: 'data:' + frame.mimeType + ';base64,' + frame.data } }
        ] }] : input;
        const messages = [...initialPrompts, ...history, ...liveInput];
        const body = ark ? ark.body(model, messages, !!onUsage) : { model, messages, stream: true,
          ...(onUsage && address.hostname === 'api.openai.com' ? {stream_options:{include_usage:true}} : {}) };
        const response = await transportIO(() => fetcher(ark?.endpoint ?? address.href, {
          method: 'POST', redirect: 'error', signal: requestSignal,
          headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
          body: JSON.stringify(body),
        }));
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw Error('ASSISTANT_MODEL_HTTP_' + response.status);
        }
        if (!response.body) throw Error('ASSISTANT_MODEL_EMPTY');
        reader = response.body.getReader();
      } catch (error) { busy = false; throw error; }
      let pending = '', text = '', ended = false, cancelled = false, usage;
      const arkStream = ark?.stream();
      const decoder = new TextDecoder();
      const chunks = [];
      const finish = async (confirmed) => {
        if (ended) return;
        ended = true;
        requestSignal.removeEventListener('abort', abortRead);
        try {
          onUsage?.(compatibleUsage(arkStream?.usage ?? usage));
        } finally {
          try { await reader.cancel().catch(() => {}); } finally { reader.releaseLock(); busy = false; }
        }
        if (confirmed && retainHistory && !cancelled && !requestSignal.aborted) {
          const retained = ark ? ark.historyInput(input) : input;
          history=snapshotModelContext([...history,...retained,{role:'assistant',content:text}]);
          onHistoryChange(snapshotModelContext(history));
        }
      };
      const abortRead = () => { void finish(false).catch(() => {}); };
      if (ark) {
        requestSignal.addEventListener('abort', abortRead, { once: true });
        if (requestSignal.aborted) abortRead();
      }
      return {
        async read() {
          try {
            for (;;) {
              requestSignal.throwIfAborted();
              if (chunks.length) return { done: false, value: chunks.shift() };
              if (ended) return { done: true };
              if (arkStream?.complete) {
                if (!text.trim()) throw Error('ASSISTANT_MODEL_EMPTY');
                await finish(true);
                continue;
              }
              const separator = pending.search(/\r?\n\r?\n/);
              if (separator >= 0) {
                const frame = pending.slice(0, separator);
                pending = pending.slice(separator).replace(/^\r?\n\r?\n/, '');
                const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
                if (!data) continue;
                if (data === '[DONE]') {
                  if (arkStream) arkStream.done();
                  else await finish(true);
                  continue;
                }
                let value;
                try { value = JSON.parse(data); } catch { throw Error('ASSISTANT_MODEL_RESPONSE_INVALID'); }
                if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('ASSISTANT_MODEL_RESPONSE_INVALID');
                if (!arkStream && value.usage && !Array.isArray(value.usage)) usage=value.usage;
                if (!arkStream && value.error) throw Error('ASSISTANT_MODEL_PROVIDER_ERROR');
                const delta = arkStream
                  ? arkStream.accept(value, frame.match(/^event:\s*([^\r\n]+)/m)?.[1]?.trim(), text)
                  : value.choices?.[0]?.delta?.content;
                if (typeof delta === 'string' && delta) {
                  text += delta;
                  if (text.length > 128000) throw Error('ASSISTANT_MODEL_RESPONSE_LIMIT');
                  chunks.push(delta);
                }
                continue;
              }
              const next = await transportIO(() => reader.read());
              requestSignal.throwIfAborted();
              if (ended) return { done: true };
              if (next.done) throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
              pending += decoder.decode(next.value, { stream: true });
              if (pending.length > 256000) throw Error('ASSISTANT_MODEL_RESPONSE_LIMIT');
            }
          } catch (error) { await finish(false); throw error; }
        },
        cancel() { cancelled = true; return finish(false); },
      };
    },
    destroy() { lifetime.abort(); history = []; },
  };
}
