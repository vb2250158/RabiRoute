import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { defaultRecorderExecutable } from "./screen-recording.mjs";

// Use the exact rectangle of the native capture. DXGI output 0 is unambiguous only on a single-display desktop.
export function desktopEncoderCommands({ bounds, width, height, fps, singleDisplay, port }) {
  const even = n => Math.floor(n / 2) * 2;
  if (![bounds.x, bounds.y, bounds.width, bounds.height, width, height, fps, port].every(Number.isSafeInteger)
    || width < 2 || height < 2 || width > bounds.width || height > bounds.height || fps < 1 || fps > 60
    || port < 1 || port > 65535) throw new Error("Invalid desktop video dimensions or frame rate.");
  const outWidth = even(width), outHeight = even(height);
  const bitrate = Math.max(500, Math.min(20000, Math.round(outWidth * outHeight * fps / 10000))) + "k";
  const input = ["-f", "gdigrab", "-draw_mouse", "1", "-framerate", String(fps), "-offset_x", String(bounds.x),
    "-offset_y", String(bounds.y), "-video_size", bounds.width + "x" + bounds.height, "-i", "desktop"];
  const decoder = ["-f", "lavfi", "-i", "ddagrab=output_idx=0:framerate=" + fps + ":output_fmt=bgra"];
  const scale = "scale=" + outWidth + ":" + outHeight + ":flags=fast_bilinear,format=nv12";
  const candidates = [];
  const codecs = [["h264_nvenc", "-preset", "p1", "-tune", "ull"], ["h264_qsv", "-async_depth", "1"],
    ["h264_amf", "-usage", "ultralowlatency"], ["libx264", "-preset", "ultrafast", "-tune", "zerolatency"]];
  const attempts = [...(singleDisplay ? [{ dxgi: true, codecArgs: codecs[0] }] : []), ...codecs.map(codecArgs => ({ dxgi: false, codecArgs }))];
  for (const { dxgi, codecArgs: [codec, ...options] } of attempts) {
    const gpuSurface = dxgi && codec === "h264_nvenc" && bounds.width === outWidth && bounds.height === outHeight;
    const filter = gpuSurface ? [] : ["-vf", (dxgi ? "hwdownload,format=bgra," : "") + scale];
    candidates.push(["-nostdin", "-hide_banner", "-loglevel", "error", ...(dxgi ? decoder : input),
      ...filter, "-an", "-c:v", codec, ...options, "-profile:v", "baseline", "-bf", "0", "-g", String(fps),
      "-b:v", bitrate, "-maxrate", bitrate, "-bufsize", bitrate, "-flush_packets", "1", "-f", "rtp",
      "-rtpflags", "skip_rtcp", "-payload_type", "96", "rtp://127.0.0.1:" + port + "?pkt_size=1150"]);
  }
  return candidates;
}

export function validDesktopOffer(offer) {
  return offer && Number.isSafeInteger(offer.fps) && offer.fps >= 1 && offer.fps <= 60
    && typeof offer.sdp === "string" && offer.sdp.length <= 60000 && offer.sdp.startsWith("v=0")
    && /^m=video .*UDP\/TLS\/RTP\/SAVPF /m.test(offer.sdp) && offer.sdp.match(/^m=/gm)?.length === 1
    && /^a=recvonly\s*$/m.test(offer.sdp) && /^a=rtpmap:\d+ H264\/90000\s*$/im.test(offer.sdp);
}

export async function startDesktopVideo(offer, geometry, signal) {
  const { MediaStreamTrack, RTCPeerConnection, useH264 } = await import("werift");
  signal.throwIfAborted();
  const peer = new RTCPeerConnection({ iceServers: [], codecs: { video: [useH264()] } });
  const track = new MediaStreamTrack({ kind: "video" });
  const socket = createSocket("udp4");
  let closed = false, child, watchdog, mediaIdle, lastPacketAt;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearTimeout(watchdog);
    clearInterval(mediaIdle);
    child?.kill();
    track.stop();
    try { socket.close(); } catch { /* The socket may not be bound yet. */ }
    void peer.close().catch(() => {});
  }
  signal.addEventListener("abort", close, { once: true });
  try {
    await new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, "127.0.0.1", resolve);
    });
    signal.throwIfAborted();
    // Windows defaults to a small UDP buffer. An IDR frame can arrive as hundreds of back-to-back datagrams.
    socket.setRecvBufferSize(4 * 1024 * 1024);
    socket.on("error", close);
    const candidates = desktopEncoderCommands({ ...geometry, fps: offer.fps, port: socket.address().port });
    let next = 0, delivered = false;
    function encode() {
      if (closed || delivered || next >= candidates.length) return close();
      const proc = child = spawn(defaultRecorderExecutable(), candidates[next++], { windowsHide: true, stdio: "ignore" });
      watchdog = setTimeout(() => proc.kill(), 2200);
      proc.once("error", close);
      proc.once("close", () => { clearTimeout(watchdog); encode(); });
    }
    socket.on("message", bytes => {
      if (closed || bytes.length < 12 || bytes[0] >> 6 !== 2 || (bytes[1] & 127) !== 96) return;
      lastPacketAt = performance.now();
      if (!delivered) {
        clearTimeout(watchdog);
        delivered = true;
        mediaIdle = setInterval(() => { if (performance.now() - lastPacketAt > 3500) close(); }, 1000);
        mediaIdle.unref();
      }
      track.writeRtp(bytes);
    });
    peer.addTransceiver(track, { direction: "sendonly" });
    peer.connectionStateChange.subscribe(state => {
      if (state === "connected" && !child && !closed) { clearTimeout(watchdog); encode(); }
      if (["failed", "closed", "disconnected"].includes(state)) close();
    });
    watchdog = setTimeout(close, 15000);
    await peer.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    signal.throwIfAborted();
    if (!/^a=sendonly\s*$/m.test(peer.localDescription.sdp) || !/^a=rtpmap:\d+ H264\/90000\s*$/im.test(peer.localDescription.sdp))
      throw new Error("The desktop receiver did not negotiate H.264.");
    return { sdp: peer.localDescription.sdp };
  } catch (error) { close(); throw error; }
}
