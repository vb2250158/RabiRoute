import introClip from "./media/rabi-hero-h3.mp4";

export function setupHeroMotion(reducedMotion) {
  const stage = document.querySelector("[data-hero-stage]");
  const video = stage?.querySelector("[data-hero-clip]");
  const replay = document.querySelector("[data-hero-replay]");
  if (!video || !replay) return;

  let visible = false;
  let completed = false;
  video.muted = true;

  function syncPlayback() {
    replay.hidden = reducedMotion.matches || Boolean(video.error);
    if (reducedMotion.matches) stage.removeAttribute("data-playing");
    if (!visible || document.hidden || reducedMotion.matches || completed || video.error) {
      video.pause();
      return;
    }
    if (!video.getAttribute("src")) video.src = introClip;
    video.play().catch(error => {
      if (error.name !== "AbortError") stage.removeAttribute("data-playing");
    });
  }

  video.addEventListener("playing", () => {
    if (!reducedMotion.matches) stage.setAttribute("data-playing", "");
  });
  video.addEventListener("ended", () => {
    completed = true;
    stage.removeAttribute("data-playing");
  });
  video.addEventListener("error", () => {
    stage.removeAttribute("data-playing");
    replay.hidden = true;
  });
  replay.addEventListener("click", () => {
    completed = false;
    video.currentTime = 0;
    syncPlayback();
  });

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncPlayback();
  }).observe(stage);
  document.addEventListener("visibilitychange", syncPlayback);
  reducedMotion.addEventListener("change", syncPlayback);
  syncPlayback();
}
