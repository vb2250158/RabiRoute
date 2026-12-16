import { createDshTurnTracker } from './dsh-turn-tracker.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hookSignal, withinHook } from './agent-hook-runtime.mjs';
import { hasConfiguredHookRoute, requestHook } from './manager-client.mjs';

// Cordis accepts Standard Schema directly, including for a Hook linked from the RabiRoute install.
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'rabi-dsh-context',
    validate(input) {
      const value = input?.hostExecutable;
      const hostExecutable = typeof value === 'string' ? value.trim() : '';
      if ((value !== undefined && typeof value !== 'string') || (hostExecutable && !path.isAbsolute(hostExecutable))) {
        return { issues: [{ path: ['hostExecutable'], message: 'hostExecutable must be an absolute path or empty.' }] };
      }
      return { value: { hostExecutable } };
    }
  }
};

function textContent(message) {
  // DSH messages may contain non-text blocks; only forward readable text.
  return (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function contextMessage(text) {
  // Mark injected context as plugin-originated so it is not submitted again.
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }],
    source: { kind: 'rabi-dsh-context', form: 'notice', summary: 'Rabi 角色上下文' } };
}

function sessionWorkingDirectory(ctx, session) {
  return ctx.get?.('workingDirectory')?.get(session) ?? session.header?.cwd;
}

/** Thin lifecycle adapter: all decisions and context remain owned by Manager. */
export function apply(ctx, config = {}, request = requestHook) {
  const sessionId = agent => agent.session?.id ?? agent.id;
  const nativeOwnsEvents = () => ctx.get?.('rabiAgentHooks')?.supportsCompanionTransport === true;
  const hostExecutable = config.hostExecutable?.trim();
  const hasConfiguredRoute = () => hasConfiguredHookRoute(hostExecutable);
  const requestManager = hostExecutable
    ? (input, options) => request(input, { ...options, hostExecutable })
    : request;
  const starts = new Map();
  const finals = new Map();
  const turns = new Map();
  const workSources = new Map();
  const shutdown = new AbortController();
  const sendHook = (input, options) => {
    const source = workSources.get(input.sessionId);
    const signal = hookSignal(options?.signal && options.signal !== shutdown.signal
      ? AbortSignal.any([shutdown.signal, options.signal]) : shutdown.signal);
    return withinHook(signal, () => requestManager(source && source.turnId === input.turnId
      ? { ...input, model: input.model ?? source.model, cwd: input.cwd ?? source.cwd }
      : input, { ...options, signal }));
  };
  ctx.effect?.(() => ctx.provide('rabiDshHookTransport', { hasConfiguredRoute, request: sendHook, delegatesProgress: true }));
  const trackTurn = createDshTurnTracker();
  ctx.effect?.(() => () => shutdown.abort());
  const invoke = async (agent, eventName, fields = {}, signal = shutdown.signal) => {
    // Every lifecycle decision is delegated to Manager; this adapter only
    // translates DSH event fields and keeps the host usable on failures.
    try {
      const result = await sendHook({ agentType: 'dsh', sessionId: sessionId(agent), eventName, turnId: turns.get(agent.id), ...fields }, { signal });
      return result ?? {};
    } catch (error) {
      console.warn('[rabi-dsh-context]', error instanceof Error ? error.message : String(error));
      return {};
    }
  };
  // Cache the start reason until DSH opens the first turn for this session.
  ctx.on('agent/created', ({ agent, source }) => { starts.set(agent.id, source); }, { global: true });
  ctx.on('session/event', (session, event) => {
    const owner = ctx.get?.('rabiAgentHooks');
    if (owner?.supportsAssistantProgress) return;
    if (!nativeOwnsEvents() && event.type === 'assistant/message' && !event.data.interrupted) {
      finals.set(session.id, { turn: event.data.turn, text: textContent(event.data.message) });
    }
    const message = trackTurn(session, event);
    if (!message || shutdown.signal.aborted) return;
    const input = { agentType: 'dsh', sessionId: session.id, eventName: 'AssistantProgress',
      turnId: String(event.data.turn), cwd: sessionWorkingDirectory(ctx, session), ...message };
    void sendHook(input, { signal: shutdown.signal }).then(result => {
      if (result?.completionDeliveries?.some(item => item.status === 'failed')) {
        console.warn('[rabi-dsh-context] Progress delivery failed; review the Manager receipt.');
      }
    }).catch(() => {
      if (!shutdown.signal.aborted) console.warn('[rabi-dsh-context] Progress delivery was not confirmed.');
    });
  }, { global: true });
  ctx.on('agent/pre-step', async ({ agent, messages, turn, modelSelection }, next) => {
    // Inject SessionStart and user-prompt context immediately before a turn.
    turns.set(agent.id, String(turn));
    const session = agent.session;
    workSources.set(session?.id ?? agent.id, { turnId: String(turn), model: modelSelection?.model,
      cwd: session && sessionWorkingDirectory(ctx, session) });
    const decision = await next();
    if (nativeOwnsEvents()) {
      starts.delete(agent.id);
      return decision;
    }
    if (decision.kind !== 'enter') return decision;
    const signal = hookSignal(shutdown.signal);
    const contexts = [];
    if (starts.has(agent.id)) {
      const source = starts.get(agent.id);
      starts.delete(agent.id);
      const data = await invoke(agent, 'SessionStart', { source }, signal);
      if (data.additionalContext) contexts.push(data.additionalContext);
    }
    const prompt = messages.filter(message => message.source?.kind !== 'rabi-dsh-context').map(textContent).filter(Boolean).join('\n');
    if (prompt) {
      const data = await invoke(agent, 'UserPromptSubmit', { prompt, turnId: String(turn) }, signal);
      if (data.additionalContext) contexts.push(data.additionalContext);
    }
    return { ...decision, messages: contexts.length ? [...decision.messages, contextMessage(contexts.join('\n'))] : decision.messages };
  }, { global: true });
  ctx.on('tools/pre-execute', async (exec, next) => {
    // Ask Manager for permission before a tool runs; a denial prevents next().
    if (!exec.agent || nativeOwnsEvents()) return next();
    const data = await invoke(exec.agent, 'PreToolUse', { toolName: exec.name, toolInput: exec.arguments, toolUseId: exec.callId });
    if (data.toolDecision?.permissionDecision === 'deny') return { kind: 'deny', reason: data.toolDecision.reason };
    if (data.additionalContext) exec.agent.inject(contextMessage(data.additionalContext));
    return next();
  }, { global: true });
  ctx.on('tools/post-execute', async (exec, result, next) => {
    // Give Manager the tool result and allow it to add follow-up context.
    if (exec.agent && !nativeOwnsEvents()) {
      const data = await invoke(exec.agent, 'PostToolUse', { toolName: exec.name, toolUseId: exec.callId, toolInput: exec.arguments, toolResponse: result });
      if (data.additionalContext) exec.agent.inject(contextMessage(data.additionalContext));
    }
    return next();
  }, { global: true });
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    // Close the lifecycle with the final assistant text, then release it.
    if (nativeOwnsEvents()) return;
    const final = finals.get(sessionId(agent));
    await invoke(agent, 'Stop', { turnId: String(turn), lastAssistantMessage: final?.turn === turn ? final.text : '' });
    finals.delete(sessionId(agent));
  }, { global: true });
  // Remove all per-session state when DSH disposes the agent.
  ctx.on('agent/disposed', ({ agent }) => {
    starts.delete(agent.id); finals.delete(sessionId(agent)); turns.delete(agent.id);
    workSources.delete(agent.session?.id ?? agent.id);
  }, { global: true });
}
