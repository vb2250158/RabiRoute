import { normalizeSearchText } from './searchText.js';
import type { SearchItem } from './unifiedSearch.js';

const procedure = /规范|流程|指南|规则|手册|怎么|如何|步骤|手順|ガイド|\b(?:guide|policy|procedure|instructions)\b|\bhow\s+to\b/u;
const observation = /上次|上一(?:次|版|个)|刚才|最近|当前|现状|状态|回执|是否|有没有|前回|最新|\b(?:last|latest|recent|current|receipt|status)\b/u;
const filler = /^(?:的|了|吗|呢|要|是|让|那个|什么|哪些|请|what|was|were|the|a|an|to|how|is|did|can|please|of|for)$/u;
const proceduralKinds = new Set(['skill', 'shortcut', 'operation']);
const recordKinds = new Set(['message', 'group', 'private', 'reply_sent', 'final_reply', 'agent_delivery', 'event', 'recent']);
const identityFields = ['operationId', 'skillId', 'recordId', 'sessionId', 'threadId', 'resourceId', 'deviceId', 'deviceGuid', 'id'] as const;

const normalizePhrase = (value: string) => normalizeSearchText(value).replace(/\s+/gu, ' ');

export function createUnifiedSearchRanker(query: string, terms: readonly string[], queryTime: string) {
    const phrase = normalizePhrase(query);
    const seeksProcedure = procedure.test(phrase);
    const seeksObservation = observation.test(phrase);
    const topic = terms.filter(term => !filler.test(term) && !procedure.test(term) && !observation.test(term));
    const weightedTerms = (topic.length ? topic : terms).map(value => ({
        value,
        weight: /^\p{Script=Han}$/u.test(value) ? 0.45 : 1,
        boundary: /^[a-z0-9]+$/u.test(value) ? new RegExp(`(?:^|[^a-z0-9])${value}(?=$|[^a-z0-9])`, 'u') : undefined,
    }));
    const totalWeight = weightedTerms.reduce((sum, term) => sum + term.weight, 0);
    const searchedAt = Date.parse(queryTime);

    return (item: SearchItem, normalizedText: string, observedAt: number): number => {
        if (!totalWeight)
            return 0;

        // Semantic-only results supplement lexical matches. Their rank carries no lexical evidence.
        const semanticRank = item.semanticRank;
        if (semanticRank !== undefined && Number.isSafeInteger(semanticRank) && semanticRank > 0)
            return 0.22 / Math.sqrt(semanticRank);

        const label = normalizePhrase(item.label);
        const excerpt = normalizePhrase(item.excerpt);
        const copiedMessageTitle = item.source === 'messages' && excerpt.startsWith(label);
        const names = [...(copiedMessageTitle ? [] : [label]), ...(item.searchNames ?? []).map(normalizePhrase)];
        const keywords = (item.searchKeywords ?? []).map(normalizePhrase);
        const identifiers = identityFields.flatMap(field => {
            const value = item.origin[field];
            return typeof value === 'string' ? [normalizeSearchText(value)] : [];
        });
        const fields = [
            ...names.map(value => ({ value, weight: 1 })),
            ...keywords.map(value => ({ value, weight: 0.85 })),
            ...identifiers.map(value => ({ value, weight: 0.75 })),
            { value: excerpt, weight: 0.52 },
            { value: normalizedText, weight: 0.28 },
        ];
        let coverage = 0;
        let weightedMatch = 0;
        for (const term of weightedTerms) {
            let best = 0;
            for (const field of fields) {
                if (!field.value.includes(term.value))
                    continue;
                const strength = term.boundary && !term.boundary.test(field.value) ? 0.45 : 1;
                best = Math.max(best, strength * field.weight);
            }
            if (best > 0) {
                coverage += term.weight;
                weightedMatch += term.weight * best;
            }
        }
        coverage /= totalWeight;
        weightedMatch /= totalWeight;

        // Some owners admit candidates using aliases or a native index. Keep those hits
        // eligible without comparing the owner's numeric scale to other sources.
        const ownerMatch = item.searchScore !== undefined && item.searchScore > 0 ? 0.1 : 0;
        const exactIdentity = identifiers.includes(phrase);
        const exactName = names.includes(phrase);
        const phraseInName = weightedTerms.length > 1 && names.some(name => name.includes(phrase));
        const archived = item.archived || item.status === 'archived';
        const procedureMatch = seeksProcedure && !archived && (proceduralKinds.has(item.kind) || names.some(name => procedure.test(name)));
        const hasObservationTime = Number.isFinite(observedAt);
        const resourceObservation = hasObservationTime && (item.source === 'devices' || item.source === 'entities');
        const confirmedObservation = hasObservationTime && item.evidence?.state === 'confirmed';
        const observationMatch = seeksObservation && (recordKinds.has(item.kind) || item.source === 'messages'
            || resourceObservation || confirmedObservation);
        const ageDays = hasObservationTime ? Math.max(0, searchedAt - observedAt) / 86_400_000 : Infinity;
        const recency = observationMatch ? 0.16 / (1 + ageDays / 14) : 0;
        const directObservation = observationMatch && (names.some(name => observation.test(name))
            || (item.source === 'messages' && hasObservationTime) || resourceObservation || confirmedObservation);
        return weightedMatch + 0.18 * coverage + ownerMatch * (1 - coverage)
            + (exactIdentity ? 2 : 0) + (exactName ? 0.65 : phraseInName ? 0.25 : 0)
            + coverage * ((procedureMatch ? 0.28 : 0) + (observationMatch ? 0.24 : 0) + (directObservation ? 0.24 : 0) + recency);
    };
}
