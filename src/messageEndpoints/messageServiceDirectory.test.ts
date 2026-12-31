import assert from 'node:assert/strict';
import test from 'node:test';
import { createMessageServiceDirectory } from './messageServiceDirectory.js';

function fixture() {
  const selected = { id: 'selected', directory: 'store-a', adapters: ['napcat', 'wecom'] };
  const other = { id: 'other', directory: 'store-b', adapters: ['napcat', 'heartbeat', 'disabled', 'rolePanel', 'remoteAgent', 'wearable'] };
  const routes = [other, selected];
  const accounts = [{ id: 'one', name: 'Account one', botNickname: 'One' }, { id: 'two', name: 'Account two' }];
  const history: string[] = [];
  const reads = { adapters: [] as string[], accounts: [] as string[], directories: 0, history: 0 };
  const directory = createMessageServiceDirectory({
    routes: () => routes,
    adapters(route) { reads.adapters.push(route.id); return route.adapters; },
    napcatAccounts(route) { reads.accounts.push(route.id); return route === selected ? accounts : [{ id: 'single' }]; },
    directoryFor(route) { reads.directories++; return route.directory; },
    historyDirectories() { reads.history++; return history; }
  });
  return { selected, other, routes, accounts, history, reads, directory };
}

test('service listing preserves adapter and account order without opening history sources', () => {
  const { directory, reads } = fixture();
  assert.deepEqual(directory.instances().map(i => [i.gatewayId, i.adapter, i.instanceId, i.name, i.acceptsLegacyInstance]), [
    ['other', 'napcat', 'single', 'other', true],
    ['selected', 'napcat', 'one', 'One', false],
    ['selected', 'napcat', 'two', 'Account two', false],
    ['selected', 'wecom', undefined, 'selected', true]
  ]);
  assert.equal(reads.directories, 0);
  assert.equal(reads.history, 0);
});

test('an exact service lookup avoids unrelated account expansion and rechecks changed members', () => {
  const { directory, reads, selected, accounts, routes } = fixture();
  const target = { gatewayId: selected.id, adapter: 'napcat' };
  assert.equal(directory.instances({ ...target, adapter: 'wecom' })[0]!.adapter, 'wecom');
  assert.deepEqual(reads.accounts, []);
  assert.equal(directory.instances(target)[0]!.acceptsLegacyInstance, false);
  accounts.pop();
  assert.equal(directory.instances(target)[0]!.acceptsLegacyInstance, true);
  assert.deepEqual(reads.accounts, ['selected', 'selected']);
  assert.deepEqual(reads.adapters, ['selected', 'selected', 'selected']);
  routes.pop();
  assert.deepEqual(directory.instances(target), []);
  assert.deepEqual(directory.sources(target.gatewayId), []);
  assert.equal(reads.history, 0);
});

test('legacy ownership includes all peer directories and changes immediately without cache retention', () => {
  const { selected, other, history, directory } = fixture();
  assert.deepEqual(directory.sources(selected.id), [{ directory: selected.directory, ownsRoute: true }]);
  other.directory = './store-a';
  assert.deepEqual(directory.sources(selected.id), [{ directory: selected.directory, ownsRoute: false }]);
  other.directory = 'store-b';
  history.push('store-a', 'old', 'old');
  assert.deepEqual(directory.sources(selected.id), [
    { directory: selected.directory, ownsRoute: false }, { directory: 'old', ownsRoute: false }
  ]);
  history.length = 0;
  assert.equal(directory.sources(selected.id)[0]!.ownsRoute, true);
});

test('a failed history scope never confers legacy ownership on the selected service', () => {
  const directory = createMessageServiceDirectory({
    routes: () => [{ id: 'selected' }],
    adapters: () => ['wecom'],
    napcatAccounts: () => [],
    directoryFor: () => 'store',
    historyDirectories() { throw new Error('scope unavailable'); }
  });
  assert.equal(directory.instances().length, 1);
  assert.throws(() => directory.sources('selected'), /scope unavailable/);
});
