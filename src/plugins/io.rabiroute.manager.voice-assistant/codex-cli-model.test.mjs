import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runCodexCliTurn } from './src/codex-cli-model.mjs';

test('voice Codex uses an ephemeral text-only CLI turn and attributes the selected model usage', async () => {
  const observed = [];
  const output = await runCodexCliTurn({
    model: 'fixture-model', prompt: 'test input', systemPrompt: 'fixture system prompt', signal: new AbortController().signal,
    locate: async provider => {
      assert.equal(provider, 'codex');
      return { executable: 'fixture executable', prefix: [] };
    },
    onText: value => observed.push(value),
    onUsage: value => observed.push(value),
    spawnProcess(executable, args, options) {
      assert.equal(executable, 'fixture executable');
      assert.deepEqual(args.slice(-3), ['--model', 'fixture-model', '-']);
      assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
      for (const value of ['--ephemeral', '--ignore-user-config', 'shell_tool', 'hooks', 'plugins', 'multi_agent', 'mcp_servers={}']) {
        assert.ok(args.includes(value), value);
      }
      assert.notEqual(options.cwd, process.cwd());
      assert.ok(!Object.keys(options.env).some(key => /TOKEN|API_KEY/i.test(key)));
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      const input = [];
      child.stdin.on('data', value => input.push(String(value)));
      child.stdin.on('end', () => {
        assert.equal(input.join(''), 'fixture system prompt\n\ntest input');
        child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'fixture answer' } }) + '\n');
        child.stdout.end(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 12, cached_input_tokens: 4, output_tokens: 3 } }));
        child.emit('close', 0);
      });
      return child;
    },
  });
  assert.equal(output, 'fixture answer');
  assert.deepEqual(observed, [
    { inputTokens: 12, outputTokens: 3, cachedTokens: 4, uncachedTokens: 8, measuredCacheInput: 12 },
    'fixture answer',
  ]);
});
