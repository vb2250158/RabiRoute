const cliConnections = {
  workbuddy: { provider: 'workbuddy-cli', endpoint: 'codebuddy://cn', name: 'WorkBuddy CLI' },
  codex: { provider: 'codex-cli', endpoint: 'codex://local', name: 'Codex CLI' },
};
const reference = /^cli:(workbuddy|codex):([^\x00-\x1f\x7f]{1,256})$/;

export function cliModelService(id) {
  if (typeof id !== 'string') return;
  const match = reference.exec(id);
  if (!match || !match[2].trim()) return;
  return { id, kind: 'llm', ...cliConnections[match[1]], model: match[2] };
}

export function localCliModelOptions(providers) {
  return providers.flatMap(cli => cli.ready ? cli.models.flatMap(model => {
    const row = cliModelService(`cli:${cli.id}:${model.id}`);
    return row ? [{ value: row.id, title: model.label, subtitle: cli.label }] : [];
  }) : []);
}
