import { inject, provide, reactive, type InjectionKey } from 'vue';
import type { PersonaSessionAgent } from './agentSessionClient';
import { createWebChatOutbox } from './agentWebChatOutbox';

type Draft = { text: string; files: File[]; message: string };
const outbox: InjectionKey<ReturnType<typeof createWebChatOutbox>> = Symbol('agent-session-outbox');
const key: InjectionKey<Map<string, Draft>> = Symbol('agent-session-drafts');
const createDrafts = () => reactive(new Map<string, Draft>());

// A provider may be rebound, or the same local provider may switch to another source.
export function agentSessionDraftKey(
  entry: { node: { id: string }; sourceId?: string; agent: Pick<PersonaSessionAgent, 'key' | 'provider'> },
  threadId: string
) {
  return JSON.stringify([entry.node.id, entry.sourceId, entry.agent.key, entry.agent.provider, threadId]);
}

// Scoped to one role and source. Switching tabs disposes the session view and its subscriptions.
export function provideAgentSessionDrafts() {
  provide(key, createDrafts());
  provide(outbox, createWebChatOutbox());
}

export function useAgentSessionDrafts() {
  return inject(key, createDrafts, true);
}

export function useAgentSessionOutbox() {
  return inject(outbox, createWebChatOutbox, true);
}
