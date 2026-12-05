/** Consume the recorder's offered prefix without acknowledging failed media work. */
export type CompanionRecordingRange = { start_s: number; end_s: number };
export type CompanionRecordingPart = CompanionRecordingRange & {
  seq: number;
  state: "ready" | "gap" | "processing";
  [field: string]: unknown;
};
export type CompanionRecordingPage = {
  cursor: { through: number; at_s: number };
  items: CompanionRecordingPart[];
  expired_range?: CompanionRecordingRange | null;
  acknowledge_through?: number;
};

type RecordingPorts = {
  read(signal: AbortSignal): Promise<CompanionRecordingPage>;
  acknowledge(through: number, signal: AbortSignal): Promise<{ through: number }>;
  part(part: CompanionRecordingPart, signal: AbortSignal): Promise<void>;
  expired(range: CompanionRecordingRange, through: number, signal: AbortSignal): Promise<void>;
};

export class CompanionRecordingConsumer {
  private pending?: Promise<void>;
  private applied?: number;
  private requested = false;

  constructor(private readonly ports: RecordingPorts) {}

  async settle(): Promise<void> {
    await this.pending?.catch(() => undefined);
  }

  /** The producer owns its own clock. Call this after it publishes a part or reconnects. */
  drain(signal: AbortSignal): Promise<void> {
    this.requested = true;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      do {
        this.requested = false;
        await this.consume(signal);
      } while (this.requested);
    })().finally(() => {
      this.pending = undefined;
      if (this.requested && !signal.aborted) void this.drain(signal).catch(() => undefined);
    });
    return this.pending;
  }

  private async consume(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const page = await this.ports.read(signal);
      signal.throwIfAborted();
      const through = page.acknowledge_through;
      if (through === undefined) return;
      if (!Number.isSafeInteger(through) || through <= page.cursor.through) {
        throw new Error("Invalid companion recording prefix receipt");
      }
      if (this.applied !== through) {
        if (page.expired_range) {
          await this.ports.expired(page.expired_range, through, signal);
        } else {
          const [part] = page.items;
          if (page.items.length !== 1 || part.seq !== through || part.state === "processing") {
            throw new Error("The companion recording reader must offer one completed part at a time");
          }
          await this.ports.part(part, signal);
        }
        this.applied = through;
      }
      signal.throwIfAborted();
      const receipt = await this.ports.acknowledge(through, signal);
      if (!Number.isSafeInteger(receipt.through) || receipt.through < through) {
        throw new Error("Companion recording acknowledgement was not committed");
      }
      this.applied = undefined;
    }
  }
}
