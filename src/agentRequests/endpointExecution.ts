import { readNativeReceiptId, type NativeOwnerDelivery, type NativeOwnerDeliveryEvidence } from "./nativeOwnerDelivery.js";
import type { PreparedEndpointDelivery, EndpointDeliveryReceipt } from "./endpointDelivery.js";
import { endpointExecutionOptionsHash } from "./executionOptions.js";
import { agentDeliveryPromptHash } from "./store.js";
import type { AgentRequestEndpoint } from "./endpoint.js";
import { sameAgentEndpoint, normalizeAgentRequestEndpoint, normalizeAgentDeliverySource, sameAgentDeliverySource, agentDeliverySourceForParty } from "./endpoint.js";
import { EndpointDeliveryNotSentError, validateEndpointDeliveryNoFrameProof, type EndpointDeliveryNoFrameProof } from "./deliveryFailure.js";

export type NativeOwnerReceiptContext<T extends NativeOwnerDeliveryEvidence> = {
  assertAuthorized: () => void | Promise<void>;
  readReceipt: (delivery: T) => Promise<EndpointDeliveryReceipt | undefined>;
  writeReceipt: (delivery: T, receipt: EndpointDeliveryReceipt) => Promise<void>;
  beginAttempt: (delivery: T) => Promise<boolean>;
  readNotSent?: (delivery: T) => Promise<EndpointDeliveryNoFrameProof | undefined>;
  recoverReceipt?: (delivery: T, assertAuthorized: () => Promise<void>) => Promise<EndpointDeliveryReceipt | undefined>;
};

export type NativeOwnerExecutionContext<T extends NativeOwnerDelivery> = NativeOwnerReceiptContext<T> & {
  endpoint: AgentRequestEndpoint;
  send: (delivery: T, assertAuthorized: () => Promise<void>) => Promise<{ threadId: string; action: string; transport: string; nativeReceiptId?: string }>;
  writeNotSent?: (delivery: T, proof: EndpointDeliveryNotSentError) => Promise<void>;
};

export type EndpointExecutionContext = NativeOwnerExecutionContext<PreparedEndpointDelivery>;

/** Connector stores transport receipts only, never prepares or owns business requests. */
export async function executePreparedEndpointDelivery(delivery: PreparedEndpointDelivery, context: EndpointExecutionContext,
  reconcile = false): Promise<EndpointDeliveryReceipt | undefined> {
  normalizeAgentDeliverySource(delivery.source);
  if (!["dispatching", "committed"].includes(delivery.state)
    || delivery.source.kind !== "connection" && delivery.preparation.source.threadId !== delivery.source.sessionId
    || delivery.preparation.target.threadId !== delivery.target.sessionId
    || delivery.deliveryId !== delivery.preparation.deliveryId
    || !sameAgentEndpoint(delivery.target, delivery.preparation.target.endpoint)
    || !sameAgentDeliverySource(delivery.source, agentDeliverySourceForParty(delivery.preparation.source))) throw new Error("Prepared delivery identity or hash mismatch.");
  return executeNativeOwnerDelivery(delivery, context, reconcile);
}

/** Shared transport algorithm: native Route envelopes have no synthetic Agent preparation. */
export async function executeNativeOwnerDelivery<T extends NativeOwnerDelivery>(delivery: T, context: NativeOwnerExecutionContext<T>, reconcile = false): Promise<EndpointDeliveryReceipt | undefined> {
  normalizeAgentRequestEndpoint(delivery.target);
  if (!sameAgentEndpoint(delivery.target, context.endpoint) || !delivery.generation || delivery.promptHash !== agentDeliveryPromptHash(delivery.prompt)
    || delivery.executionOptionsHash !== endpointExecutionOptionsHash(delivery.executionOptions)) throw new Error("Native owner delivery hash mismatch.");
  if (reconcile) return reconcileNativeOwnerDelivery(delivery, context);
  const assertAuthorized = async () => { await context.assertAuthorized(); };
  await assertAuthorized();
  const prior = await context.readReceipt(delivery);
  await assertAuthorized();
  if (prior) {
    const { validateEndpointReceipt } = await import("./endpointDelivery.js");
    validateEndpointReceipt(delivery, prior);
    return prior;
  }
  await assertAuthorized();
  const fresh = await context.beginAttempt(delivery);
  if (!fresh) {
    await assertAuthorized();
    const proof = await context.readNotSent?.(delivery);
    if (proof) {
      validateEndpointDeliveryNoFrameProof(delivery, proof);
      throw new EndpointDeliveryNotSentError("The original Manager attempt already has durable no-frame evidence.", proof);
    }
    return undefined;
  }
  let accepted: Awaited<ReturnType<EndpointExecutionContext["send"]>>;
  try {
    try { await assertAuthorized(); }
    catch (error) { throw new EndpointDeliveryNotSentError(error); }
    accepted = await context.send(delivery, assertAuthorized);
  }
  catch (error) {
    if (error instanceof EndpointDeliveryNotSentError) {
      // Returning to prepared is safe only after the transport owner has durably
      // recorded its proof. A failed evidence write keeps the attempt unknown.
      if (!context.writeNotSent) throw new Error("Transport cannot persist no-frame evidence; the original attempt remains unconfirmed.", { cause: error });
      await context.writeNotSent(delivery, error);
      const proof = await context.readNotSent?.(delivery);
      validateEndpointDeliveryNoFrameProof(delivery, proof);
      throw new EndpointDeliveryNotSentError(error, proof);
    }
    throw error;
  }
  await assertAuthorized();
  if (accepted.threadId !== delivery.target.sessionId) throw new Error("Owner accepted a different session; receipt is unconfirmed.");
  const nativeReceiptId = readNativeReceiptId(accepted);
  const receipt: EndpointDeliveryReceipt = { deliveryId: delivery.deliveryId, generation: delivery.generation,
    endpoint: delivery.target, promptHash: delivery.promptHash, executionOptionsHash: delivery.executionOptionsHash,
    accepted: true, action: accepted.action, transport: accepted.transport, ...(nativeReceiptId ? { nativeReceiptId } : {}) };
  await context.writeReceipt(delivery, receipt);
  await assertAuthorized();
  return receipt;
}

/** Recover the original owner evidence without a prompt, a new dispatch token or a send callback. */
export async function reconcileNativeOwnerDelivery<T extends NativeOwnerDeliveryEvidence>(delivery: T, context: NativeOwnerReceiptContext<T>): Promise<EndpointDeliveryReceipt | undefined> {
  const assertAuthorized = async () => { await context.assertAuthorized(); };
  await assertAuthorized();
  const prior = await context.readReceipt(delivery);
  await assertAuthorized();
  if (prior) {
    const { validateEndpointReceipt } = await import("./endpointDelivery.js");
    validateEndpointReceipt(delivery, prior);
    return prior;
  }
  const noFrameProof = await context.readNotSent?.(delivery);
  if (noFrameProof) {
    validateEndpointDeliveryNoFrameProof(delivery, noFrameProof);
    await assertAuthorized();
    throw new EndpointDeliveryNotSentError("Persisted transport owner evidence: no prompt frame was written by the original attempt.", noFrameProof);
  }
  const recovered = await context.recoverReceipt?.(delivery, assertAuthorized);
  await assertAuthorized();
  if (recovered) {
    const { validateEndpointReceipt } = await import("./endpointDelivery.js");
    validateEndpointReceipt(delivery, recovered);
    // Reservation records recovered evidence only; this helper has no send callback.
    await context.beginAttempt(delivery);
    await assertAuthorized();
    await context.writeReceipt(delivery, recovered);
    await assertAuthorized();
  }
  return recovered;
}
