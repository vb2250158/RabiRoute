import type { ThemeData } from "../../src/themePackage";
import { wallpaperDocument, wallpaperStyle } from "./visual";
import { readActiveTheme } from "./client";

export function watchWorkshopWallpaper(): () => void {
  if (typeof document === "undefined" || typeof matchMedia !== "function" || typeof MutationObserver === "undefined") return () => {};
  void import("./wallpaper.css");
  const root = document.documentElement;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const holder = document.createElement("div");
  holder.className = "rr-workshop-wall";
  holder.inert = true;
  holder.setAttribute("aria-hidden", "true");
  let controller: AbortController | undefined;
  let theme: ThemeData | undefined;
  let id = "";
  const clear = () => {
    holder.remove();
    holder.replaceChildren();
    if (root.dataset.workshopWallpaper === id) delete root.dataset.workshopWallpaper;
  };
  const render = () => {
    clear();
    const d = theme;
    if (!d || d.source === "off" || d.scope === "color") return;
    if (d.scope === "chat" && !/chat|agent-sessions|messages/.test(location.hash)) return;
    if (d.scope === "home" && !/^#?\/?(?:home|overview)?(?:\?|$)/.test(location.hash)) return;
    const content = d.source === "html" ? document.createElement("iframe") : document.createElement("img");
    if (content instanceof HTMLIFrameElement) {
      content.setAttribute("sandbox", "");
      content.referrerPolicy = "no-referrer";
      content.srcdoc = wallpaperDocument(d, reduced.matches || document.hidden);
      content.title = "Wallpaper";
      content.tabIndex = -1;
    } else {
      content.alt = "";
      content.src = d.image!;
    }
    Object.assign(content.style, wallpaperStyle(d));
    holder.append(content);
    document.body.prepend(holder);
    root.dataset.workshopWallpaper = id;
  };
  const onChange = () => {
    const next = /^user\.web-theme\.(workshop-[0-9a-f]{48})\.v1$/.exec(root.dataset.rabirouteThemeResource ?? "")?.[1];
    const requested = next ? "custom:" + next : "";
    if (requested === id) return;
    controller?.abort();
    clear();
    id = requested;
    theme = undefined;
    if (!id) return;
    const task = new AbortController();
    controller = task;
    void readActiveTheme(id, task.signal).then(pack => {
      if (!task.signal.aborted) {
        theme = pack?.theme;
        render();
      }
    }).catch(() => { /* The shared native palette remains available without a background. */ });
  };
  const observer = new MutationObserver(onChange);
  observer.observe(root, { attributes: true, attributeFilter: ["data-rabiroute-theme-resource"] });
  const visibility = () => { if (theme?.source === "html") render(); };
  const scope = () => { if (theme?.scope === "home" || theme?.scope === "chat") render(); };
  window.addEventListener("hashchange", scope);
  document.addEventListener("visibilitychange", visibility);
  reduced.addEventListener("change", visibility);
  onChange();
  return () => {
    controller?.abort();
    observer.disconnect();
    reduced.removeEventListener("change", visibility);
    window.removeEventListener("hashchange", scope);
    document.removeEventListener("visibilitychange", visibility);
    clear();
  };
}
