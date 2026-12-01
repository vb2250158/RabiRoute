import { relationKey, type RelatedItem } from "./shared/knowledgeRelations.js";
import type { SearchEvidence } from './shared/searchEvidence.js';
import { searchTerms, textMatches } from './manager/searchText.js';
import type { ConsolidatedMemoryItem, PlanItem, RecentMemoryItem } from "./roleKnowledge.js";

export type KnowledgeKind = "plan" | "recent" | "consolidated";
export type KnowledgeRecord = PlanItem | RecentMemoryItem | ConsolidatedMemoryItem;
export type KnowledgeChange = { kind: KnowledgeKind; item: KnowledgeRecord };
export type KnowledgeSummary = {
  id: string; kind: KnowledgeKind; title: string; focus: string; keywords: string[];
  status?: string; archived: boolean; updatedAt: string; viewedAt?: string;
  revision?: string; excerpt: string; detailUrl: string;
  relatedItems?: RelatedItem[];
  sameRoleReferenceCount?: number;
  searchEvidence?: SearchEvidence;
};
type Entry = { identityKey: string; linkKeys: string[]; summary: KnowledgeSummary; terms: string[]; text: string; contentKey: string };
export type KnowledgeSearchOptions = {
  query: string; mode?: "keywords" | "fulltext"; kind?: KnowledgeKind;
  archived?: boolean; limit?: number; cursor?: string;
};

export const normalizeKnowledgeSearchText = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
const normalize = normalizeKnowledgeSearchText;
export const knowledgeReference = (kind: KnowledgeKind, id: string) => JSON.stringify([kind, id]);
const ignoredSearchFields = new Set(["viewedAt", "recalledAt", "storageRevision", "storageMutationRequestId"]);
function collectText(value: unknown, result: string[] = []): string[] {
  if (typeof value === "string") result.push(value);
  else if (Array.isArray(value)) for (const item of value) collectText(item, result);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) if (!ignoredSearchFields.has(key)) collectText(item, result);
  }
  return result;
}

export function knowledgeSearchRecordText(value: unknown): string {
  return normalize(collectText(value).join("\n"));
}

/** Derived, memory-only index. Its owner applies a batch synchronously, without yielding between entries. */
export class RoleKnowledgeSearchIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly keywords = new Map<string, Set<string>>();
  private readonly incomingLinks = new Map<string, Set<string>>();
  private generation = 0;
  private indexedUpdates = 0;
  private queries = 0;
  private lastCandidates = 0;
  ready = false;

  constructor(readonly roleId: string, initialVersion = 0) { this.generation = initialVersion; }

  upsert({ kind, item }: KnowledgeChange): void {
    const ref = knowledgeReference(kind, item.id);
    const old = this.entries.get(ref);
    const plan = kind === "plan" ? item as PlanItem : undefined;
    const memory = kind !== "plan" ? item as RecentMemoryItem : undefined;
    const text = knowledgeSearchRecordText(item);
    const terms = [...new Set([item.id, item.title, ...item.keywords].map(normalize).filter(Boolean))];
    const contentKey = JSON.stringify([terms, text]);
    const summary: KnowledgeSummary = {
      id: item.id, kind, title: item.title, focus: item.focus, keywords: [...item.keywords],
      status: plan?.status, archived: plan ? plan.archiveStatus === "已归档" : Boolean(memory?.consolidatedAt),
      updatedAt: item.updatedAt, viewedAt: memory?.viewedAt, revision: item.storageRevision,
      excerpt: (memory?.content ?? plan?.nextAction ?? plan?.currentStep ?? plan?.focus ?? "").slice(0, 160),
      detailUrl: kind === "recent" && memory?.consolidatedAt
        ? `/api/roles/${encodeURIComponent(this.roleId)}/memory?kind=archived&limit=10&query=${encodeURIComponent(item.id)}`
        : `/api/roles/${encodeURIComponent(this.roleId)}/${kind === "plan" ? "plans" : `memory/${kind}`}/${encodeURIComponent(item.id)}`
    };
    if (item.relatedItems?.length) summary.relatedItems = structuredClone(item.relatedItems);
    if (item.searchEvidence) summary.searchEvidence = structuredClone(item.searchEvidence);
    if (old?.contentKey === contentKey && JSON.stringify(old.summary) === JSON.stringify(summary)) return;
    if (!old || JSON.stringify(old.terms) !== JSON.stringify(terms)) {
      this.removeTerms(ref, old);
      for (const term of terms) {
        let ids = this.keywords.get(term);
        if (!ids) this.keywords.set(term, ids = new Set());
        ids.add(ref);
      }
      this.indexedUpdates += 1;
    }
    this.removeLinks(ref, old);
    const linkKeys = (item.relatedItems ?? []).map(relationKey);
    for (const key of linkKeys) {
      const sources = this.incomingLinks.get(key) ?? new Set<string>();
      sources.add(ref);
      this.incomingLinks.set(key, sources);
    }
    const identityKey = relationKey({ source: "knowledge", origin: { agent: this.roleId, kind, recordId: item.id } });
    this.entries.set(ref, { identityKey, linkKeys, summary, terms, text, contentKey });
    this.generation += 1;
  }

  private removeTerms(ref: string, entry?: Entry): void {
    for (const term of entry?.terms ?? []) {
      const ids = this.keywords.get(term);
      ids?.delete(ref);
      if (!ids?.size) this.keywords.delete(term);
    }
  }

  private removeLinks(ref: string, entry?: Entry): void {
    for (const key of entry?.linkKeys ?? []) {
      const sources = this.incomingLinks.get(key);
      sources?.delete(ref);
      if (!sources?.size) this.incomingLinks.delete(key);
    }
  }

  remove(ref: string): void {
    const old = this.entries.get(ref);
    if (!old) return;
    this.removeTerms(ref, old);
    this.removeLinks(ref, old);
    this.entries.delete(ref);
    this.generation += 1;
  }

  references(): string[] { return [...this.entries.keys()]; }

  /** Read the existing published index without changing the legacy search contract. */
  candidates(options: { query?: string; mode?: "keywords" | "fulltext"; match?: "any" | "all"; signal?: AbortSignal; deadlineAt?: number }) {
    if (!this.ready) throw new Error("KNOWLEDGE_INDEX_WARMING");
    const terms = searchTerms(options.query ?? "");
    const items: (KnowledgeSummary & { searchText: string })[] = [];
    // An explicit backlink lookup touches only referencing records.
    const incoming = /^linked:(sha256:[a-f0-9]{64})$/.exec(options.query ?? "");
    const candidates = incoming
      ? [...(this.incomingLinks.get(incoming[1]) ?? [])].map(ref => this.entries.get(ref)!)
      : this.entries.values();
    for (const entry of candidates) {
      options.signal?.throwIfAborted();
      if (options.deadlineAt !== undefined && performance.now() >= options.deadlineAt) {
        throw Object.assign(new Error("DEADLINE_EXCEEDED"), { code: "DEADLINE_EXCEEDED" });
      }
      const text = incoming ? incoming[0] : options.mode === "fulltext" ? entry.text : entry.terms.join("\n");
      if (textMatches(text, terms, options.match)) items.push({ ...entry.summary, keywords: [...entry.summary.keywords], ...this.referenceCount(entry), searchText: text });
    }
    return { version: this.generation, items };
  }
  /** Complete a verified inventory with cached entries and expire even an unchanged full-refresh cursor. */
  completeRefresh(references: ReadonlySet<string>): void {
    for (const ref of this.entries.keys()) if (!references.has(ref)) this.remove(ref);
    this.generation += 1;
  }
  private referenceCount(entry: Entry) {
    const count = this.incomingLinks.get(entry.identityKey)?.size;
    return count ? { sameRoleReferenceCount: count } : {};
  }

  status() {
    return { ready: this.ready, version: this.generation, entries: this.entries.size,
      keywords: this.keywords.size, indexedUpdates: this.indexedUpdates, queries: this.queries,
      lastCandidates: this.lastCandidates };
  }

  search(options: KnowledgeSearchOptions) {
    if (!this.ready) throw new Error("KNOWLEDGE_INDEX_WARMING");
    const query = normalize(options.query);
    if (!query || query.length > 512) throw Object.assign(new Error("query must contain 1–512 characters"), { code: "KNOWLEDGE_PARAMETER_INVALID", field: "query" });
    const mode = options.mode ?? "keywords";
    if (mode !== "keywords" && mode !== "fulltext") throw Object.assign(new Error("Invalid search mode"), { code: "KNOWLEDGE_PARAMETER_INVALID", field: "mode" });
    const limit = options.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Object.assign(new Error("limit must be between 1 and 100"), { code: "KNOWLEDGE_PARAMETER_INVALID", field: "limit" });
    let offset = 0;
    if (options.cursor) {
      const [version, position] = options.cursor.split(":");
      if (!/^\d+$/.test(version ?? "") || !/^\d+$/.test(position ?? "")) throw Object.assign(new Error("Invalid cursor"), { code: "KNOWLEDGE_CURSOR_INVALID", field: "cursor" });
      if (Number(version) !== this.generation) throw Object.assign(new Error("KNOWLEDGE_CURSOR_EXPIRED"), { code: "KNOWLEDGE_CURSOR_EXPIRED", field: "cursor" });
      offset = Number(position);
    }
    const terms = [...new Set([query, ...query.split(/\s+/)].filter(Boolean))];
    const candidates = new Set<string>();
    if (mode === "keywords") {
      for (const term of terms) for (const ref of this.keywords.get(term) ?? []) candidates.add(ref);
    } else {
      for (const [ref, entry] of this.entries) if (entry.text.includes(query)) candidates.add(ref);
    }
    this.lastCandidates = mode === "keywords" ? candidates.size : this.entries.size;
    this.queries += 1;
    const matched = [...candidates].map(ref => this.entries.get(ref)!).filter(entry =>
      (!options.kind || entry.summary.kind === options.kind) && (options.archived === true || !entry.summary.archived));
    matched.sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt)
      || knowledgeReference(a.summary.kind, a.summary.id).localeCompare(knowledgeReference(b.summary.kind, b.summary.id)));
    return {
      version: this.generation, mode, total: matched.length,
      items: matched.slice(offset, offset + limit).map(entry => ({ ...entry.summary, keywords: [...entry.summary.keywords],
        ...this.referenceCount(entry), matchedBy: mode === "fulltext" ? ["fulltext"] : terms.filter(term => entry.terms.includes(term)) })),
      nextCursor: offset + limit < matched.length ? `${this.generation}:${offset + limit}` : ""
    };
  }
}

type MutationListener = (roleDir: string, change: KnowledgeChange) => void;
const listeners = new Set<MutationListener>();
export function subscribeKnowledgeChanges(listener: MutationListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function publishKnowledgeChange(roleDir: string, change: KnowledgeChange): void {
  for (const listener of listeners) listener(roleDir, change);
}
