import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentAdapterManifest } from '@shared/agentAdapterCapabilities';
import { hasManualChat, stateReportingScope } from '../../../../ribiwebgui/src/agentSessions/agentSessionSupport';
import { directoryAgent, type AgentNode } from '../../../../ribiwebgui/src/agentSessions/state/agentSessionClient';
import { canAttachToWebChat } from '../../../../ribiwebgui/src/agentSessions/state/agentWebChatClient';

const local: AgentNode = { id: 'here', name: 'Here', kind: 'local', online: true };
const manual: AgentAdapterManifest = {
  type: 'windsurf', label: 'Windsurf', maturity: 'experimental',
  transport: { protocol: 'manual', mode: 'open-or-copy' },
  capabilities: { agentServices: { listSessions: true, readMessageHistory: true } }
};

function agent(manifest: AgentAdapterManifest, node = local) {
  const target = directoryAgent(node, {
    sourceId: 'source', instanceId: 'instance', agentId: 'local:' + manifest.type,
    provider: manifest.type, computer: node.name, label: manifest.label, state: 'ready'
  }, [manifest]);
  assert.ok(target);
  return target;
}

test('session gateway receipts and manual handoffs are distinct from live execution', () => {
  const gateway: AgentAdapterManifest = {
    ...manual, type: 'example', transport: { protocol: 'http', mode: 'session-gateway' },
    capabilities: { sessionOperations: { observeDelivery: true } }
  };
  assert.equal(stateReportingScope(gateway), 'none');
  assert.equal(stateReportingScope({ ...gateway, agentStateReporting: true }), 'delivery');
  assert.equal(stateReportingScope({ ...manual, agentStateReporting: true }), 'handoff');
  assert.equal(stateReportingScope({ ...gateway, agentStateReporting: true,
    transport: { protocol: 'http', mode: 'events' } }), 'live');
});

test('copy requires an explicit handoff and readable original history without native sending', () => {
  assert.equal(hasManualChat(manual), true);
  assert.equal(agent(manual).manualHandoff, true);
  assert.equal(canAttachToWebChat(agent(manual)), false);
  assert.equal(hasManualChat({ ...manual, capabilities: { agentServices: { listSessions: true } } }), false);
  assert.equal(hasManualChat({ ...manual, transport: { protocol: 'manual', mode: 'open' } }), false);
  assert.equal(hasManualChat({ ...manual, capabilities: {
    agentServices: { ...manual.capabilities.agentServices, sendMessages: true }
  } }), false);
});

test('the local catalog does not grant its handoff to a peer', () => {
  const peer = agent(manual, { ...local, kind: 'peer', id: 'there', deviceId: 'remote' });
  assert.equal(peer.manualHandoff, undefined);
});

test('an original-session CLI must declare image attachments to receive them', () => {
  const text: AgentAdapterManifest = {
    ...manual, type: 'claudeCode', transport: { protocol: 'process', mode: 'claude-cli' },
    capabilities: { agentServices: { ...manual.capabilities.agentServices, sendMessages: true } }
  };
  assert.equal(agent(text).manualHandoff, undefined);
  assert.equal(canAttachToWebChat(agent(text)), false);
  const images = agent({ ...text, type: 'opencode', capabilities: {
    ...text.capabilities, managedTasks: { imageAttachments: true }
  } });
  assert.equal(canAttachToWebChat(images), true);
  assert.equal(canAttachToWebChat({ ...images, usesOwnerDirectory: false }), false);
  assert.equal(canAttachToWebChat({ ...images, binding: { agentId: 'test', instanceId: 'other' } }), false);
});
