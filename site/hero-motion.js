import introFrames from "./media/rabi-hero-h3.webp";

const introDurationMs = 4460;

export function setupHeroMotion(reducedMotion) {
  const stage = document.querySelector("[data-hero-stage]");
  if (!stage) return;
  const replay = document.querySelector("[data-hero-replay]");

  let visible = false;
  let played = false;
  let unavailable = false;
  let motion;
  let timer;

  function canPlay() {
    return visible && !document.hidden && !reducedMotion.matches && !unavailable;
  }

  function showPoster() {
    clearTimeout(timer);
    motion?.remove();
    motion = undefined;
    stage.removeAttribute("data-playing");
  }

  function play() {
    if (!canPlay()) return;
    showPoster();

    // Each run gets a fresh image element while reusing the same cached WebP.
    const image = new Image();
    image.className = "hero-motion";
    image.alt = "";
    motion = image;
    image.addEventListener("load", () => {
      if (motion !== image || !canPlay()) return;
      played = true;
      stage.append(image);
      stage.setAttribute("data-playing", "");
      timer = setTimeout(showPoster, introDurationMs);
    }, { once: true });
    image.addEventListener("error", () => {
      if (motion !== image) return;
      unavailable = true;
      showPoster();
      if (replay) replay.hidden = true;
    }, { once: true });
    image.src = introFrames;
  }

  function syncPlayback() {
    if (replay) replay.hidden = reducedMotion.matches || unavailable;
    if (!canPlay()) showPoster();
    else if (!played && !motion) play();
  }

  replay?.addEventListener("click", play);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncPlayback();
  }).observe(stage);
  document.addEventListener("visibilitychange", syncPlayback);
  reducedMotion.addEventListener("change", syncPlayback);
  syncPlayback();
}
