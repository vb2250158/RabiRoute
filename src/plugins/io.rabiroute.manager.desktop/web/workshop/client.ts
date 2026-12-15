import type { DesktopSettings } from "@shared/desktopSettingsContract";
import { desktopSettingsClient } from "../../../../../ribiwebgui/src/desktopSettingsClient";
import { nativeTheme } from "./visual";
import { verifyTheme, themeResourceId, type ThemeEntry, type ThemeLibrary, type ThemePack, type StartupSettings } from "./market";

const endpoint = "/api/desktop/theme-packages";
type ReadResult = { entry: ThemeEntry; text: string };

async function request<T>(path = "", method = "GET", payload?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + path, {
    method, signal, cache: "no-store",
    ...(payload ? { body: JSON.stringify(payload), headers: { "content-type": "application/json" } } : {})
  });
  const body = await response.json() as { code: number; data: T; message?: string };
  if (!response.ok || body.code !== 0) throw new Error(body.message || "HTTP " + response.status);
  return body.data;
}

export async function readActiveTheme(id: string, signal?: AbortSignal): Promise<ThemePack | null> {
  const result = await request<ReadResult>("?resource=" + encodeURIComponent(id), "GET", undefined, signal);
  if (!result.entry || themeResourceId(result.entry.sha256) !== id) return null;
  return (await verifyTheme(result.text, result.entry)).pack;
}

export function desktopLibrary(
  current: () => string, onSaved: (settings: DesktopSettings) => Promise<void>
): ThemeLibrary {
  return {
    current,
    startup() { return request<StartupSettings>("/startup"); },
    customize(personal, previous) { return request<StartupSettings>("/startup", "PUT", { personal, previous }); },
    async list() { return (await request<{ themes: ThemeEntry[] }>()).themes; },
    async read(entry) {
      const { text } = await request<ReadResult>("?sha256=" + entry.sha256);
      return verifyTheme(text, entry);
    },
    async install({ entry, text }) {
      const { sha256, archive } = entry;
      await request("", "PUT", { sha256, archive, text });
    },
    async remove(entry) {
      await request("?sha256=" + entry.sha256, "DELETE");
      desktopSettingsClient.invalidateRead();
      await onSaved(await desktopSettingsClient.read());
    },
    async apply(file) {
      const sha256 = file.entry.sha256;
      const palette = nativeTheme(file.pack, sha256, matchMedia("(prefers-color-scheme: dark)").matches);
      const saved = await request<DesktopSettings>("/apply", "POST", { sha256, palette, previous: current() });
      desktopSettingsClient.invalidateRead();
      await onSaved(saved);
    },
    async reset() {
      await onSaved(await desktopSettingsClient.update({ theme: "system", webTheme: "system" }));
    },
    async draft() {
      const selected = current();
      if (selected.startsWith("custom:workshop-")) return readActiveTheme(selected);
      const custom = (await desktopSettingsClient.read()).customThemes.find(item => item.id === selected);
      if (!custom) return null;
      return {
        type: "rabiroute-theme-v1", themeId: "local.palette-" + selected.slice(7, 31),
        name: custom.name, author: "Rabi", description: "", version: "1.0.0",
        theme: { source: "off", mode: custom.baseTheme, auto: false, manual: custom.colors.accent,
          colors: [custom.colors.accent, custom.colors.accentStrong, custom.colors.heading, custom.colors.surface],
          opacity: custom.styles.glassOpacity, native: { colors: { ...custom.colors }, styles: { ...custom.styles } } }
      };
    }
  };
}
