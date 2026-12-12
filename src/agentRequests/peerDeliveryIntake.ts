import { canonicalJson, DeliveryStore, type RawDeliveryRecord, type StoredDeliveryRecord } from "../../apps/rabi-agent/lib/delivery-store.mjs";
import { randomUUID } from "node:crypto";
import type { AgentThreadRequest } from "../agentThreads.js";
import type { EndpointDeliveryOptions } from "./endpointDelivery.js";
import type { AgentRequestParty } from "./store.js";
import type { AgentDeliveryRecord } from "../shared/agentDeliveryRecord.js";

export type PeerDeliveryIntent = {
  bindingScope: string;
  request: AgentThreadRequest;
  source: AgentRequestParty;
  callerExecutionOptions?: EndpointDeliveryOptions["callerExecutionOptions"];
  defaultDeliveryMode?: AgentThreadRequest["deliveryMode"];
  ownershipNonce?: string;
};

export type PeerDeliveryProgress = {
  state: "pending" | "unknown" | "blocked" | "delivered" | "cancelled";
  code?: string;
  evidence?: Record<string, unknown>;
};

const kind = "manager-peer-send";

function callerInput(intent: PeerDeliveryIntent): string {
  const request = { ...intent.request };
  if (intent.callerExecutionOptions) {
    // The Route model can change after admission. The same caller override
    // (including no override) keeps the model frozen on first submission.
    request.model = intent.callerExecutionOptions.model;
  }
  return canonicalJson([request, intent.callerExecutionOptions]);
}

/** Durable responsibility for new sends. The endpoint ledger owns native execution and its receipt. */
export class PeerDeliveryIntake {
  private store?: DeliveryStore;
  private readonly active = new Map<string, { targetKey: string; work: Promise<void> }>();
  private readonly shutdown = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<void>;
  private started = false;

  constructor(private readonly filename: string, private readonly run: (id: string, intent: PeerDeliveryIntent, guard: () => void, signal: AbortSignal) => Promise<PeerDeliveryProgress>,
    private readonly onError: (error: unknown) => void, private readonly delay = 1000) {}

  private storage(): DeliveryStore {
    this.shutdown.signal.throwIfAborted();
    return this.store ??= new DeliveryStore(this.filename);
  }

  accept(id: string, intent: PeerDeliveryIntent): StoredDeliveryRecord {
    const { request } = intent;
    const binding = request.instanceBinding;
    if (!binding?.ownerDeviceId) throw new Error("Durable peer delivery requires an exact computer binding.");
    const store = this.storage();
    const existing = store.raw(id);
    if (existing) {
      const original = existing.payload as PeerDeliveryIntent;
      if (existing.kind !== kind || callerInput(original) !== callerInput(intent)) {
        throw new Error("DELIVERY_INTENT_CONFLICT: the original target and content are immutable.");
      }
      return store.get(id)!;
    }
    const targetKey = JSON.stringify([binding.ownerDeviceId, binding.instanceId, request.agentAdapter, request.threadId]);
    const result = store.submit(id, kind, { ...intent, ownershipNonce: randomUUID() }, { targetKey, metadata: {
      intentId: request.deliveryId,
      source: { sessionId: intent.source.threadId, provider: intent.source.agentAdapter },
      target: { kind: "instance", nodeId: binding.ownerDeviceId, instanceId: binding.instanceId, provider: request.agentAdapter, sessionId: request.threadId }
    } });
    this.schedule();
    return result;
  }

  read(id: string): StoredDeliveryRecord | undefined {
    return this.storage().get(id);
  }

  readRecord(id: string): AgentDeliveryRecord | undefined {
    const value = this.read(id);
    return value && this.project(value);
  }

  listRecords(): AgentDeliveryRecord[] {
    const records: AgentDeliveryRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = this.storage().list({ kind, excludeState: "delivered", limit: 200, cursor });
      records.push(...page.items.map(row => this.project(row)));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return records;
  }

  cancel(id: string): void {
    if (this.read(id)?.state !== "delivered") {
      this.storage().update(id, "cancelled", { error: "PEER_INTAKE_CANCELLED", receipt: null });
      this.schedule();
    }
  }

  private project(value: StoredDeliveryRecord): AgentDeliveryRecord {
    const metadata = value.metadata as Pick<AgentDeliveryRecord, "intentId" | "source" | "target"> | undefined;
    return {
      id: value.intentId, deliveryId: value.intentId, intentId: metadata?.intentId, ownerScope: "manager",
      state: value.state === "delivered" ? "received" : value.state === "unknown" ? "awaiting_confirmation"
        : value.state === "blocked" || value.state === "cancelled" ? value.state : "queued",
      source: metadata?.source ?? {}, target: metadata?.target ?? {}, createdAt: value.createdAt,
      updatedAt: value.updatedAt, nextAttemptAt: value.nextAttemptAt ?? undefined, attemptCount: value.attempts,
      errorCode: value.error ?? undefined, reason: typeof value.receipt?.message === "string" ? value.receipt.message : undefined
    };
  }

  start(): void {
    this.started = true;
    this.schedule();
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    clearTimeout(this.timer);
    this.stopping = Promise.allSettled([...this.active.values()].map(item => item.work)).then(() => {
      const store = this.store;
      this.store = undefined;
      store?.close();
    });
    this.shutdown.abort();
    return this.stopping;
  }

  private schedulingOptions() {
    return { ordered: true, perTarget: 1, excludeIds: [...this.active.keys()],
      activeTargets: [...this.active.values()].map(item => ({ targetKey: item.targetKey, slots: 0 })) };
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.started || this.shutdown.signal.aborted || this.active.size >= 4) return;
    let next: number | undefined;
    try { next = this.storage().nextDueAt(this.schedulingOptions()); }
    catch (error) { this.onError(error); next = Date.now() + this.delay; }
    if (next === undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        const due = this.storage().due(4 - this.active.size, this.schedulingOptions());
        for (const record of due) this.launch(record);
      } catch (error) { this.onError(error); }
      this.schedule();
    }, Math.max(10, next - Date.now()));
    this.timer.unref();
  }

  private launch(record: RawDeliveryRecord) {
    const id = record.id;
    const targetKey = record.target_key ?? id;
    const guard = () => {
      if (this.storage().get(id)?.state === "cancelled") throw new Error("The queued peer delivery is no longer active.");
    };
    const work = Promise.resolve().then(async () => {
      guard();
      const progress = await this.run(id, record.payload as PeerDeliveryIntent, guard, this.shutdown.signal);
      if (this.shutdown.signal.aborted) return;
      const delayMs = Math.min(60_000, this.delay * 2 ** Math.min(record.attempts, 8));
      this.storage().update(id, progress.state, { error: progress.code, receipt: progress.evidence ?? null,
        delayMs, attempt: true });
    }).catch(error => {
      if (this.shutdown.signal.aborted) return;
      this.onError(error);
      // Storage exceptions do not authorize an execution attempt. The next
      // pass reads the durable endpoint ledger before making any decision.
      this.storage().update(id, "unknown", { error: "PEER_INTAKE_RECOVERY_ERROR", receipt: null, delayMs: this.delay, attempt: true });
    }).catch(this.onError).finally(() => {
      this.active.delete(id);
      this.schedule();
    });
    this.active.set(id, { targetKey, work });
  }
}
