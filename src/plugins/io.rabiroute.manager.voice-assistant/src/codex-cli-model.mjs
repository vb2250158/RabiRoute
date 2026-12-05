import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverLocalCli } from '../../io.rabiroute.manager.video/workbenchCli.mjs';
import { createWorkBuddyModel } from '../../../../packages/desktop-voice-service/src/workbuddy-cli.mjs';
import { compatibleUsage } from '../../../../packages/desktop-voice-service/src/model-usage.mjs';
import { readLiveModelImage } from '../../../../packages/desktop-voice-service/src/model-context.mjs';

const textOnlyArgs = [
  'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
  '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'plugins', '--disable', 'hooks',
  '--disable', 'multi_agent', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0', '-c', 'shell_environment_policy.inherit="none"',
];

export async function runCodexCliTurn({ model, prompt, systemPrompt, signal, onText, onUsage, readCompanionImage,readToolImage,
  locate = discoverLocalCli, spawnProcess = spawn }) {
  signal.throwIfAborted();
  const command = await locate('codex');
  if (!command) throw Error('CODEX_CLI_NOT_INSTALLED');
  const directory = await mkdtemp(join(tmpdir(), 'rabi-voice-codex-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|CODEX_HOME|HTTPS?_PROXY|NO_PROXY)$/i.test(key)));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  try {
    const frame = readLiveModelImage(readCompanionImage,readToolImage);
    const imagePath = join(directory, frame?.mimeType==='image/png'?'screen.png':'companion.jpg');
    if (frame) await writeFile(imagePath, frame.data, {mode:0o600,encoding:'base64'});
    const input = systemPrompt + '\n\n' + prompt;
    const events = await new Promise((resolve, reject) => {
      const image = frame && (readToolImage?.() || readCompanionImage?.()) ? ['--image', imagePath] : [];
      const child = spawnProcess(command.executable, [...command.prefix, ...textOnlyArgs, '--cd', directory, '--model', model, ...image, '-'], {
        cwd: directory, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal: deadline,
      });
      let text = '', failure;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (failure) return;
        if (text.length + chunk.length > 512000) {
          failure = Error('ASSISTANT_MODEL_RESPONSE_LIMIT');
          child.kill();
        } else text += chunk;
      });
      child.on('error', error => { failure ??= error; });
      child.stdin.on('error', error => { if (error.code !== 'EPIPE') failure ??= error; });
      child.on('close', code => failure || code !== 0
        ? reject(deadline.aborted ? deadline.reason : failure || Error('CODEX_CLI_TURN_FAILED'))
        : resolve(text));
      child.stdin.end(input);
    });
    let answer, usage, completed = false;
    for (const line of events.trim().split(/\r?\n/)) {
      const event = JSON.parse(line);
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      if (event.type === 'turn.completed') { completed = true; usage = event.usage; }
      if (event.type === 'turn.failed' || event.type === 'error') throw Error('CODEX_CLI_TURN_FAILED');
    }
    if (!completed || typeof answer !== 'string' || !answer.trim()) throw Error('ASSISTANT_MODEL_STREAM_INCOMPLETE');
    if (answer.length > 128000) throw Error('ASSISTANT_MODEL_RESPONSE_LIMIT');
    onUsage?.(compatibleUsage({ prompt_tokens: usage?.input_tokens, completion_tokens: usage?.output_tokens,
      prompt_tokens_details: { cached_tokens: usage?.cached_input_tokens } }));
    onText(answer);
    return answer;
  } finally {
    // This directory belongs to the one ephemeral turn.
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export function createCodexCliModel(options) {
  return createWorkBuddyModel({ ...options, runner: runCodexCliTurn });
}
