import { setImmediate as yieldToLoop } from "node:timers/promises";

const kinds = new Set(["recent", "consolidated"]);
const maxEntriesPerRole = 200;
const batchSize = 16;
const refreshMs = 5_000;
const queryBudgetMs = 250;

function diagnostic(code, message) { return { code, message }; }
const warming = diagnostic("SEMANTIC_INDEX_WARMING", "The semantic index is refreshing from the original memory index.");
const capped = diagnostic("SEMANTIC_INDEX_LIMIT", "Only the newest 200 active memories for this role were indexed.");

function isNaturalQuery(query) {
  const q = query.q;
  return q && q.length <= 512 && query.sort === "relevance" && query.match !== "all"
    && (!query.kinds.length || query.kinds.some(kind => kinds.has(kind)))
    && !/^(?:linked:|[a-z\d]+(?:[.:/_-][a-z\d]+)+$|[a-f\d]{24,}$|\d+$)/i.test(q);
}

function memoryId(item) { return JSON.stringify([item.kind, item.id]); }
function memoryText(item) { return [item.title, item.focus, item.excerpt].filter(Boolean).join("\n").slice(0, 480); }
function qualityOrder(a, b) {
  return String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) || memoryId(a).localeCompare(memoryId(b));
}

function similarity(first, second) {
  let value = 0;
  for (let i = 0; i < first.length; i++) value += first[i] * second[i];
  return value;
}

function project(roleId, item, semanticRank) {
  return {
    source: "knowledge", kind: item.kind, agent: roleId, label: item.title, excerpt: item.excerpt,
    updatedAt: item.updatedAt, origin: { agent: roleId, kind: item.kind, recordId: item.id },
    detailUrl: item.detailUrl, handle: { detailUrl: item.detailUrl }, evidence: item.searchEvidence,
    ...(item.relatedItems?.length ? { relatedItems: item.relatedItems } : {}),
    searchText: [item.title, item.focus, item.excerpt].join("\n"), searchScore: 0, semanticRank,
  };
}

/** Owns a bounded, disposable projection of the published persona index. */
export function createMemorySearch({ owner, embedder, config }) {
  const controller = new AbortController();
  const snapshots = new Map();
  const queryVectors = new WeakMap();
  let timer, flight;
  let activeQueries = 0;
  let lastError;
  const selected = roleId => !config.roleIds || config.roleIds.has(roleId);
  const batch = (version, items = [], gaps = []) => ({ version, items, complete: !gaps.length, gaps });

  async function refresh(signal) {
    const roles = owner.roles().filter(role => selected(role.roleId));
    const directories = new Map(roles.map(role => [role.roleId, role.directory]));
    for (const [roleId, snapshot] of snapshots) {
      if (directories.get(roleId) !== snapshot.directory) snapshots.delete(roleId);
    }
    if (!roles.length) return;
    const digest = await embedder.digest(AbortSignal.any([signal, AbortSignal.timeout(2_000)]));
    let partial;
    for (const role of roles) {
      signal.throwIfAborted();
      try { await refreshRole(role, digest, signal); }
      catch (error) {
        signal.throwIfAborted();
        partial = error.code ?? "SEMANTIC_INDEX_REFRESH_FAILED";
      }
    }
    lastError = partial;
  }

  async function refreshRole({ roleId, directory }, digest, signal) {
    const index = owner.index(roleId, directory);
    if (!index?.ready) return;
    const previous = snapshots.get(roleId);
    const { version } = index.status();
    if (previous?.index === index && previous.version === version && previous.digest === digest) return;

    const roleSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    const view = index.candidates({ signal: roleSignal, deadlineAt: performance.now() + 250 });
    const eligible = view.items.filter(item => kinds.has(item.kind) && !item.archived && item.title && item.detailUrl).sort(qualityOrder);
    const records = new Map(), missing = [];
    for (const item of eligible.slice(0, maxEntriesPerRole)) {
      const id = memoryId(item), text = memoryText(item);
      const vector = previous?.digest === digest && previous.records.get(id)?.text === text ? previous.records.get(id).vector : undefined;
      const record = { item, text, vector };
      records.set(id, record);
      if (!vector) missing.push(record);
    }
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      await yieldToLoop(undefined, { signal: roleSignal });
      const pending = missing.slice(offset, offset + batchSize);
      const vectors = await embedder.encode(pending.map(record => record.text), digest, roleSignal);
      for (const [i, record] of pending.entries()) record.vector = vectors[i];
    }
    roleSignal.throwIfAborted();
    if (owner.index(roleId, directory) !== index || index.status().version !== view.version) return;
    snapshots.set(roleId, { index, directory, version: view.version, digest, records, capped: eligible.length > maxEntriesPerRole });
  }

  function refreshNow() {
    if (flight || controller.signal.aborted) return flight;
    if (timer) clearTimeout(timer);
    timer = undefined;
    flight = refresh(controller.signal).catch(error => {
      if (!controller.signal.aborted) lastError = error.code ?? "SEMANTIC_INDEX_REFRESH_FAILED";
    }).finally(() => {
      flight = undefined;
      if (!controller.signal.aborted) {
        timer = setTimeout(refreshNow, refreshMs);
        timer.unref();
      }
    });
    return flight;
  }

  function queryVector(query, { signal, deadlineAt }) {
    let result = queryVectors.get(query);
    if (result) return result;
    result = (async () => {
      if (activeQueries >= 2) throw Object.assign(new Error("Semantic search is busy."), { code: "SEMANTIC_SEARCH_BUSY" });
      activeQueries++;
      try {
        const timeout = Math.max(1, Math.min(queryBudgetMs, Math.floor(deadlineAt - performance.now())));
        const request = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(timeout)]);
        const digest = await embedder.digest(request);
        const [vector] = await embedder.encode([(config.queryPrefix ?? "") + query.q], digest, request);
        return { vector, digest };
      } finally { activeQueries--; }
    })();
    queryVectors.set(query, result);
    return result;
  }

  function lanes(roles) {
    return roles.filter(role => selected(role.roleId)).map(({ roleId, directory }) => ({
      key: `semantic-knowledge:${roleId}`, source: "knowledge", agent: roleId,
      async read(options) {
        const { query, signal, deadlineAt } = options;
        if (!isNaturalQuery(query)) return batch("semantic-skipped");
        const snapshot = snapshots.get(roleId);
        const index = owner.index(roleId, directory);
        const version = index?.status().version;
        if (!snapshot || !index?.ready || snapshot.index !== index || snapshot.directory !== directory || snapshot.version !== version) {
          return batch(`semantic-warming:${version ?? "cold"}`, [], [lastError ? diagnostic(lastError, "The local semantic index is unavailable.") : warming]);
        }
        const stamp = `semantic:${snapshot.digest}:${snapshot.version}`;
        const gaps = snapshot.capped ? [capped] : [];
        if (!snapshot.records.size) return batch(stamp, [], gaps);
        let queryEmbedding;
        try { queryEmbedding = await queryVector(query, options); }
        catch (error) {
          signal.throwIfAborted();
          return batch(stamp, [], [...gaps, diagnostic(error.name === "TimeoutError" ? "SEMANTIC_QUERY_TIMEOUT" : error.code ?? "SEMANTIC_QUERY_UNAVAILABLE", "Semantic retrieval could not encode the query.")]);
        }
        if (queryEmbedding.digest !== snapshot.digest) {
          return batch(stamp, [], [...gaps, warming]);
        }
        if (owner.index(roleId, directory) !== index || index.status().version !== version) return batch(stamp, [], [...gaps, warming]);

        const candidates = index.candidates({ query: query.q, mode: query.mode, match: query.match, signal, deadlineAt });
        const lexical = new Set(candidates.items.map(memoryId));
        const hits = [];
        for (const { item, vector } of snapshot.records.values()) {
          if (lexical.has(memoryId(item)) || (query.kinds.length && !query.kinds.includes(item.kind))) continue;
          const observed = Date.parse(item.searchEvidence?.observedAt ?? "") / 1000;
          if ((query.from !== undefined && !(observed >= query.from)) || (query.to !== undefined && !(observed <= query.to))) continue;
          if (vector.length !== queryEmbedding.vector.length) return batch(stamp, [], [...gaps, diagnostic("SEMANTIC_VECTOR_SHAPE_CHANGED", "The vector dimension no longer matches the index.")]);
          const score = similarity(vector, queryEmbedding.vector);
          if (score >= config.minSimilarity) hits.push({ item, score });
        }
        hits.sort((a, b) => b.score - a.score || qualityOrder(a.item, b.item));
        signal.throwIfAborted();
        return batch(stamp, hits.map(({ item }, i) => project(roleId, item, i + 1)), gaps);
      },
    }));
  }

  return {
    lanes, refreshNow,
    status() {
      const ready = owner.roles().flatMap(({ roleId, directory }) => {
        const snapshot = snapshots.get(roleId);
        return snapshot?.directory === directory && snapshot.index.status().version === snapshot.version ? [snapshot] : [];
      });
      return { model: config.model ?? null, readyRoles: ready.length,
        indexedMemories: ready.reduce((count, role) => count + role.records.size, 0),
        refreshing: Boolean(flight), lastError: lastError ?? null };
    },
    async close() {
      controller.abort();
      if (timer) clearTimeout(timer);
      await flight;
      snapshots.clear();
    },
  };
}
