function webReleaseRevision(): string {
  const revision = (typeof document === "undefined" ? null : document.documentElement?.getAttribute("data-rabi-web-release"))
    ?? (typeof location === "undefined" ? null : location.pathname.match(/^\/_rabiroute\/web\/([a-f0-9]{64})\/.+$/)?.[1]);
  return revision && /^[a-f0-9]{64}$/.test(revision) ? revision : "";
}

export function webReleaseQuery(): string {
  const revision = webReleaseRevision();
  return revision ? `?webRelease=${revision}` : "";
}

/** Resolve a bundled public asset relative to this WebGUI, including its relay prefix. */
export function webAssetUrl(path: string): string {
  const revision = webReleaseRevision();
  if (!revision || typeof document === "undefined") return path;
  const base = new URL(".", document.baseURI);
  base.pathname = base.pathname.replace(/\/_rabiroute\/web\/[a-f0-9]{64}\/web\/$/, "/");
  return new URL(`_rabiroute/web/${revision}/web/${path}`, base).href;
}

export function webBrandIconUrl(): string {
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? "/assets/rabiroute-icon.png";
}
