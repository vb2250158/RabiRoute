import { BRIDGE, MENU_TITLE, SOURCE_PATTERNS, readSelection, validHandoff } from "./selection.mjs";

const MENU = "rabi-personal-dm";
const MAX_AGE_MS = 120000;
const key = tabId => "capture:" + String(tabId);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: MENU, title: MENU_TITLE, contexts: ["selection"], documentUrlPatterns: SOURCE_PATTERNS });
});

chrome.contextMenus.onClicked.addListener(info => {
  if (info.menuItemId !== MENU) return;
  const capture = readSelection(info, crypto.randomUUID(), Date.now());
  if (!capture) return;
  void openBridge(capture);
});

async function openBridge(capture) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url: "about:blank" });
    if (tab.id === undefined) return;
    await chrome.storage.session.set({ [key(tab.id)]: capture });
    await chrome.tabs.update(tab.id, { url: BRIDGE + "/#capture=" + capture.id });
  } catch {
    if (tab?.id !== undefined) await chrome.storage.session.remove(key(tab.id)).catch(() => {});
  }
}

chrome.tabs.onRemoved.addListener(tabId => { void chrome.storage.session.remove(key(tabId)).catch(() => {}); });

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.type !== "rabi-selected-text" || typeof request.id !== "string" ||
      sender.id !== chrome.runtime.id || sender.tab?.id === undefined || !validHandoff(sender.url)) return false;
  const captureKey = key(sender.tab.id);
  void (async () => {
    const capture = (await chrome.storage.session.get(captureKey))[captureKey];
    if (!capture || capture.id !== request.id) { respond(undefined); return; }
    await chrome.storage.session.remove(captureKey);
    respond(Date.now() - capture.time <= MAX_AGE_MS ? capture : undefined);
  })().catch(() => respond(undefined));
  return true;
});
