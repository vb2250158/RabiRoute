/** One receive-only LAN video track, owned by the remote desktop dialog. */
export class DesktopVideoReceiver {
  private readonly peer = new RTCPeerConnection({ iceServers: [] });
  private callbackId?: number;
  private closed = false;
  private firstAt = 0;
  private firstCount = 0;
  lastFrameAt = 0;
  constructor(private readonly player: HTMLVideoElement, private readonly presented: (fps?: number) => void,
    private readonly failed: () => void) {
    this.peer.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(this.peer.connectionState)) this.failed();
    };
    this.peer.ontrack = ({ track }) => {
      if (this.closed) return;
      track.onended = () => { if (!this.closed) this.failed(); };
      this.player.srcObject = new MediaStream([track]);
      void this.player.play().catch(() => { if (!this.closed) this.failed(); });
      this.callbackId = this.player.requestVideoFrameCallback(this.count);
    };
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
    this.peer.onconnectionstatechange = null;
    this.peer.ontrack = null;
    this.peer.close();
    if (this.callbackId !== undefined) this.player.cancelVideoFrameCallback(this.callbackId);
    this.player.srcObject = null;
  }
}
