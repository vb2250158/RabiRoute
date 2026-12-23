import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as vue from 'vue';
import * as events from './mailEventRules';
import type { GatewayDefinition } from '../../../../ribiwebgui/src/types';

const account = 'test@example.invalid';
const route = { id: 'mail-a', messageServiceConnection: true, messageAdapters: ['email'],
  agentRoleId: 'reader', emailUsername: account } as GatewayDefinition & { emailUsername: string };
const owner = events.mailOwner([route], route.id, account)!;
const rule: events.MailRule = {
  id: 'mail-rule', name: 'Invoices', sourceRouteIds: [route.id],
  trigger: { type: 'message', routeKinds: ['endpoint_message'], regex: 'invoice' },
  action: { type: 'record_history' }
};

test('only a single, local, dedicated mailbox with an exact account can own these rules', () => {
  assert.equal(owner.roleId, 'reader');
  assert.equal(owner.primary, false);
  for (const overrides of [
    { id: 'other' }, { emailUsername: 'other@example.invalid' }, { messageAdapters: ['email', 'telegram'] },
    { messageAdapters: ['telegram'] }, { messageServiceConnection: false }, { roleConnection: true }, { agentRoleDeviceId: 'peer' }
  ]) assert.equal(events.mailOwner([{ ...route, ...overrides } as GatewayDefinition], route.id, account), undefined);
  assert.equal(events.mailOwner([route, route], route.id, account), undefined);
  assert.equal(events.mailOwner([{ ...route, agentRoleId: '' }], route.id, account)?.roleId, '');
});

test('filtering excludes other mailboxes, shared, ambiguous, non-mail and unrelated rules', () => {
  const result = events.mailRules({ roleId: 'reader', revision: '1', rules: [
    rule, { ...rule, id: 'other', sourceRouteIds: ['mail-b'] }, { ...rule, id: 'all', sourceRouteIds: [] },
    { ...rule, id: 'broad', trigger: { type: 'message', routeKinds: [] } },
    { ...rule, id: 'shared', sourceRouteIds: [route.id, 'mail-b'] },
    { ...rule, id: 'duplicate' }, { ...rule, id: 'duplicate', sourceRouteIds: ['mail-b'] },
    { ...rule, id: 'bad' }, { ...rule, id: 'valid' }
  ], warnings: [{ ruleId: 'bad' }] }, owner);
  assert.deepEqual(result?.rules.map(item => item.id), [rule.id, 'valid']);
  assert.ok(result?.partial);
  assert.equal(events.mailRules({ roleId: 'different', revision: '1', rules: [rule] }, owner), undefined);
});

test('new drafts pin one gateway, existing Agent targets stay intact and scripts stay relative', () => {
  const draft = events.mailDraft();
  draft.name = 'Review';
  draft.action = 'deliver_agent';
  assert.equal(events.mailRuleFields(draft, owner), undefined);
  const created = events.mailRuleFields(draft, { ...owner, primary: true });
  assert.ok(created && 'sourceRouteIds' in created);
  assert.deepEqual(created.sourceRouteIds, [route.id]);
  const previous: events.MailRule = { ...rule, action: { type: 'deliver_agent', target: { kind: 'recipient', recipientId: 'previous' } } };
  const fields = events.mailRuleFields(events.mailDraft(previous), owner, previous)!;
  assert.ok(!('target' in fields.action) && !('sourceRouteIds' in fields));
  draft.action = 'run_script';
  for (const scriptPath of ['../bad.py', 'C:/outside.cmd', '/outside.py', 'a.js', '']) {
    assert.ok(events.mailDraftError({ ...draft, scriptPath }));
  }
  draft.scriptPath = 'scripts/mail.py';
  assert.equal(events.mailDraftError(draft), '');
  assert.ok(events.mailDraftError({ ...draft, regex: '[' }));
});

// Compile the actual component with isolated, in-memory host ports. No HTTP,
// login, real script execution or message delivery is involved.
const filename = new URL('./messageEndpoints/MailEventRules.vue', import.meta.url);
const parsed = parse(readFileSync(filename, 'utf8'));
assert.deepEqual(parsed.errors, []);
const script = compileScript(parsed.descriptor, { id: 'mail-events' });
const template = compileTemplate({ id: 'mail-events', filename: filename.pathname,
  source: parsed.descriptor.template!.content, compilerOptions: { bindingMetadata: script.bindings } });
assert.deepEqual(template.errors, []);
const js = ts.transpileModule(script.content, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
} }).outputText;

function mount(roleId = 'reader') {
  let serial = 0;
  const requests: Array<{ url: string; method: string; body: string; key: string }> = [];
  const saved = { ...route, agentRoleId: roleId };
  const other = { ...rule, id: 'unrelated', sourceRouteIds: ['mail-b'] };
  const list = { roleId: 'reader', revision: '1', rules: [other, rule] };
  const state = { fail: '', live: saved, links: 0 };
  const roleRequest = async (url: string, init: RequestInit) => {
    if (url === '/gateways?summary=1&includeConfig=1') return { config: { gateways: [state.live] } };
    assert.ok(url.startsWith('/api/roles/reader/automation-rules'));
    if (!init.method) return structuredClone(list);
    const key = (init.headers as Record<string, string>)['idempotency-key']!;
    const body = JSON.parse(String(init.body));
    requests.push({ url, method: init.method, body: String(init.body), key });
    if (state.fail === 'timeout') throw new Error('timeout');
    if (state.fail === 'conflict') throw Object.assign(new Error('conflict'), { status: 412 });
    assert.equal(body.expectedRevision, list.revision);
    assert.ok(key);
    const id = body.rule?.id || url.split('/').at(-1);
    const index = list.rules.findIndex(item => item.id === id);
    if (init.method === 'POST') list.rules.push(body.rule);
    else if (init.method === 'PATCH') {
      const current = list.rules[index]!;
      list.rules[index] = { ...current, ...body.patch, trigger: { ...current.trigger, ...body.patch.trigger } };
    } else if (init.method === 'DELETE') list.rules.splice(index, 1);
    else throw new Error('Unexpected HTTP method');
    list.revision = String(Number(list.revision) + 1);
    return { roleId: 'reader', revision: list.revision, ruleId: id,
      deleted: init.method === 'DELETE', rule: list.rules.find(item => item.id === id) };
  };
  const gatewayStore = {
    gateways: [saved], isSavedGateway: () => true, isGatewayDirty: () => false,
    associateMessageEndpoint: async (id: string, target: string) => {
      assert.equal(id, route.id); assert.equal(target, 'reader'); state.links++; saved.agentRoleId = target;
    }
  };
  const roleStore = { loadCatalog: async () => {}, catalogFor: () => ({ items: [{ roleId: 'reader' }] }) };
  const ports: Record<string, object> = {
    vue, index: { useI18n: () => ({ t: (s: string) => s }) },
    gatewayStore: { useGatewayStore: () => gatewayStore }, roleStore: { useRoleStore: () => roleStore, roleRequest },
    mailEventRules: events, browserUuid: { browserUuid: () => String(++serial) }
  };
  const component = new Function('require', 'exports', js + '\nreturn exports.default;')(
    (path: string) => ports[path.split('/').at(-1)!], {});
  const scope = vue.effectScope();
  const props = vue.reactive({ routeId: route.id, account });
  const vm = scope.run(() => component.setup(props, { expose() {}, emit() {} }));
  return { vm, props, state, list, requests, stop: () => scope.stop() };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('manual association, item create, edit, enable, remove and readback preserve unrelated rules', async t => {
  const { vm, state, list, requests, stop } = mount('');
  t.after(stop);
  await settle();
  assert.equal(state.links, 0);
  assert.equal(vm.page.value, undefined);
  vm.chosenRole.value = 'reader';
  await vm.associate();
  assert.equal(state.links, 1);
  vm.edit();
  vm.draft.value.name = 'New';
  vm.save();
  await settle();
  assert.equal(vm.error.value, '');
  const created = vm.page.value.rules.find((item: events.MailRule) => item.name === 'New');
  assert.deepEqual(created.sourceRouteIds, [route.id]);
  assert.deepEqual(created.trigger.routeKinds, ['endpoint_message']);
  vm.edit(created);
  vm.draft.value.regex = 'receipt';
  vm.save();
  await settle();
  assert.equal(list.rules.at(-1)?.trigger.regex, 'receipt');
  await vm.change('PATCH', created.id, { enabled: false });
  assert.equal(list.rules.at(-1)?.enabled, false);
  await vm.change('DELETE', 'unrelated');
  await vm.change('DELETE', created.id);
  assert.deepEqual(requests.map(item => item.method), ['POST', 'PATCH', 'PATCH', 'DELETE']);
  assert.deepEqual(list.rules.map(item => item.id), ['unrelated', rule.id]);
});

test('uncertain writes use the same original request, conflicts and reassignments stop further edits', async t => {
  const { vm, state, requests, props, stop } = mount();
  t.after(stop);
  await settle();
  state.fail = 'timeout';
  await vm.change('PATCH', rule.id, { enabled: false });
  assert.ok(vm.pending.value);
  state.fail = '';
  await vm.submit(vm.pending.value);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(vm.pending.value, undefined);
  state.fail = 'conflict';
  await vm.change('DELETE', rule.id);
  assert.match(vm.error.value, /角色配置已更新/);
  assert.equal(vm.pending.value, undefined);
  state.live = { ...state.live, agentRoleId: 'other' };
  await vm.change('DELETE', rule.id);
  assert.match(vm.error.value, /关联角色已变化/);
  assert.equal(requests.length, 3);
  props.account = 'changed@example.invalid';
  await settle();
  assert.equal(vm.page.value, undefined);
});
