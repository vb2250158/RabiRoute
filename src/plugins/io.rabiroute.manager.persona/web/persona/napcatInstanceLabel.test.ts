import assert from 'node:assert/strict';
import test from 'node:test';
import { napcatInstanceLabel } from '../../../../../ribiwebgui/src/messageServices/model/napcatInstanceLabel';

const item = { gatewayId: 'local', instanceId: 'a', name: 'QQ 1' };
const saved = { id: 'a', botUserId: 123456, botNickname: 'Before' };

test('a shared instance list must match both route and instance', () => {
  const gatewayStatus = { napcatInstances: [
    { ...saved, routeId: 'other' },
    { ...saved, routeId: 'local', id: 'b' },
    { ...saved, routeId: 'local', botNickname: 'After' }
  ] };
  assert.equal(napcatInstanceLabel(item, { gatewayStatus }), '123456 / After');
});

test('the legacy route account is only valid on single-account routes', () => {
  const runtime = { gatewayStatus: { napcat: saved } };
  assert.equal(napcatInstanceLabel(item, runtime), 'QQ 1');
  assert.equal(napcatInstanceLabel({ ...item, acceptsLegacyInstance: true }, runtime), '123456 / Before');
});

test('offline labels use saved identity without carrying a nickname across accounts', () => {
  const runtime = { napcatInstances: [saved] };
  assert.equal(napcatInstanceLabel(item, runtime), '123456 / Before');
  assert.equal(napcatInstanceLabel(item, { ...runtime, gatewayStatus: {
    napcatInstances: [{ routeId: 'local', id: 'a', botUserId: '654321' }]
  } }), '654321');
  assert.equal(napcatInstanceLabel(item, {}), 'QQ 1');
});

test('old single-account displays reject another connection, ambiguous rows and an inherited nickname', () => {
  const single = { ...item, acceptsLegacyInstance: true };
  const configured = [saved];
  const current = { id: 'a', routeId: 'local', botUserId: 9876, botNickname: 'Before' };
  const legacy = { ...current, botNickname: 'New' };
  const label = (napcatInstances: typeof current[], napcat = legacy) =>
    napcatInstanceLabel(single, { napcatInstances: configured, gatewayStatus: { napcatInstances, napcat } });
  assert.equal(label([]), '9876 / New');
  assert.equal(label([current]), '9876');
  assert.equal(label([{ ...current, botNickname: 'Current' }]), '9876 / Current');
  assert.equal(label([current, current]), '123456 / Before');
  assert.equal(label([{ ...current, id: 'b' }]), '123456 / Before');
  assert.equal(label([], { ...legacy, routeId: 'other' }), '123456 / Before');
});
