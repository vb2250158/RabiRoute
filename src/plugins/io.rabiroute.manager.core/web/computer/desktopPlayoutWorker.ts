// The receiver uses this path for negotiated 60 FPS video only.
self.onmessage = ({data}: MessageEvent<{input: ReadableStream<VideoFrame>; output: WritableStream<VideoFrame>}>) => {
  const reader = data.input.getReader(), writer = data.output.getWriter();
  const interval = 1000 / 60, maxAge = interval * 5.5;
  const queue: Array<{frame: VideoFrame; at: number}> = [];
  let seen = -Infinity, next = 0, primed = false, stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    for (const item of queue.splice(0)) item.frame.close();
    void reader.cancel().catch(() => {});
    void writer.abort().catch(() => {});
    self.postMessage("fallback");
  }
  function tick() {
    if (stopped) return;
    const now = performance.now();
    if (now < next - 0.8) { timer = setTimeout(tick, next - now); return; }
    // Advance past missed display slots without sending a burst of old pictures.
    next += Math.max(0, Math.floor((now - next) / interval)) * interval;
    while (queue.length && now - queue[0]!.at > maxAge) queue.shift()!.frame.close();
    if (!primed && queue.length && (queue.length >= 3 || now - queue[0]!.at >= interval * 2)) primed = true;
    if (primed && (writer.desiredSize ?? 0) > 0) {
      const { frame } = queue.shift()!;
      try {
        const output = new VideoFrame(frame, { timestamp: Math.round(next * 1000) });
        void writer.write(output).catch(stop).finally(() => output.close());
      } catch { stop(); }
      finally { frame.close(); }
    }
    if (!queue.length) {
      primed = false;
      next = 0;
      return;
    }
    next += interval;
    if (!stopped) timer = setTimeout(tick, Math.max(0, next - performance.now() - 0.5));
  }
  void (async () => {
    try {
      while (!stopped) {
        const {value: frame, done} = await reader.read();
        if (done) break;
        if (stopped || frame.timestamp <= seen) { frame.close(); continue; }
        seen = frame.timestamp;
        queue.push({ frame, at: performance.now() });
        while (queue.length > 6) queue.shift()!.frame.close();
        if (!next) {
          next = performance.now() + 1;
          timer = setTimeout(tick, 1);
        }
      }
    } finally { stop(); }
  })().catch(stop);
};

export {};
