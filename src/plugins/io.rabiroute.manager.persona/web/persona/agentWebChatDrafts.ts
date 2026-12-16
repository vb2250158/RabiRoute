import { inject, provide, reactive, type InjectionKey } from 'vue';
import type { PersonaSessionAgent } from './agentSessionClient';
import type { WebChatIntent } from './agentWebChatClient';

type Draft = { text: string; files: File[]; busy: boolean; status: 'editing' | 'uncertain' | 'retry'; message: string; intent?: WebChatIntent };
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
}

export function useAgentSessionDrafts() {
  return inject(key, createDrafts, true);
}
