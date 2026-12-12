import { receivedVideoSample, selectedVideoLink, type DesktopVideoLink } from "./desktopVideoLink";
import { DesktopInputChannel } from "./desktopInputChannel";

/** One receive-only video track, owned by the remote desktop dialog. */
export class DesktopVideoReceiver {
  private readonly peer = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });
  private callbackId?: number;
  private disconnectWatch?: ReturnType<typeof setTimeout>;
  private closed = false;
  private presentedFrames?: number;
  private presentationSample?: { at: number; count: number };
  private presentationWidth = 0;
  private presentationHeight = 0;
  private videoCounters?: ReturnType<typeof receivedVideoSample>["counters"];
  private inputChannel?: DesktopInputChannel;
  lastFrameAt = 0;
  constructor(private readonly player: HTMLVideoElement, private readonly presented: (size: string) => void,
    private readonly failed: () => void, private readonly enableInputChannel = false,
    private readonly framePresented?: (at: number) => void) {
    this.peer.onconnectionstatechange = () => {
      clearTimeout(this.disconnectWatch);
      const state = this.peer.connectionState;
      if (state === "failed" || state === "closed") this.failed();
      if (state === "disconnected") {
        this.disconnectWatch = setTimeout(() => {
          if (this.peer.connectionState === "disconnected") this.failed();
        }, 1500);
      }
    };
    this.peer.ontrack = ({ track, receiver }) => {
      if (this.closed) return;
      track.onended = () => { if (!this.closed) this.failed(); };
      // Let WebRTC adapt to network jitter without adding a second frame queue.
      if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
      this.play(track);
    };
  }
  private play(track: MediaStreamTrack) {
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.lastFrameAt = 0;
    this.presentedFrames = undefined;
    this.presentationSample = undefined;
    this.presentationWidth = this.presentationHeight = 0;
    const stream = new MediaStream([track]);
    this.player.srcObject = stream;
    void this.player.play().catch(() => { if (!this.closed && this.player.srcObject === stream) this.failed(); });
    this.callbackId = this.player.requestVideoFrameCallback(this.count);
  }
  private count = (now: number, frame: VideoFrameCallbackMetadata) => {
    if (this.closed) return;
    this.lastFrameAt = now;
    this.presentedFrames = frame.presentedFrames;
    const { videoWidth, videoHeight } = this.player;
    if (videoWidth && videoHeight && (this.presentationWidth !== videoWidth || this.presentationHeight !== videoHeight)) {
      this.presentationWidth = videoWidth;
      this.presentationHeight = videoHeight;
      this.presented(videoWidth + " × " + videoHeight);
    }
    this.framePresented?.(now);
    if (!this.closed) this.callbackId = this.player.requestVideoFrameCallback(this.count);
  };

  async readLink(targetAddress?: string): Promise<DesktopVideoLink> {
    const previous = this.presentationSample;
    const count = this.presentedFrames, at = performance.now();
    if (count !== undefined) this.presentationSample = { at, count };
    const presentation = previous && count !== undefined && count >= previous.count && at > previous.at
      ? { presentedFps: (count - previous.count) * 1000 / (at - previous.at) } : {};
    try {
      const report = await this.peer.getStats();
      const { counters, metrics } = receivedVideoSample(report, this.videoCounters);
      this.videoCounters = counters;
      return { ...selectedVideoLink(report, targetAddress), ...metrics, ...presentation };
    }
    catch { return { route: "未知", ...presentation }; }
  }

  async offer() {
    const transceiver = this.peer.addTransceiver("video", { direction: "recvonly" });
    if (this.enableInputChannel) this.inputChannel = new DesktopInputChannel(this.peer);
    const codecs = globalThis.RTCRtpReceiver?.getCapabilities?.("video")?.codecs.filter(codec =>
      codec.mimeType.toLowerCase() === "video/h264" && codec.sdpFmtpLine?.includes("packetization-mode=1"));
    if (codecs?.length && transceiver.setCodecPreferences) transceiver.setCodecPreferences(codecs);
    await this.peer.setLocalDescription(await this.peer.createOffer());
    if (this.peer.iceGatheringState !== "complete") {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer);
          this.peer.removeEventListener("icegatheringstatechange", changed);
          resolve();
        };
        const changed = () => { if (this.peer.iceGatheringState === "complete") finish(); };
        const timer = setTimeout(finish, 3000);
        this.peer.addEventListener("icegatheringstatechange", changed);
      });
    }
    const sdp = this.peer.localDescription?.sdp;
    if (this.closed || !sdp || !/H264\/90000/i.test(sdp)) throw new Error("H.264 unavailable");
    return sdp;
  }
  async answer(value: unknown) {
    const sdp = (value as { sdp?: unknown } | undefined)?.sdp;
    if (typeof sdp !== "string") throw new Error("Desktop video unavailable");
    await this.peer.setRemoteDescription({ type: "answer", sdp });
  }
  sendInput(command: Record<string, unknown>, signal: AbortSignal) {
    return this.inputChannel?.send(command, signal);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disconnectWatch);
    this.peer.onconnectionstatechange = null;
    this.peer.ontrack = null;
    this.inputChannel?.close();
    this.peer.close();
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.player.srcObject = null;
  }
}
