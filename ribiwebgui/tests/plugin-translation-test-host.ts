import fs from "node:fs";
import { registerPluginTranslations } from "../src/i18n/translationRegistry";

/** Tests of product copy activate the same source catalogs used by the real Web entries. */
export async function registerSourcePluginTranslations(): Promise<() => void> {
  const root = new URL("../../src/plugins/", import.meta.url);
  const disposers: Array<() => void> = [];
  for (const directory of fs.readdirSync(root)) {
    const entry = new URL(`${directory}/web/translations.ts`, root);
    if (!fs.existsSync(entry)) continue;
    const source = await import(entry.href);
    const catalog = source.pluginTranslations ?? source.translations;
    if (!catalog) throw new Error(`Missing Web translation catalog export for ${directory}`);
    disposers.push(registerPluginTranslations(directory, catalog));
  }
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}
