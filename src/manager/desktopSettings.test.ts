import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  normalizeDesktopPetBubbleStyle,
  DEFAULT_SCREENSHOT_TEXT_STYLE,
  DEFAULT_SCREENSHOT_CLIPBOARD_SHORTCUT,
  DEFAULT_SCREENSHOT_SHORTCUT,
  normalizeDesktopSettings
} from "../shared/desktopSettingsContract.js";
import { DesktopSettingsStore, DesktopSettingsStorageError, writeDesktopSettingsPayload } from "./desktopSettings.js";

test("screenshot target and voice preference survive separate partial writes and a new store", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "screenshot-preferences-"));
  try {
    const file = path.join(root, "settings.json"), store = new DesktopSettingsStore(file);
    assert.equal(store.read().screenshotComposer.voiceInputEnabled, false);
    const target = { kind: "agent", provider: "workbuddy", threadId: "full-stable-session-id", cwd: "C:/workspace" };
    writeDesktopSettingsPayload(store, { screenshotComposer: { lastTarget: target } }, () => {});
    writeDesktopSettingsPayload(store, { screenshotComposer: { voiceInputEnabled: true } }, () => {});
    writeDesktopSettingsPayload(store, { theme: "dark", screenshot: { autoCopy: false } }, () => {});
    const restored = new DesktopSettingsStore(file).read();
    assert.deepEqual(restored.screenshotComposer, { voiceInputEnabled: true, lastTarget: target });
    assert.equal(restored.screenshot.autoCopy, false);
    assert.equal(restored.theme, "dark");
    assert.equal(normalizeDesktopSettings({ screenshotComposer: { lastTarget: { ...target, threadId: "bad\u0000id" } } }).screenshotComposer.lastTarget, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("bubble appearance is safe, persona-scoped and survives Manager storage", () => {
  const normalized = normalizeDesktopPetBubbleStyle({ skin: "unknown", fontSize: Infinity, maxWidth: 9999,
    textColor: "url(file:///private)", fontFamily: "hello\u0000font", displaySeconds: -1, opacity: 0 });
  assert.equal(normalized.skin, "cat-paw");
  assert.equal(normalized.fontSize, 14);
  assert.equal(normalized.maxWidth, 480);
  assert.equal(normalized.textColor, "#504650");
  assert.equal(normalized.fontFamily, "hellofont");
  assert.equal(normalized.displaySeconds, 2);
  assert.equal(normalized.opacity, .5);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pet-bubble-style-"));
  try {
    const file = path.join(root, "settings.json");
    const store = new DesktopSettingsStore(file);
    store.write({ pets: { first: { packId: "sample", bubbleStyle: { maxWidth: 400, textColor: "#123456", skin: "plain" } },
      second: { packId: "sample" } } });
    const restored = new DesktopSettingsStore(file).read();
    assert.equal(restored.pets.first!.bubbleStyle.maxWidth, 400);
    assert.equal(restored.pets.first!.bubbleStyle.textColor, "#123456");
    assert.equal(restored.pets.second!.bubbleStyle.maxWidth, 320);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("desktop settings keep the safe default while preserving an explicit F3 binding", () => {
  assert.deepEqual(normalizeDesktopSettings({ screenshot: {
    enabled: true,
    shortcut: "  Ctrl+Alt+S  ",
    clipboardShortcut: " F3 ",
    autoCopy: false
  }, autostart: true }), {
    screenshotComposer: { voiceInputEnabled: false, lastTarget: null },
    lastRoleSelection: null,
    screenshot: { enabled: true, shortcut: "Ctrl+Alt+S", clipboardShortcut: "F3", autoCopy: false, textStyle: DEFAULT_SCREENSHOT_TEXT_STYLE },
    autostart: true,
    theme: "system",
    webTheme: "system",
    customThemes: [],
    pets: {}
  });
  assert.equal(normalizeDesktopSettings({}).screenshot.shortcut, DEFAULT_SCREENSHOT_SHORTCUT);
  assert.equal(normalizeDesktopSettings({ screenshot: { clipboardShortcut: "F3" } }).screenshot.clipboardShortcut, "F3");
  assert.equal(normalizeDesktopSettings({}).screenshot.clipboardShortcut, DEFAULT_SCREENSHOT_CLIPBOARD_SHORTCUT);
  assert.equal(normalizeDesktopSettings({}).screenshot.autoCopy, true);
});

test("desktop settings accept only the shared theme values", () => {
  assert.equal(normalizeDesktopSettings({ theme: "dark" }).theme, "dark");
  assert.equal(normalizeDesktopSettings({ theme: "light" }).theme, "light");
  assert.equal(normalizeDesktopSettings({ theme: "system" }).theme, "system");
  assert.equal(normalizeDesktopSettings({ theme: "midnight" }).theme, "system");
  assert.equal(normalizeDesktopSettings({ theme: "custom:missing-theme" }).theme, "system");
});

test("desktop settings migrate Web theme selection into Manager-owned state", () => {
  assert.equal(normalizeDesktopSettings({ theme: "dark" }).webTheme, "dark");
  assert.equal(normalizeDesktopSettings({ theme: "dark", webTheme: "trusted.solarized" }).webTheme, "trusted.solarized");
  assert.equal(normalizeDesktopSettings({ webTheme: "../../bad theme" }).webTheme, "system");
  assert.equal(normalizeDesktopSettings({ webTheme: "custom:missing-theme" }).webTheme, "system");
});

test("desktop settings normalize custom themes and keep a valid custom selection", () => {
  const theme = {
    id: "custom:night-rain-01",
    name: " 夜雨绿 ",
    baseTheme: "dark",
    colors: { accent: "#12AB34", success: "invalid" },
    styles: { cornerRadius: 99, shadow: "none", glassOpacity: 10 }
  };
  const settings = normalizeDesktopSettings({ theme: theme.id, customThemes: [theme] });
  assert.equal(settings.theme, theme.id);
  assert.equal(settings.webTheme, theme.id);
  assert.equal(settings.customThemes[0]?.name, "夜雨绿");
  assert.equal(settings.customThemes[0]?.colors.accent, "#12ab34");
  assert.equal(settings.customThemes[0]?.colors.success, "#4ade80");
  assert.deepEqual(settings.customThemes[0]?.styles, { cornerRadius: 24, shadow: "none", glassOpacity: 70 });
});

test("desktop settings store writes and reads the single host settings file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-desktop-settings-"));
  const filePath = path.join(root, "settings.json");
  try {
    const store = new DesktopSettingsStore(filePath);
    assert.equal(store.read().screenshot.enabled, false);
    store.write({ screenshot: { enabled: true, shortcut: "Ctrl+Shift+S", clipboardShortcut: "F3", autoCopy: false }, autostart: true });
    assert.deepEqual(store.read(), {
      screenshotComposer: { voiceInputEnabled: false, lastTarget: null },
      lastRoleSelection: null,
      screenshot: { enabled: true, shortcut: "Ctrl+Shift+S", clipboardShortcut: "F3", autoCopy: false, textStyle: DEFAULT_SCREENSHOT_TEXT_STYLE },
      autostart: true,
      theme: "system",
      webTheme: "system",
      customThemes: [],
      pets: {}
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("desktop settings keep persona-scoped pet bindings bounded and isolated", () => {
  const settings = normalizeDesktopSettings({ pets: {
    YeYu: {
      enabled: true,
      packId: "yeyu-library-default",
      scale: 9,
      opacity: 0,
      placement: { screen: "DISPLAY-2", xRatio: 0.25, yRatio: 0.75 },
      fpsCap: 24
    },
    "../Other": { enabled: true }
  } });
  assert.deepEqual(Object.keys(settings.pets), ["YeYu"]);
  assert.equal(settings.pets.YeYu?.scale, 2);
  assert.equal(settings.pets.YeYu?.opacity, 0.2);
  assert.equal(settings.pets.YeYu?.placement?.screen, "DISPLAY-2");
  assert.equal(settings.pets.YeYu?.fpsCap, 24);
  assert.equal(settings.pets.YeYu?.conversationBubblesEnabled, true);
  assert.equal(settings.pets.YeYu?.companionBubblesEnabled, true);
  assert.equal(settings.pets.YeYu?.systemBubblesEnabled, true);
});

test("desktop pet bubble preferences survive storage independently of the master switch", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-pet-bubbles-"));
  try {
    const store = new DesktopSettingsStore(path.join(root, "settings.json"));
    store.write({ pets: { sample: { bubbleEnabled: false, conversationBubblesEnabled: false,
      companionBubblesEnabled: false, systemBubblesEnabled: true, workBubblesEnabled: true,
      workBubbleProgress: "hidden", workBubbleOpenSession: false, workBubbleResultSeconds: 0 } } });
    const binding = store.read().pets.sample!;
    assert.equal(binding.bubbleEnabled, false);
    assert.equal(binding.conversationBubblesEnabled, false);
    assert.equal(binding.companionBubblesEnabled, false);
    assert.equal(binding.systemBubblesEnabled, true);
    assert.equal(binding.workBubblesEnabled, true);
    assert.equal(binding.workBubbleProgress, "hidden");
    assert.equal(binding.workBubbleOpenSession, false);
    assert.equal(binding.workBubbleResultSeconds, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("desktop settings disable legacy pet bindings that have no runnable pack", () => {
  const settings = normalizeDesktopSettings({ pets: {
    YeYu: { enabled: true, packId: "" }
  } });

  assert.equal(settings.pets.YeYu?.enabled, false);
  assert.equal(settings.pets.YeYu?.packId, "");
});

test("pet random waiting ranges survive storage by scene and accept a reset", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-pet-random-wait-"));
  try {
    const file = path.join(root, "settings.json");
    const store = new DesktopSettingsStore(file);
    store.write({ pets: { sample: { randomIdleIntervals: {
      daily: { min: 0, max: 36 }, "mode:work": { min: 40, max: 30 },
      "mode:custom-focus": { min: 15, max: 3601 }, "mode:broken": { min: "5", max: 50 },
      "mode:watch": { unit: "loops", min: 0, max: 3.2 }, constructor: { min: 5, max: 10 }
    } }, other: {} } });
    const restored = new DesktopSettingsStore(file).read().pets;
    assert.deepEqual(restored.sample!.randomIdleIntervals, {
      "mode:watch": { unit: "loops", min: 1, max: 3 }, daily: { min: 5, max: 36 }, "mode:work": { min: 40, max: 40 }, "mode:custom-focus": { min: 15, max: 3600 }
    });
    assert.deepEqual(restored.other!.randomIdleIntervals, {});
    store.write({ pets: { sample: { randomIdleIntervals: {} } } });
    assert.deepEqual(new DesktopSettingsStore(file).read().pets.sample!.randomIdleIntervals, {});
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("pet wandering settings survive storage, bound waiting and preserve explicit empty corners", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-pet-wander-"));
  try {
    const store = new DesktopSettingsStore(path.join(root, "settings.json"));
    store.write({ pets: { sample: { packId: "walk-pack", enabled: true, wanderEnabled: true,
      wanderToActiveWindow: true, wanderCorners: ["top-left", "top-left", "invalid"],
      wanderWaitMinSeconds: 120, wanderWaitMaxSeconds: 10, walkSpeedPercent: 180, runSpeedPercent: 175 } } });
    const binding = store.read().pets.sample!;
    assert.equal(binding.wanderEnabled, true);
    assert.equal(binding.wanderToActiveWindow, true);
    assert.deepEqual(binding.wanderCorners, ["top-left"]);
    assert.equal(binding.wanderWaitMaxSeconds, 120);
    assert.equal(binding.walkSpeedPercent, 180);
    assert.equal(binding.runSpeedPercent, 175);
    assert.deepEqual(normalizeDesktopSettings({ pets: { sample: { wanderCorners: [] } } }).pets.sample!.wanderCorners, []);
    const legacy = normalizeDesktopSettings({ pets: { sample: {} } }).pets.sample!;
    assert.equal(legacy.wanderEnabled, false);
    assert.equal(legacy.walkSpeedPercent, 100);
    assert.equal(legacy.runSpeedPercent, 100);
    const bounded = normalizeDesktopSettings({ pets: { sample: { walkSpeedPercent: 0, runSpeedPercent: 500 } } }).pets.sample!;
    assert.equal(bounded.walkSpeedPercent, 25);
    assert.equal(bounded.runSpeedPercent, 400);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("autostart configuration distinguishes missing settings from unreadable saved settings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-desktop-autostart-state-"));
  const filePath = path.join(root, "settings.json");
  try {
    const store = new DesktopSettingsStore(filePath);
    assert.equal(store.autostartConfigured(), false);
    fs.writeFileSync(filePath, "{broken", "utf8");
    assert.throws(() => store.autostartConfigured(), DesktopSettingsStorageError);
    fs.writeFileSync(filePath, JSON.stringify({ theme: "dark" }), "utf8");
    assert.equal(store.autostartConfigured(), false);
    store.write({ autostart: false });
    assert.equal(store.autostartConfigured(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("corrupt or unreadable desktop settings cannot be replaced by a default save", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-settings-corrupt-")), file = path.join(root, "settings.json");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new DesktopSettingsStore(file);
  for (const raw of ["{broken", "null", "[]"]) {
    fs.writeFileSync(file, raw);
    assert.throws(() => store.read(), DesktopSettingsStorageError);
    assert.throws(() => store.write({ theme: "light" }), DesktopSettingsStorageError);
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
  fs.writeFileSync(file, '{"theme":"dark"}');
  const denied = t.mock.method(fs, "readFileSync", () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
  assert.throws(() => store.read(), DesktopSettingsStorageError);
  assert.throws(() => store.write({ theme: "light" }), DesktopSettingsStorageError);
  denied.mock.restore();
  assert.equal(fs.readFileSync(file, "utf8"), '{"theme":"dark"}');
});


test("last role selection is persisted by the desktop settings owner", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "role-selection-"));
  try {
    const file = path.join(root, "settings.json");
    const store = new DesktopSettingsStore(file);
    store.write({ lastRoleSelection: { roleId: "夜雨", sourceDeviceId: "remote-pc" }, theme: "dark" });
    const restored = new DesktopSettingsStore(file).read();
    assert.deepEqual(restored.lastRoleSelection, { roleId: "夜雨", sourceDeviceId: "remote-pc" });
    assert.equal(restored.theme, "dark");
    assert.equal(normalizeDesktopSettings({ lastRoleSelection: { roleId: "../bad", sourceDeviceId: "" } }).lastRoleSelection, null);
    assert.equal(normalizeDesktopSettings({ lastRoleSelection: { roleId: "Valid", sourceDeviceId: "bad\u0000id" } }).lastRoleSelection, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("screenshot text defaults, validation and cold read after a shortcut change", () => {
  const original = normalizeDesktopSettings({}).screenshot.textStyle;
  assert.deepEqual(original, { fontSize: 20, color: "#D92035", bold: true, outline: true, shadow: false });
  const textStyle = { fontSize: 24, color: "#FFEE00", bold: false, outline: true, shadow: true };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "screenshot-text-"));
  try {
    const file = path.join(root, "settings.json");
    const store = new DesktopSettingsStore(file);
    writeDesktopSettingsPayload(store, { screenshot: { textStyle } }, () => {});
    writeDesktopSettingsPayload(store, { screenshot: { enabled: true } }, () => {});
    assert.deepEqual(new DesktopSettingsStore(file).read().screenshot.textStyle, textStyle);
    writeDesktopSettingsPayload(store, { screenshot: { textStyle: { outline: false } } }, () => {});
    assert.deepEqual(new DesktopSettingsStore(file).read().screenshot.textStyle, { ...textStyle, outline: false });
    assert.deepEqual(normalizeDesktopSettings({ screenshot: { textStyle: { fontSize: 999, color: "bad" } } }).screenshot.textStyle,
      { ...original, fontSize: 28 });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
