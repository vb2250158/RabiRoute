// Regional reference lists, checked 2026-12-16:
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
  video: ['MiniMax-H3', 'MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02'],
  tts: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
};

/** Display hints only. Neither the API origin nor a model ID establishes plan or account access. */
export function miniMaxReferenceModels(row) {
  const url = typeof row?.endpoint === 'string' && URL.parse(row.endpoint);
  if (!url || url.protocol !== 'https:' || url.username || url.password) return [];
  const region = regions.get(url.origin);
  if (!region) return [];
  const rows = Object.entries(models).flatMap(([kind, ids]) => ids.map(model => ({ kind, model })));
  if (region === 'cn') rows.push({ kind: 'llm', model: 'MiniMax-Internal-Model' });
  return rows;
}
