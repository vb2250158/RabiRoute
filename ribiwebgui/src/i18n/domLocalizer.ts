import { LOCALE_CHANGED_EVENT, resolveLocale, type AppLocale, translateText } from "./index";
import { createFrameBudgetTreeScheduler } from "./frameBudgetTreeScheduler";

const localizedAttributes = ["aria-label", "placeholder", "title"] as const;
type LocalizedValue = { source: string; rendered: string };
const originalText = new WeakMap<Text, LocalizedValue>();
const originalAttributes = new WeakMap<Element, Map<string, LocalizedValue>>();

// Reused Vue nodes can change while a plugin registers translations or a frame is queued.
// Restore a source only while the node still contains our own last rendering.
function localizeValue(current: string, previous: LocalizedValue | undefined, locale: AppLocale): LocalizedValue {
  const source = previous?.rendered === current ? previous.source : current;
  return { source, rendered: translateText(source, locale) };
}
const skippedTags = new Set(["SCRIPT", "STYLE", "CODE", "PRE", "TEXTAREA"]);

function shouldSkip(element: Element | null): boolean {
  if (!element) return false;
  if (skippedTags.has(element.tagName)) return true;
  if (element.closest("[data-no-i18n]")) return true;
  return element instanceof HTMLElement && element.isContentEditable;
}

function localizeTextNode(node: Text, locale: AppLocale): void {
  if (shouldSkip(node.parentElement)) return;
  const current = node.nodeValue || "";
  const value = localizeValue(current, originalText.get(node), locale);
  originalText.set(node, value);
  if (current !== value.rendered) node.nodeValue = value.rendered;
}

function localizeAttributes(element: Element, locale: AppLocale): void {
  if (shouldSkip(element)) return;
  let originals = originalAttributes.get(element);
  if (!originals) {
    originals = new Map<string, LocalizedValue>();
    originalAttributes.set(element, originals);
  }
  for (const attribute of localizedAttributes) {
    const current = element.getAttribute(attribute);
    if (current == null) { originals.delete(attribute); continue; }
    const value = localizeValue(current, originals.get(attribute), locale);
    originals.set(attribute, value);
    if (current !== value.rendered) element.setAttribute(attribute, value.rendered);
  }
}

function localizeNode(node: Node, locale: AppLocale): void {
  if (node.nodeType === Node.TEXT_NODE) localizeTextNode(node as Text, locale);
  else if (node instanceof Element) localizeAttributes(node, locale);
}

export function installDomLocalizer(): () => void {
  let locale = resolveLocale(document.documentElement.lang, document.documentElement.lang);
  const scheduler = createFrameBudgetTreeScheduler<Node>({
    process: node => localizeNode(node, locale),
    children: node => {
      if (node instanceof Element && shouldSkip(node)) return [];
      return Array.from(node.childNodes);
    },
    schedule: callback => window.requestAnimationFrame(callback),
    cancel: handle => window.cancelAnimationFrame(handle),
    now: () => performance.now(),
    budgetMs: 4,
    maxNodesPerFrame: 200
  });
  const apply = () => scheduler.enqueue(document.body);
  const observer = new MutationObserver((records) => {
    if (locale === "zh-CN") return;
    for (const record of records) {
      if (record.type === "characterData" || record.type === "attributes") {
        scheduler.enqueue(record.target);
        continue;
      }
      for (const node of record.addedNodes) scheduler.enqueue(node);
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...localizedAttributes]
  });
  const onLocaleChanged = (event: Event) => {
    const next = (event as CustomEvent<AppLocale>).detail;
    if (locale === "zh-CN" && next === locale) return;
    locale = next;
    scheduler.clear();
    apply();
  };
  window.addEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
  if (locale !== "zh-CN") apply();
  return () => {
    observer.disconnect();
    scheduler.dispose();
    window.removeEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
  };
}
