import art from "./hero-tracks.json";

export function setupHeroMotion(reducedMotion) {
  const layer = document.querySelector(".hero-motion");
  if (!layer || typeof layer.animate !== "function" || !CSS.supports("offset-path", 'path("M 0 0 L 1 1")')) return;

  const visual = layer.parentElement;
  const animations = [];
  let inView = false;

  function positionDot(className, [x, y]) {
    const dot = document.createElement("span");
    dot.className = className;
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    layer.append(dot);
    return dot;
  }

  function animate(element, frames) {
    const animation = element.animate(frames, { duration: art.cycleMs, fill: "both" });
    animation.pause();
    animation.currentTime = 0;
    animations.push(animation);
  }

  function glow(point, startMs, peakMs, endMs, className) {
    animate(positionDot(className, point), [
      { offset: 0, opacity: 0, scale: .72 },
      { offset: startMs / art.cycleMs, opacity: 0, scale: .72 },
      { offset: peakMs / art.cycleMs, opacity: .88, scale: 1 },
      { offset: endMs / art.cycleMs, opacity: 0, scale: 1.35 },
      { offset: 1, opacity: 0, scale: 1.35 },
    ]);
  }

  glow(art.core, 0, 780, 2590, "hero-light hero-light-core");
  for (const { id, points, delayMs, activeMs } of art.routes) {
    const [start, control1, control2, end] = points;
    const signal = positionDot("hero-signal", [0, 0]);
    signal.dataset.track = id;
    signal.style.offsetPath = `path("M ${start.join(" ")} C ${control1.join(" ")} ${control2.join(" ")} ${end.join(" ")}")`;
    const at = progress => (delayMs + activeMs * progress) / art.cycleMs;
    animate(signal, [
      { offset: 0, offsetDistance: "0%", opacity: 0 },
      { offset: at(0), offsetDistance: "0%", opacity: 0 },
      { offset: at(.17), offsetDistance: "17%", opacity: .88 },
      { offset: at(.82), offsetDistance: "82%", opacity: .9 },
      { offset: at(1), offsetDistance: "100%", opacity: 0 },
      { offset: 1, offsetDistance: "100%", opacity: 0 },
    ]);
    const arrival = delayMs + activeMs;
    glow(end, arrival - 240, arrival, arrival + 800, "hero-light hero-light-node");
  }

  layer.style.width = `${art.width}px`;
  layer.style.height = `${art.height}px`;

  // Reuse the artwork's cover scale and object-position for source coordinates.
  function syncCrop() {
    const { width, height } = visual.getBoundingClientRect();
    const fit = Math.max(width / art.width, height / art.height);
    const styles = getComputedStyle(visual);
    const x = (width - art.width * fit) * parseFloat(styles.getPropertyValue("--hero-image-x")) / 100;
    const y = (height - art.height * fit) * parseFloat(styles.getPropertyValue("--hero-image-y")) / 100;
    layer.style.transform = `translate(${x}px, ${y}px) scale(${fit})`;
  }

  function syncPlayback(replay = false) {
    layer.hidden = reducedMotion.matches;
    const running = inView && !document.hidden && !reducedMotion.matches;
    for (const animation of animations) {
      if (running) {
        if (animation.playState === "finished") {
          if (!replay) continue;
          animation.currentTime = 0;
        }
        animation.play();
      } else if (animation.playState === "running") {
        animation.pause();
      }
    }
  }

  syncCrop();
  new ResizeObserver(syncCrop).observe(visual);
  new IntersectionObserver(([entry]) => {
    const visible = entry.isIntersecting;
    if (visible === inView) return;
    inView = visible;
    syncPlayback(visible);
  }).observe(visual);
  document.addEventListener("visibilitychange", () => syncPlayback());
  reducedMotion.addEventListener("change", () => syncPlayback());
}