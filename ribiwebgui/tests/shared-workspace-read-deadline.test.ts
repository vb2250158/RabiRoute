import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as Vue from 'vue';

const source = readFileSync(new URL('../src/agentSessions/state/sharedAgentWorkspaces.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(fetch: (url: string, init: RequestInit) => Promise<unknown>) {
  const api = {} as typeof import('../src/agentSessions/state/sharedAgentWorkspaces');
  const deadlines: AbortController[] = [];
  runInNewContext(outputText, {
    exports: api, document: new EventTarget(), clearTimeout, fetch, AbortController,
    AbortSignal: {
      any: (signals: AbortSignal[]) => AbortSignal.any(signals),
      timeout(ms: number) {
        assert.equal(ms, 55_000);
        const timer = new AbortController();
        deadlines.push(timer);
        return timer.signal;
      }
    },
    require: (name: string) => name === 'vue' ? { ...Vue, inject: () => null } : {}
  });
  return { api, deadlines };
}

test('a stalled list releases loading and permits a fresh read without confirming an empty workspace', async t => {
  let calls = 0;
  const { api, deadlines } = fixture(async (_, { signal }) => {
    if (++calls > 1) return Response.json({ code: 0, data: { me: 'new', spaces: [], computers: [] } });
    return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }));
  });
  const scope = Vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => api.useSharedDirectory(() => true))!;
  assert.equal(state.loading.value, true);
  deadlines[0].abort();
  await flush();
  assert.equal(state.loading.value, false);
  assert.ok(state.error.value);
  assert.equal(state.confirmedEmpty.value, false);
  assert.equal(calls, 1);
  await state.refresh(true);
  assert.equal(state.list.value.me, 'new');
  assert.equal(state.error.value, '');
  assert.equal(state.confirmedEmpty.value, true);
  assert.equal(calls, 2);
});

test('late read bodies cannot restore a switched selection and interrupted denials retain their HTTP status', async () => {
  const view = new AbortController();
  const { api, deadlines } = fixture(async (_, { body, signal }) => {
    const action = JSON.parse(String(body)).action;
    return { ok: action !== 'catalog', status: action === 'catalog' ? 403 : 200, async json() {
      if (action === 'read') view.abort(); else deadlines.at(-1)!.abort();
      assert.equal(signal?.aborted, true);
      if (action === 'catalog') throw signal!.reason;
      return { code: 0, data: { stale: true } };
    } };
  });
  await assert.rejects(api.workspaceRequest('read', {}, view.signal), { name: 'AbortError' });
  await assert.rejects(api.workspaceRequest('catalog'), { status: 403 });
  for (const action of ['watch', 'sessions', 'preview', 'receipt']) {
    await assert.rejects(api.workspaceRequest(action), { name: 'AbortError' });
  }
  assert.equal(deadlines.length, 6);
});

test('writes retain the original signal and are never retried by the read deadline', async () => {
  const owner = new AbortController();
  const calls: string[] = [];
  const { api, deadlines } = fixture(async (_, { body, signal }) => {
    calls.push(JSON.parse(String(body)).action);
    assert.equal(signal, owner.signal);
    throw new Error('transport interrupted');
  });
  const actions = ['send', 'join', 'add', 'invite', 'create', 'removeMember', 'removeSource', 'leave', 'delete', 'revokeInvite'];
  for (const action of actions) await assert.rejects(api.workspaceRequest(action, {}, owner.signal), /transport interrupted/);
  assert.deepEqual(calls, actions);
  assert.equal(deadlines.length, 0);
});
