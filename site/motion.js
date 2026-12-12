// 滚动显现、指针高光、数字滚动和标签指示器。全部遵循系统的「减少动态效果」设置。

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export function setupReveal() {
  const items = [...document.querySelectorAll("[data-reveal]")];
  if (!items.length) return;

  // 只有脚本确实运行到这里，元素才先隐藏再显现；脚本失败时页面内容保持可见。
  document.documentElement.classList.add("reveal-ready");
  if (reducedMotion.matches) {
    for (const item of items) item.classList.add("is-in");
    return;
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-in");
      observer.unobserve(entry.target);
    }
  }, { rootMargin: "0px 0px -10% 0px", threshold: .05 });
  for (const item of items) observer.observe(item);
}

// 卡片边框的指针高光：只更新两个 CSS 变量，位置跟随指针。
export function setupSpotlight() {
  document.addEventListener("pointermove", event => {
    if (!(event.target instanceof Element)) return;
    const card = event.target.closest(".spot");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    card.style.setProperty("--my", `${event.clientY - rect.top}px`);
  }, { passive: true });
}

export function countUp(element, value) {
  if (reducedMotion.matches) {
    element.textContent = String(value);
    return;
  }
  const duration = 900;
  const start = performance.now();
  const tick = now => {
    const progress = Math.min(1, (now - start) / duration);
    element.textContent = String(Math.round(value * (1 - Math.pow(1 - progress, 3))));
    if (progress < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// 标签指示器：按当前选中项的实际位置滑动，宽屏单行和窄屏多行都适用。
export function setupTabIndicator(container) {
  const indicator = container?.querySelector(".tab-indicator");
  if (!indicator) return { move() {} };

  const selected = () => container.querySelector("[aria-selected='true']");
  const place = tab => {
    if (!tab) return;
    indicator.style.setProperty("--ix", `${tab.offsetLeft}px`);
    indicator.style.setProperty("--iy", `${tab.offsetTop}px`);
    indicator.style.setProperty("--iw", `${tab.offsetWidth}px`);
    indicator.style.setProperty("--ih", `${tab.offsetHeight}px`);
  };

  place(selected());
  // 首次定位不带过渡，避免从左上角滑入。
  requestAnimationFrame(() => indicator.classList.add("is-ready"));
  new ResizeObserver(() => place(selected())).observe(container);
  return { move: place };
}
