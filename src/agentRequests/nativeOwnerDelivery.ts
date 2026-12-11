import type { AgentRequestEndpoint } from "./endpoint.js";
import type { EndpointExecutionOptions } from "./executionOptions.js";

/** Exact native execution transport; this carries no Agent source or business intent. */
export type NativeOwnerDelivery = {
  deliveryId: string;
  generation: string;
  target: AgentRequestEndpoint;
  prompt: string;
  promptHash: string;
  executionOptionsHash: string;
  executionOptions: EndpointExecutionOptions;
  dispatchAttemptId?: string;
};
export type NativeOwnerDeliveryEvidence = Pick<NativeOwnerDelivery,
  "deliveryId" | "generation" | "target" | "promptHash" | "executionOptionsHash" | "dispatchAttemptId"> & Partial<Pick<NativeOwnerDelivery, "executionOptions">>;

export function readNativeReceiptId(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("nativeReceiptId" in value)) return undefined;
  const id = value.nativeReceiptId;
  return typeof id === "string" && id.trim() === id && id.length > 0 && id.length <= 512 && !/[\x00-\x1f\x7f]/.test(id) ? id : undefined;
}
