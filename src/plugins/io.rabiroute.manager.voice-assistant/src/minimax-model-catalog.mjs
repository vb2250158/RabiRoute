// Regional reference lists, checked 2027-01-03:
// https://platform.minimax.cn/docs/guides/models-intro
// https://platform.minimax.io/docs/guides/models-intro
// https://platform.minimax.io/docs/faq/models
// The official MCP client also uses api.minimaxi.com for mainland China:
// https://github.com/MiniMax-AI/MiniMax-MCP/blob/main/README.md
const regions = new Map([
  ['https://api.minimax.cn', 'cn'],
  ['https://api.minimaxi.com', 'cn'],
  ['https://api.minimax.io', 'global'],
]);

const models = {
  llm: ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash', 'MiniMax-M3', 'DeepSeek-Flash'],
  image: ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed', 'image-01', 'image-01-live'],
  // Text, first/last frame and multimodal reference are inputs to the same H3 model.
  video: ['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max', 'MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02'],
  tts: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
};

function isExplicitLocalMiniMaxConnection(row, url) {
  if (row?.provider !== 'compatible' || !url || !['http:', 'https:'].includes(url.protocol)) return false;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return false;
  const name = row.connectionName || row.name || '';
  return /^\s*MiniMax(?:\s+API)?\s*$/i.test(name) && /^MiniMax[-_]/i.test(String(row.model || ''));
}

/** Display hints only. Neither the API origin nor a model ID establishes plan or account access. */
export function miniMaxReferenceModels(row) {
  const url = typeof row?.endpoint === 'string' && URL.parse(row.endpoint);
  if (!url || url.username || url.password) return [];
  const region = regions.get(url.origin);
  const localProxy = isExplicitLocalMiniMaxConnection(row, url);
  if (!region && !localProxy) return [];
  // A named local proxy may aggregate multiple providers. These are only catalog hints.
  const rows = Object.entries(models).flatMap(([kind, ids]) => ids.map(model => ({ kind, model })));
  if (region === 'cn') rows.push({ kind: 'llm', model: 'MiniMax-Internal-Model' });
  return rows;
}
