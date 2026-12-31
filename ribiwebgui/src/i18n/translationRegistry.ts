export type PluginTranslationLocale = "en" | "ja";
export type PluginTranslationCatalogs = Readonly<Partial<Record<PluginTranslationLocale, Readonly<Record<string, string>>>>>;

export type WebTranslationModuleApi = Readonly<{
  registerTranslations(catalogs: PluginTranslationCatalogs): () => void;
}>;

type Translation = Readonly<{ source: string; text: string }>;
const catalogs = new Map<PluginTranslationLocale, Map<string, Translation[]>>([
  ["en", new Map()], ["ja", new Map()]
]);
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try { listener(); }
    catch (error) { console.error("Plugin translation observer failed.", error); }
  }
}

/** Keep the first active translation. Each owner can retire without reading another plugin's data. */
export function registerPluginTranslations(pluginId: string, values: PluginTranslationCatalogs): () => void {
  // Read each declaration once, before publishing anything. Even two activations
  // of the same bundle and dictionary own separate entries.
  const owned = Array.from(catalogs, ([locale, catalog]) => {
    const entries = Object.entries(values[locale] ?? {}).map(([source, text]) => {
      const previous = catalog.get(source)?.[0]?.text;
      if (previous !== undefined && previous !== text) {
        console.warn(`Translation conflict for ${pluginId}, ${locale}, ${source}; the active owner is retained.`);
      }
      return { source, text };
    });
    return { catalog, entries };
  });
  for (const { catalog, entries } of owned) {
    for (const entry of entries) {
      const active = catalog.get(entry.source);
      if (active) active.push(entry);
      else catalog.set(entry.source, [entry]);
    }
  }
  notify();
  return () => {
    if (!owned.length) return;
    for (const { catalog, entries } of owned) {
      for (const entry of entries) {
        const active = catalog.get(entry.source);
        if (!active) continue;
        const position = active.indexOf(entry);
        if (position === -1) continue;
        active.splice(position, 1);
        if (!active.length) catalog.delete(entry.source);
      }
    }
    owned.length = 0;
    notify();
  };
}

export function pluginTranslation(locale: PluginTranslationLocale, source: string): string | undefined {
  return catalogs.get(locale)?.get(source)?.[0]?.text;
}

export function onPluginTranslationsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
