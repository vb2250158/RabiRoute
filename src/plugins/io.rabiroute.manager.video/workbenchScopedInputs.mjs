// Persist only the references needed by this selection. Resolve selected producers
// from their actual attempts when the dependent node becomes runnable.
import { isSpeechStep, producesWorkbenchText, TEXT_LIMIT_CHARS, AGENT_REPLY_ARTIFACT_KEY, includesAgentReplyArtifact, projectResourceRefs, matchesCollectedArtifact } from "./workbenchGraph.mjs";
export async function prepareScopedInputs(owner, run, canvas, access, history = new Map()) {
  const selected = new Set(run.selected);
  const nodes = new Map(run.snapshot.graph.nodes.map(node => [node.id, node]));
  const byCard = new Map(canvas.graph.nodes.map(node => [node.config.legacyCardId || node.id, node]));
  const links = new Map();
  for (const link of canvas.mediaLinks ?? []) {
    if (link.parameter !== undefined) continue;
    const sources = links.get(link.to) ?? [];
    sources.push(link.from);
    links.set(link.to, sources);
  }
  const scoped = Object.create(null);
  const externalIds = new Set();
  const targets = run.snapshot.graph.nodes.filter(node => selected.has(node.id));
  const needsMedia = targets.some(node => links.has(node.config.legacyCardId || node.id) || node.config.legacyCardId);
  const editor = needsMedia ? (await owner.projects.readMediaEditor(run.projectId, run.canvasId, access, canvas.revision)).value : undefined;
  const cards = new Map(editor?.items?.map(item => [item.id, item]));
  const drafts = new Map(editor?.drafts);
  const audio = new Map(editor?.audio);
  for (const target of targets) {
    const id = target.config.legacyCardId || target.id;
    const item = cards.get(id);
    if (target.kind === 'generate' && item) {
      run.outputBaselines ??= Object.create(null);
      run.outputBaselines[target.id] = {assetId:item.asset?.id, jobId:item.jobId};
    }
    const sources = [];
    const seen = new Set([id]);
    function visit(cardId, frozen = false) {
      if (seen.has(cardId)) return;
      seen.add(cardId);
      const node = byCard.get(cardId);
      if (!node) return;
      const item = cards.get(cardId);
      const kind = node.config.mediaKind || 'text';
      const source = { id:node.id, name:node.title || cardId, kind };
      if (!frozen && selected.has(node.id) && !(node.config.legacyCardId && node.kind === 'asset')) {
        source.current = true;
      } else if (kind === 'text') {
        if (item) for (const upstream of links.get(cardId) ?? []) visit(upstream, true);
        const manual = node.textPreview?.manual === true;
        source.text = manual ? node.config.text ?? node.textPreview.text : item?.text ?? node.config.text ?? node.textPreview?.text;
        if (manual) source.manual = true;
        else if (producesWorkbenchText(node)) externalIds.add(node.id);
      } else {
        source.assetId = item?.asset?.id;
        source.jobId = item?.jobId;
        if (node.kind === 'generate') externalIds.add(node.id);
        const recording = audio.get(cardId)?.__rabiAudio;
        if (kind === 'audio' && !source.assetId && typeof recording === 'string' && recording.length <= 24 * 1024 ** 2) {
          const prefix = /^data:audio\/(?:x-)?wav(?:e)?;base64,/i.exec(recording);
          if (prefix) source.draftAudio = recording.slice(prefix[0].length);
        }
      }
      sources.push(source);
    }
    for (const cardId of links.get(id) ?? []) visit(cardId);
    const listSource = target.config.itemList?.source;
    const externalList = listSource?.producerNodeId && !selected.has(listSource.producerNodeId) ? listSource : undefined;
    const externalArtifacts = (target.inputs || []).filter(input => input.producerNodeId && !selected.has(input.producerNodeId));
    if (externalList?.artifactKey) externalArtifacts.push(externalList);
    if (externalList) externalIds.add(externalList.producerNodeId);
    for (const input of externalArtifacts) externalIds.add(input.producerNodeId);
    if (!sources.length && !externalArtifacts.length && !externalList) continue;
    scoped[target.id] = { sources, externalArtifacts, ...(externalList ? { externalList } : {}) };
    if (target.kind === 'generate' && !target.config.itemList && typeof target.config.command?.prompt === 'string') {
      scoped[target.id].prompt = isSpeechStep(target) ? target.config.command.prompt
        : drafts.get(id)?.prompt ?? cards.get(id)?.text ?? target.config.command.prompt;
    }
  }
  if (externalIds.size) {
    if (!history.has("records")) {
      const records = [];
      let cursor;
      do {
        const page = await owner.list(run.projectId, run.canvasId, { limit:100, cursor });
        records.push(...page.runs);
        cursor = page.nextCursor;
      } while (cursor);
      history.set("records", records.sort((a,b) => b.createdAt.localeCompare(a.createdAt)));
    }
    const latest = new Map();
    for (const record of history.get("records")) {
      if (!history.has(record.id)) history.set(record.id, owner.readRecord(record.id).catch(error => {
        if (error.status !== 404 && error.status !== 409) throw error;
      }));
      const prior = await history.get(record.id);
      if (!prior) continue;
      if (prior.machineId !== run.machineId) continue;
      for (const id of externalIds) {
        const attempt = prior.attempts[id];
        if (attempt?.state !== 'succeeded') continue;
        const node = prior.snapshot.graph.nodes.find(candidate => candidate.id === id);
        latest.set(id, {node, attempt, roots:prior.binding.roots, baseline:prior.outputBaselines?.[id]});
        externalIds.delete(id);
      }
      if (!externalIds.size) break;
    }
    const currentArtifacts = new Map();
    for (const entry of Object.values(scoped)) {
      for (const source of entry.sources) {
        if (source.current) continue;
        const old = latest.get(source.id);
        if (!old) continue;
        // Manual edits after generation take precedence over execution history.
        if (source.kind === 'text' && !source.manual && typeof old.attempt.outputText === 'string' &&
            (source.text === undefined || source.text === old.node?.config.text)) source.text = old.attempt.outputText;
        if (old.attempt.jobId && ((!source.assetId && !source.jobId) ||
            (old.baseline && source.assetId === old.baseline.assetId && source.jobId === old.baseline.jobId))) {
          delete source.assetId;
          source.jobId = old.attempt.jobId;
        }
      }
      const producers = new Set(entry.externalArtifacts.map(input => input.producerNodeId));
      entry.artifacts = Object.fromEntries(await Promise.all([...producers].map(async producerId => {
        const old = latest.get(producerId);
        const current = nodes.get(producerId);
        const artifacts = (old?.attempt.artifacts ?? []).filter(row => {
          if (old.roots[row.root] !== run.binding.roots[row.root] || old.node?.kind !== current?.kind) return false;
          if (row.autoCollected) return matchesCollectedArtifact(current, old.node, row);
          if (row.key === AGENT_REPLY_ARTIFACT_KEY && row.root === 'canvas' && includesAgentReplyArtifact(old.node)) {
            return includesAgentReplyArtifact(current);
          }
          if (current.kind === 'asset') return current.config.ref?.root === row.root && current.config.ref.path === row.path;
          if (current.kind === 'resource') return projectResourceRefs(current).some(ref => ref.key === row.key && ref.root === row.root && ref.path === row.path);
          const declared = current.requirements?.find(requirement => requirement.key === row.key);
          const original = old.node.requirements?.find(requirement => requirement.key === row.key);
          return declared && original && declared.path === original.path && (declared.root || 'output') === (original.root || 'output');
        });
        const verified = artifacts.filter(row => !old.attempt.validation?.some(check => check.key === row.key && check.passed === false));
        const resolved = await Promise.all(verified.map(row => {
          if (!currentArtifacts.has(row.artifactId)) {
            const evidence = owner.scopedArtifactEvidence(run, producerId, row, access);
            currentArtifacts.set(row.artifactId, evidence);
          }
          return currentArtifacts.get(row.artifactId);
        }));
        const validation = old?.attempt.validation;
        return [producerId, { state:'succeeded', artifacts: resolved.filter(Boolean), ...(validation?.length && { validation }) }];
      })));
      if (entry.externalList) {
        const { producerNodeId, artifactKey } = entry.externalList;
        const old = latest.get(producerNodeId);
        if (old) entry.listSource = artifactKey ? entry.artifacts[producerNodeId] : {
          state: old.attempt.state, outputText: old.attempt.outputText,
        };
        delete entry.externalList;
      }
      delete entry.externalArtifacts;
    }
  }
  return scoped;
}

export function resolveScopedContent(node, entry, attempts) {
  if (!entry?.sources.length) return node;
  const config = { ...node.config };
  const text = [];
  const attachments = [...(config.attachments ?? [])];
  for (const source of entry.sources) {
    const attempt = source.current ? attempts[source.id] : undefined;
    const missing = () => new Error(`缺少来自 ${source.name} 的可用输入。`);
    if (source.current && attempt?.state !== 'succeeded') throw missing();
    if (source.kind === 'text') {
      const value = source.current ? attempt.outputText : source.text;
      if (typeof value !== 'string' || !value.trim()) throw missing();
      text.push(value.trim());
    } else {
      if (!config.apiModelId && !(config.textOutput && config.cli && source.kind === 'image')) throw new Error('所选执行端不支持此媒体附件。');
      const jobId = source.current ? attempt.jobId : source.jobId;
      if (!jobId && !source.assetId && !source.draftAudio) throw missing();
      attachments.push({ key:source.id, name:source.name, kind:source.kind, jobId, assetId:source.assetId, draftAudio:source.draftAudio });
    }
  }
  const context = text.join('\n\n');
  // 2026-12-05：上限从 24,000 提到 500,000，与 workbenchGraph.TEXT_LIMIT_CHARS 一致。
  // 原料 raw-*.jsonl 是 100 KB+，旧上限让「连线传上游产物」这条路根本走不通。
  if (context.length > TEXT_LIMIT_CHARS) throw new Error(`连入的文本超过 ${TEXT_LIMIT_CHARS.toLocaleString('en-US')} 字符，请缩短后运行。`);
  if (attachments.length) config.attachments = attachments;
  if (node.kind === 'generate' && entry.prompt !== undefined) {
    config.command = {...config.command, prompt:[context, entry.prompt].filter(Boolean).join('\n\n')};
  } else if (context) config.linkedMediaContext = context;
  return { ...node, config };
}
