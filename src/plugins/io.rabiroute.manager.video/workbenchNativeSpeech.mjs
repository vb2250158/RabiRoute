import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ownedFile } from './workbenchArtifacts.mjs';
import { validateSpeechStep } from './workbenchGraph.mjs';
import { synthesizeTrack } from './workbenchSpeech.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function textForStep(node, attempt, locate) {
  if (!node.inputs?.length) return node.config.command.prompt.trim();
  const [file, extra] = attempt.inputEvidence;
  if (!file || extra || file.key !== node.inputs[0].artifactKey || !/\.(txt|json)$/i.test(file.path) || file.bytes > 256 * 1024)
    throw new Error('配音需要一份上游 TXT 或 JSON 文件。');
  const location = locate(file);
  const content = await fs.readFile(await ownedFile(location.root, location.path));
  if (content.length !== file.bytes || sha(content) !== file.sha256) throw new Error('上游配音数据已改变。');
  const text = new TextDecoder('utf-8', {fatal:true}).decode(content).trim();
  if (/\.json$/i.test(file.path) && !text.startsWith('{')) throw new Error('上游配音文件不是分段对象。');
  return text;
}

// Prepare inside the trusted output root. Do not create a nested directory through a junction.
async function target(root, relative) {
  let existing = root;
  while (!await fs.lstat(existing).catch(error => { if (error.code !== 'ENOENT') throw error; })) {
    const parent = path.dirname(existing);
    if (existing === parent) throw new Error('音频输出根不可用。');
    existing = parent;
  }
  if (path.relative(existing, await fs.realpath(existing))) throw new Error('音频输出根不能经过链接。');
  await fs.mkdir(root, { recursive:true });
  let directory = await fs.realpath(root);
  if (path.relative(root, directory)) throw new Error('音频输出根已改变。');
  const parts = relative.split('/');
  for (const name of parts.slice(0, -1)) {
    directory = path.join(directory, name);
    try { await fs.mkdir(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('音频输出目录包含链接或同名文件。');
  }
  const file = path.join(directory, parts.at(-1));
  const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('音频输出目标不是普通文件。');
  return file;
}

async function publish(root, files, attemptId, guard) {
  const writes = [], staged = [];
  try {
    for (const {path:relative, content} of files) {
      guard();
      const file = await target(root, relative), temp = file + '.' + randomUUID() + '.tmp';
      const handle = await fs.open(temp, 'wx');
      staged.push({temp, file});
      try { await handle.writeFile(content); } finally { await handle.close(); }
      writes.push({root:'output', path:relative, sha256:sha(content), attemptId});
    }
    // Timing is the last commit, and contains the digest of the matching WAV. A partial
    // pair never returns a successful receipt, including after cancellation or disk errors.
    for (const item of staged) {
      const verified = await ownedFile(root, path.relative(root, item.temp).split(path.sep).join('/'));
      if (path.relative(item.temp, verified)) throw new Error('音频暂存位置已改变。');
      guard();
      await fs.rename(item.temp, item.file);
      item.committed = true;
    }
    guard();
    return writes;
  } finally {
    await Promise.all(staged.filter(item => !item.committed).map(({temp}) => fs.unlink(temp).catch(() => {})));
  }
}

export async function executeSpeechStep(runtime, run, node, attempt, signal, locate, onProgress) {
  const speech = runtime.workbenchSpeech;
  if (!run.modelServicesAllowed || !speech) throw new Error('本机语音服务不可用。');
  validateSpeechStep(node);
  const {model, voice, speed, language = null, instructions = null, inputFormat} = node.config.command;
  const prompt = await textForStep(node, attempt, locate);
  if (!prompt || inputFormat === 'segments' && !prompt.startsWith('{')) throw new Error('没有收到可用的配音数据。');
  const rawId = model.slice('speech:tts:'.length);
  const guard = () => { signal.throwIfAborted(); speech.assertCurrent(); };
  guard();
  return speech.invokeOnComputeTarget('', async () => {
    guard();
    await speech.speechRuntimeControl.ensureReady(guard);
    guard();
    const models = await speech.speechControl.models(guard);
    const selected = models.find(m => m.id === rawId && m.capability === 'tts' && m.installed && m.enabled && m.available);
    if (!selected) throw new Error('所选本机语音模型未就绪，不自动换模型。');
    const scope = sha(JSON.stringify([run.projectId, run.canvasId, node.id, run.binding.roots.output]));
    const track = await synthesizeTrack({prompt, model:rawId, voice, speed, signal, onSegment: onProgress,
      // Share one bounded eviction pool across editions; the key still isolates every output scope.
      cacheDir:path.join(runtime.workbenchRuntimeRoot, 'speech-cache'),
      cacheScope:sha(JSON.stringify([scope, language, instructions, selected.model, selected.request, node.config.voiceRevision ?? ''])),
      async synthesize({input}) {
        guard();
        const request = {model:rawId, input, voice, speed, language, instructions, responseFormat:'wav',
          sampleRate:null, play:false, sessionId:run.id, routeId:null};
        const invoke = () => speech.speechControl.synthesize(request, guard, signal);
        const result = await (runtime.modelCallHistory?.track({source:'workbench', caller:node.title || node.id,
          reference:run.id, model, provider:'RabiSpeech', kind:'tts'}, invoke, {signal}) ?? invoke());
        guard();
        if (result.status !== 200) throw new Error(`本机语音服务未返回音频（${result.status}）。`);
        return result.body;
      },
    });
    const timing = {...track.timing, model:rawId, voice, speed, promptSha256:sha(prompt)};
    const relative = key => node.requirements.find(row => row.key === key).path;
    const writes = await publish(run.binding.roots.output, [
      {path:relative('audio'), content:track.wav},
      {path:relative('timing'), content:Buffer.from(JSON.stringify(timing) + '\n')},
    ], attempt.id, guard);
    return {completed:true, provider:'RabiSpeech', model:rawId, writes, segmentCount:timing.segments.length,
      durationSeconds:timing.durationSeconds, cacheHits:track.cacheHits};
  });
}
