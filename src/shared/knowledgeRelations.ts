import { apiDigest } from "../manager/apiOperationContract.js";
import { RoleStorageValidationError } from "./roleStorageValidationError.js";

/** A compact pointer copied from a unified search result. Identity belongs to its source. */
export type RelatedItem = {
  source: string;
  origin: Record<string, unknown>;
  detailUrl: string;
  reason?: string;
};

export function relationKey(item: Pick<RelatedItem, "source" | "origin">): string {
  return apiDigest({ source: item.source, origin: item.origin });
}

export function readRelatedItems(value: unknown): RelatedItem[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new RoleStorageValidationError("relatedItems must be an array.");
  const links = new Map<string, RelatedItem>();
  for (const item of value) {
    if (!item || typeof item.source !== "string" || !item.source.trim() ||
        !item.origin || typeof item.origin !== "object" || Array.isArray(item.origin) || !Object.keys(item.origin).length ||
        typeof item.detailUrl !== "string" || !/^\/(?:api|roles)\//.test(item.detailUrl) ||
        (item.reason !== undefined && typeof item.reason !== "string")) {
      throw new RoleStorageValidationError("Copy source, origin and the Manager detailUrl from the search result.");
    }
    const link: RelatedItem = { source: item.source, origin: item.origin, detailUrl: item.detailUrl,
      ...(item.reason ? { reason: item.reason } : {}) };
    links.set(relationKey(link), link);
  }
  return [...links.values()];
}
