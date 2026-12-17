import { onBeforeUnmount, onMounted, type Ref } from "vue";
import { webAssetUrl } from "../webRelease";

// Only presentation values cross document boundaries. Reports need no Manager URL or user preferences.
const tokens = [
  "canvas", "surface", "surface-glass", "subtle", "input", "text", "heading", "muted", "border",
  "accent-text", "accent-strong", "on-accent-strong", "accent-surface", "success-text", "warning-text",
  "warning-surface", "warning-border", "error-text", "info-text", "radius-l", "radius-m"
];

function currentTheme() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const values = Object.fromEntries(tokens.map(key => [key, style.getPropertyValue("--rr-" + key).trim()]));
  return { scheme: root.dataset.rabirouteTheme, values };
}

function watchTheme(refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "data-rabiroute-theme", "data-rabiroute-theme-resource"]
  });
  return () => observer.disconnect();
}

/** The same relay origin may serve multiple computers. Scope each report to its WebGUI path. */
export function useReportTheme() {
  const channels: BroadcastChannel[] = [];
  let stop: (() => void) | undefined;
  onMounted(() => {
    if (typeof BroadcastChannel === "undefined" || location.origin === "null") return;
    // Older plugins still open reports relative to the page, without a revision.
    const paths = new Set([".", webAssetUrl(".")].map(url => new URL(url, document.baseURI).pathname));
    for (const path of paths) {
      const channel = new BroadcastChannel("rabiroute:report:" + path);
      channel.onmessage = event => { if (event.data === "theme?") channel.postMessage(currentTheme()); };
      channels.push(channel);
    }
    stop = watchTheme(() => {
      const theme = currentTheme();
      for (const channel of channels) channel.postMessage(theme);
    });
  });
  onBeforeUnmount(() => {
    stop?.();
    for (const channel of channels) channel.close();
  });
}

/** A trusted same-origin tool opts in on load. Leave its media and user-authored frames alone. */
export function useFrameTheme(frame: Ref<HTMLIFrameElement | undefined>, rules: string) {
  let stop: (() => void) | undefined;
  function sync() {
    const root = frame.value?.contentDocument?.documentElement;
    if (!root) return;
    const { scheme, values } = currentTheme();
    root.style.colorScheme = scheme ?? "normal";
    for (const [key, value] of Object.entries(values)) root.style.setProperty("--rr-" + key, value);
  }
  onBeforeUnmount(() => stop?.());
  return () => {
    const doc = frame.value?.contentDocument;
    if (!doc?.head) return;
    const style = doc.createElement("style");
    style.textContent = rules;
    doc.head.appendChild(style);
    sync();
    stop ??= watchTheme(sync);
  };
}
