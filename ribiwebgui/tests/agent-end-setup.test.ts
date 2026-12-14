import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentSetupLabel, installableAgentSetup, readAgentEndSetup } from '../src/agentAdapters/agentEndSetup';
import { peerManagerPath } from '../src/peerManagerTarget';

const signal = new AbortController().signal;

test('distinguishes evidence, approval, failure and unsupported setup without guessing', async () => {
  const result = await readAgentEndSetup(async input => {
    assert.equal(input, peerManagerPath('fixture-peer', '/api/agent-adapters/setup'));
    return Response.json({ code: 0, data: { agents: { codex: {
      hooks: { state: 'approval_required', canInstall: true }, mcp: { state: 'missing', canInstall: true }, quota: { state: 'unsupported' }
    }, invalid: { hooks: { state: 'invented-installation' } } } } });
  }, 'fixture-peer', {}, signal);
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  const codex = result.agents.get('codex');
  assert.equal(agentSetupLabel('hooks', codex?.hooks, result, 'online', true), '等待编辑器批准');
  assert.equal(agentSetupLabel('mcp', codex?.mcp, result, 'online', true), '未配置');
  assert.equal(agentSetupLabel('quota', codex?.quota, result, 'online', true), '未提供检查');
  assert.equal(agentSetupLabel('hooks', result.agents.get('invalid')?.hooks, result, 'online', true), '插件未返回检查结果');
  assert.equal(agentSetupLabel('hooks', codex?.hooks, result, 'offline', true), '电脑离线');
  assert.deepEqual(installableAgentSetup(codex), []);
});

test('only a verified local owner can offer setup; absent quota evidence is not a failure', async () => {
  const result = await readAgentEndSetup(async () => Response.json({ code: 0, data: { presenceVersion: 1, agents: {
    verified: { installed: true, mcp: { state: 'missing', canInstall: true }, quota: { state: 'unchecked' } },
    absent: { mcp: { state: 'missing', canInstall: true } }
  } } }), '', {}, signal);
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  const row = result.agents.get('verified');
  assert.deepEqual(installableAgentSetup(row), ['mcp']);
  assert.deepEqual(installableAgentSetup(result.agents.get('absent')), []);
  assert.equal(agentSetupLabel('quota', row?.quota, result, 'online', true), '未探测');
});

test('shows safe failure reasons only and never offers setup on an unreadable or disabled plugin', async () => {
  const result = await readAgentEndSetup(async () => Response.json({ code: 0, data: { agents: { dsh: {
    hooks: { state: 'failed', reason: 'not_loaded', canInstall: true },
    mcp: { state: 'failed', reason: '__proto__' }, quota: { state: 'failed', reason: 'authorization_required' }
  } } } }), '', {}, signal);
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  const row = result.agents.get('dsh');
  assert.equal(agentSetupLabel('hooks', { state: 'failed', reason: 'script_mismatch' }, result, 'online', true), '脚本版本不一致');
  assert.equal(agentSetupLabel('hooks', row?.hooks, result, 'online', true), '插件未加载');
  assert.equal(agentSetupLabel('mcp', row?.mcp, result, 'online', true), '检查失败');
  assert.equal(agentSetupLabel('quota', row?.quota, result, 'online', true), '需重新授权');
  assert.deepEqual(installableAgentSetup(row), []);
});

test('old Manager and rejected peer reads cannot look like missing capability configuration', async () => {
  for (const [code, status, label] of [[404, 'unavailable', '此电脑版本未提供检查'], [403, 'denied', '无权检查'], [503, 'failed', '检查失败']] as const) {
    const result = await readAgentEndSetup(async () => new Response('', { status: code }), '', {}, signal);
    assert.equal(result.status, status);
    assert.equal(agentSetupLabel('mcp', undefined, result, 'online', true), label);
    assert.deepEqual(installableAgentSetup(undefined), []);
  }
});
