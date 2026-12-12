import type { DesktopVideoLink } from "./desktopVideoLink";

const directRoute = { local: "本机", lan: "P2P 直连 · 私有网络", p2p: "P2P 直连" } as const;

export function fragmentedMp4Codec(prefix: Uint8Array) {
  for (let i = 4; i + 7 < prefix.length; i++) {
    // AVCDecoderConfigurationRecord starts immediately after its four-character box type.
    if (prefix[i] === 0x61 && prefix[i + 1] === 0x76 && prefix[i + 2] === 0x63 && prefix[i + 3] === 0x43 && prefix[i + 4] === 1) {
      if (new DataView(prefix.buffer, prefix.byteOffset + i - 4, 4).getUint32(0) < 15) continue;
      const codec = [...prefix.subarray(i + 5, i + 8)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      return `video/mp4; codecs="avc1.${codec}"`;
    }
  }
}

function nextEvent(target: EventTarget, name: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = () => { target.removeEventListener(name, ready); target.removeEventListener("error", failed); signal.removeEventListener("abort", failed); };
    const ready = () => { finish(); resolve(); };
    const failed = () => { finish(); reject(signal.reason ?? new Error("Desktop MP4 playback failed")); };
    target.addEventListener(name, ready, { once: true });
    target.addEventListener("error", failed, { once: true });
    signal.addEventListener("abort", failed, { once: true });
  });
}

async function updateBuffer(source: SourceBuffer, signal: AbortSignal, update: () => void) {
  const stop = new AbortController();
  const updated = nextEvent(source, "updateend", AbortSignal.any([signal, stop.signal]));
  try { update(); }
  catch (error) { stop.abort(error); await updated.catch(() => {}); throw error; }
  await updated;
}

export class DesktopMp4Receiver {
  private readonly stop = new AbortController();
  private readonly media = new MediaSource();
  private readonly url = URL.createObjectURL(this.media);
  private readonly started = performance.now();
  private callback?: number;
  private bytes = 0;
  private count = 0;
  private decodeMs?: number;
  private previous?: { bytes: number; count: number; time: number };
  private route: DesktopVideoLink["route"] = "未知";
  lastFrameAt = this.started;

  constructor(private readonly player: HTMLVideoElement, private readonly presented: (size: string) => void,
    private readonly framePresented?: (at: number) => void) {}

  async play(request: (signal: AbortSignal) => Promise<{ body: ReadableStream<Uint8Array>; transport: keyof typeof directRoute }>) {
    const { signal } = this.stop;
    const received = await request(signal);
    const reader = received.body.getReader();
    try {
      signal.throwIfAborted();
      this.route = directRoute[received.transport];
      const opened = nextEvent(this.media, "sourceopen", signal);
      this.player.src = this.url;
      await opened;
      let prefix = new Uint8Array(0), source: SourceBuffer | undefined;
      let playing = false;
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) throw new Error("Direct desktop video ended");
        this.bytes += value.byteLength;
        let bytes = value;
        if (!source) {
          if (prefix.byteLength + value.byteLength > 256 * 1024) throw new Error("Missing desktop video codec");
          const joined = new Uint8Array(prefix.byteLength + value.byteLength);
          joined.set(prefix);
          joined.set(value, prefix.byteLength);
          prefix = joined;
          const codec = fragmentedMp4Codec(prefix);
          if (!codec) continue;
          source = this.media.addSourceBuffer(codec);
          bytes = prefix;
          prefix = new Uint8Array(0);
        }
        // Use an owned ArrayBuffer. Browser typings allow a ReadableStream backed by SharedArrayBuffer.
        const buffer = source;
        await updateBuffer(buffer, signal, () => buffer.appendBuffer(Uint8Array.from(bytes)));
        const buffered = source.buffered;
        if (!buffered.length) continue;
        const end = buffered.end(buffered.length - 1);
        const start = buffered.start(buffered.length - 1);
        if (!playing) {
          playing = true;
          this.callback = this.player.requestVideoFrameCallback(this.onFrame);
          this.player.currentTime = start;
          void this.player.play().catch(() => this.stop.abort(new Error("Desktop video playback could not start")));
        }
        if (this.player.currentTime < start || end - this.player.currentTime > 0.9) this.player.currentTime = Math.max(start, end - 0.25);
        const discardBefore = this.player.currentTime - 2;
        if (discardBefore > buffered.start(0) + 1) {
          await updateBuffer(buffer, signal, () => buffer.remove(0, discardBefore));
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  private onFrame = (now: number, frame: VideoFrameCallbackMetadata) => {
    if (this.stop.signal.aborted) return;
    const first = this.count === 0;
    this.count = frame.presentedFrames;
    if (frame.processingDuration !== undefined) this.decodeMs = frame.processingDuration * 1000;
    this.lastFrameAt = now;
    if (first) this.presented(`${frame.width} × ${frame.height}`);
    this.framePresented?.(now);
    if (!this.stop.signal.aborted) this.callback = this.player.requestVideoFrameCallback(this.onFrame);
  };

  async readLink(): Promise<DesktopVideoLink> {
    const now = performance.now(), previous = this.previous;
    this.previous = { time: now, bytes: this.bytes, count: this.count };
    return { route: this.route, decodeMs: this.decodeMs, ...(previous && now > previous.time ? {
      bitrateKbps: 8 * (this.bytes - previous.bytes) / (now - previous.time),
      presentedFps: 1000 * (this.count - previous.count) / (now - previous.time)
    } : {}) };
  }

  close() {
    this.stop.abort();
    if (this.callback !== undefined) this.player.cancelVideoFrameCallback(this.callback);
    if (this.player.getAttribute("src") === this.url) { this.player.removeAttribute("src"); this.player.load(); }
    URL.revokeObjectURL(this.url);
  }
}
