import { createDesktopPlayout } from "./desktopPlayout";
import { receivedVideoSample, selectedVideoLink, type DesktopVideoLink } from "./desktopVideoLink";

/** One receive-only video track, owned by the remote desktop dialog. */
export class DesktopVideoReceiver {
  private readonly peer = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });
  private callbackId?: number;
  private disconnectWatch?: ReturnType<typeof setTimeout>;
  private playout?: ReturnType<typeof createDesktopPlayout>;
  private playoutWatch?: ReturnType<typeof setTimeout>;
  private closed = false;
  private presentedFrames?: number;
  private presentationSample?: { at: number; count: number };
  private presentationWidth = 0;
  private presentationHeight = 0;
  private videoCounters?: ReturnType<typeof receivedVideoSample>["counters"];
  lastFrameAt = 0;
  constructor(private readonly player: HTMLVideoElement, private readonly presented: (size: string) => void,
    private readonly failed: () => void, private readonly fps = 60) {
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
    this.peer.ontrack = ({ track }) => {
      if (this.closed) return;
      track.onended = () => { if (!this.closed) this.failed(); };
      this.releasePlayout();
      const fallback = () => {
        if (this.closed || !this.playout) return;
        this.releasePlayout();
        this.play(track, this.failed);
      };
      if (this.fps === 60) this.playout = createDesktopPlayout(track, fallback);
      if (this.playout) {
        const started = performance.now();
        const watch = () => {
          const remaining = 1500 - (performance.now() - (this.lastFrameAt || started));
          if (remaining <= 0) fallback();
          else this.playoutWatch = setTimeout(watch, remaining);
        };
        this.playoutWatch = setTimeout(watch, 1500);
        this.play(this.playout.track, fallback);
      } else this.play(track, this.failed);
    };
  }
  private releasePlayout() {
    clearTimeout(this.playoutWatch);
    this.playout?.close();
    this.playout = undefined;
  }
  private play(track: MediaStreamTrack, failed: () => void) {
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.lastFrameAt = 0;
    this.presentedFrames = undefined;
    this.presentationSample = undefined;
    this.presentationWidth = this.presentationHeight = 0;
    const stream = new MediaStream([track]);
    this.player.srcObject = stream;
    void this.player.play().catch(() => { if (!this.closed && this.player.srcObject === stream) failed(); });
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
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disconnectWatch);
    this.releasePlayout();
    this.peer.onconnectionstatechange = null;
    this.peer.ontrack = null;
    this.peer.close();
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.player.srcObject = null;
  }
}
