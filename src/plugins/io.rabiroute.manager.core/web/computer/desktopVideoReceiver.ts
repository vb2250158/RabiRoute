import { createDesktopPlayout } from "./desktopPlayout";
import { selectedVideoLink, type DesktopVideoLink } from "./desktopVideoLink";

/** One receive-only LAN video track, owned by the remote desktop dialog. */
export class DesktopVideoReceiver {
  private readonly peer = new RTCPeerConnection({ iceServers: [] });
  private callbackId?: number;
  private playout?: ReturnType<typeof createDesktopPlayout>;
  private playoutWatch?: ReturnType<typeof setInterval>;
  private closed = false;
  private firstAt = 0;
  private firstCount = 0;
  lastFrameAt = 0;
  constructor(private readonly player: HTMLVideoElement, private readonly presented: (fps?: number) => void,
    private readonly failed: () => void, private readonly fps = 60) {
    this.peer.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(this.peer.connectionState)) this.failed();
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
        this.playoutWatch = setInterval(() => {
          if (performance.now() - (this.lastFrameAt || started) > 1500) fallback();
        }, 400);
        this.play(this.playout.track, fallback);
      } else this.play(track, this.failed);
    };
  }
  private releasePlayout() {
    clearInterval(this.playoutWatch);
    this.playout?.close();
    this.playout = undefined;
  }
  private play(track: MediaStreamTrack, failed: () => void) {
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.firstAt = this.firstCount = this.lastFrameAt = 0;
    const stream = new MediaStream([track]);
    this.player.srcObject = stream;
    void this.player.play().catch(() => { if (!this.closed && this.player.srcObject === stream) failed(); });
    this.callbackId = this.player.requestVideoFrameCallback(this.count);
  }
  private count = (now: number, frame: VideoFrameCallbackMetadata) => {
    if (this.closed) return;
    this.lastFrameAt = now;
    if (!this.firstAt || now - this.firstAt >= 750) {
      this.presented(this.firstAt ? (frame.presentedFrames - this.firstCount) * 1000 / (now - this.firstAt) : undefined);
      this.firstAt = now;
      this.firstCount = frame.presentedFrames;
    }
    if (!this.closed) this.callbackId = this.player.requestVideoFrameCallback(this.count);
  };

  async readLink(targetAddress?: string): Promise<DesktopVideoLink> {
    try { return selectedVideoLink(await this.peer.getStats(), targetAddress); }
    catch { return { route: "未知" }; }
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
        const timer = setTimeout(finish, 1500);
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
    this.releasePlayout();
    this.peer.onconnectionstatechange = null;
    this.peer.ontrack = null;
    this.peer.close();
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.player.srcObject = null;
  }
}
