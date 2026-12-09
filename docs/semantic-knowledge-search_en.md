English | [简体中文](semantic-knowledge-search.md)

# Optional semantic knowledge search

## User behavior

The plugin adds semantic candidates to persona knowledge search in `/api/search`. Agents keep the existing search and source-reading workflow. Users edit and remove records through the existing persona tools, and the plugin refreshes derived vectors. Install the plugin, configure a local model, and optionally restrict it to selected roles. Disabling the plugin stops semantic retrieval.

The initial release uses titles, topics, and excerpts from recent and consolidated memories. Guides stored in memory participate. Skill documents, conversations, attachments, and live device state use their existing endpoints. Full Skill documents can be considered after validating the pilot, through the original Skill reader.

## Runtime boundaries

1. The Manager sets authenticated role and source scope. The plugin registers a `knowledge` reader through `contract.searchable` and uses the published knowledge index from `host.manager.persona@2`. The owner retains record identities, versions, and detail links. Vectors are rebuildable.
2. Background indexing encodes changed texts in small batches and reuses unchanged vectors. Each role has an entry limit. Complete role snapshots replace their predecessors atomically. A changed source version stops the old semantic snapshot from serving that role. Restart triggers an automatic rebuild.
3. Roles in one request share one query encoding. Explicit IDs, backlinks, browsing, chronological sorting, and `match=all` use the existing behavior. Semantic retrieval supplements memories the original text query missed. The Manager merges candidates and uses a bounded rank contribution. Evidence and record links come from the source.
4. `model` selects an Embedding model installed in local Ollama. The plugin checks the model digest through `/api/tags` around encoding. Query and document vectors use the same digest. Only loopback HTTP endpoints are accepted. Model failures, timeouts, cold indexes, and coverage limits are reported by the semantic reader while text search remains usable.

## Design review

| Case | Decision |
| --- | --- |
| Duplicate lexical and semantic hits | Exclude records admitted by the original knowledge query and retain their original links. |
| Role is removed, replaced, or updated | Bind the reader to the request role directory and source version. Recheck them before returning the batch. |
| Ollama tag is replaced | Verify digest and vector shape, then rebuild for the new digest. |
| Cold start and peak load | Refresh roles sequentially in small batches. Give query encoding a short budget and return text results independently. |
| Evidence quality | Use semantic rank for relevance. Preserve evidence state, time, and user confirmation from the owner. |

## Verification

Exercise paraphrases, exact lookups, role scope, deduplication, updates and deletions, model replacement, fallback, and disabling with isolated data. Compare top-ten recall and P95 latency on the same queries, and measure first indexing time and resident memory separately. Verify real-model performance and installed activation independently.
