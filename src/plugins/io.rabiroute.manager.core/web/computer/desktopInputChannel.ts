const inputChannelLabel = "rabi.desktop.input.v1";
const maxMessageBytes = 16 * 1024;

type Command = Record<string, unknown>;
type Pending = { requestId: string; complete: (result: Command | Error) => void };

export class DesktopInputChannel {
  private readonly channel: RTCDataChannel;
  private ready = false;
  private pending?: Pending;

  constructor(peer: RTCPeerConnection) {
    this.channel = peer.createDataChannel(inputChannelLabel, { ordered: true });
    this.channel.onmessage = event => {
      if (typeof event.data !== "string") return;
      let message: Command;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.type === "hello" && !this.ready) {
        // Keep using the existing input path until a round trip over SCTP succeeds.
        try { this.channel.send(JSON.stringify({ type: "probe" })); } catch { this.close(); }
      }
      if (message?.type === "ready") this.ready = true;
      if (message?.type === "result" && typeof message.state === "string"
        && this.pending && message.requestId === this.pending.requestId) this.pending.complete(message);
    };
    this.channel.onclose = () => this.close();
    this.channel.onerror = () => this.close();
  }

  /** Return undefined only when no input was submitted to this transport. */
  send(command: Command, signal: AbortSignal): Promise<Command> | undefined {
    if (!this.ready || this.channel.readyState !== "open") return;
    const { requestId, source, actions } = command;
    const payload = JSON.stringify({ requestId, source, actions });
    if (typeof requestId !== "string" || new TextEncoder().encode(payload).length > maxMessageBytes) return;
    if (this.pending) return Promise.reject(new Error("The previous desktop input has not completed."));
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const stop = () => this.close();
      this.pending = { requestId, complete: result => {
        signal.removeEventListener("abort", stop);
        this.pending = undefined;
        if (result instanceof Error) reject(result);
        else resolve(result);
      } };
      signal.addEventListener("abort", stop, { once: true });
      try { this.channel.send(payload); }
      catch { this.close(); }
    });
  }

  close() {
    this.ready = false;
    this.pending?.complete(new Error("The desktop input stream closed before confirmation."));
    if (this.channel.readyState !== "closed") this.channel.close();
  }
}
