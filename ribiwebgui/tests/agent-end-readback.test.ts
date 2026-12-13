import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentEndMachine } from '../src/agentAdapters/agentEndDirectory';
import type { AgentEndSetupRead } from '../src/agentAdapters/agentEndSetup';
import { applyLocalSetupReadback } from '../../src/plugins/io.rabiroute.manager.persona/web/agentEndReadback';

const agent = (provider: string) => ({ name: provider, agentId: `local:${provider}`, provider, enabled: true, bindable: true });
const host: AgentEndMachine = { instanceId: 'host', kind: 'host', local: true, connected: true, status: 'online', agents: [agent('copilotCli'), agent('dsh')] };
const checked: AgentEndSetupRead = { status: 'ready', hasPresence: true, installed: new Set(['dsh', 'unpublished']),
  agents: new Map([['copilotCli', { mcp: { state: 'ready' } }]]) };

test('MCP ready cannot revive an uninstalled client or add an unpublished provider after setup', () => {
  const updated = applyLocalSetupReadback(host, checked);
  assert.deepEqual(updated.agents, [host.agents[1]]);
  assert.equal(updated.setup, checked);
  assert.equal(host.agents.length, 2);
  assert.equal(host.setup, undefined);
});

test('a failed or legacy readback withdraws the local rows but does not touch another computer', () => {
  for (const status of ['unavailable', 'denied', 'timeout', 'failed'] as const) {
    const result = applyLocalSetupReadback(host, { status });
    assert.deepEqual(result.agents, []);
    assert.equal(result.setup?.status, status);
  }
  assert.deepEqual(applyLocalSetupReadback(host, { ...checked, hasPresence: false }).agents, []);
  for (const target of [{ ...host, ownerDeviceId: 'peer', local: false }, { ...host, kind: 'node' as const }]) {
    assert.equal(applyLocalSetupReadback(target, checked), target);
  }
});
