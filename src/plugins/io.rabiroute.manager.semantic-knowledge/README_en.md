English | [简体中文](README.md)

# Semantic knowledge search

An optional Manager plugin adds local Embedding retrieval to persona memory search. Configure the instance in the existing plugin settings.

```json
{
  "model": "bge-m3",
  "endpoint": "http://127.0.0.1:11434",
  "roleIds": ["example-role"],
  "minSimilarity": 0.55
}
```

Set `model` to a model installed in local Ollama. If omitted, the instance exposes only its status operation. If `roleIds` is omitted, the plugin includes the roles visible in the current knowledge catalog. Adjust the similarity threshold using evidence for your model and corpus. `GET /api/search/semantic-status` shows readiness, role coverage, and counts.

Set `queryPrefix` when the model documentation calls for a retrieval instruction. The prefix applies to query text only. The desktop profile includes `manager:semantic-knowledge` with the instance disabled by default.

Try a paraphrase with `/api/search?scope=knowledge&agent=example-role&q=…` and check the result and original record link. The first release indexes the newest 200 active memories per role, refreshes in the background, and rebuilds on Manager restart. Disable the instance to stop semantic retrieval. [Design and verification](../../../docs/semantic-knowledge-search_en.md)
