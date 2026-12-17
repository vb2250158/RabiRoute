import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const plugin = (path: string) => read("src/plugins/io.rabiroute.manager." + path);
const report = read("ribiwebgui/public/reports/rabispeech-model-benchmark.html");
const template = read("src/plugins/rabi-speech/benchmarks/report-template.html");
const themeScript = (html: string) => html.match(/<script>([^]*?)<\/script>/)?.[1];

test("audio editor, speed and duration controls, and speech meters use the active palette", () => {
  const params = read("ribiwebgui/src/components/TtsModelParameters.vue");
  const editor = plugin("video/web/components/AudioPromptEditor.vue");
  const wave = plugin("speech/web/components/SpeechLevelWaveform.vue");
  for (const component of [params, editor, wave]) {
    assert.doesNotMatch(component, /#[a-f0-9]{3,8}\b|rgba?\(\s*\d/iu);
    assert.match(component, /var\(--rr-muted\)/);
  }
  for (const component of [params, plugin("video/web/pages/VideoPage.vue"), read("ribiwebgui/src/components/SpeechParameterSlider.vue")]) {
    assert.doesNotMatch(component, /<v-slider\b[^>]*(?:color="white"|track-color="(?:on-surface|grey-))/);
  }
  const workbench = plugin("video/web/pages/VideoPage.vue");
  assert.doesNotMatch(workbench, /<style[^>]*\bsrc=[^>]*>\s*\.note-hint/);
  assert.match(workbench, /\.note-input:focus-visible\s*\{[^}]*var\(--rr-accent-text\)/);
  assert.match(editor, /:focus-visible/);
  assert.match(wave, /var\(--rr-success-text\)/);
  assert.match(plugin("performance/web/pages/PerformancePage.vue"), /<v-switch[^>]+color="success"[^>]+开启性能记录/);
});

test("published and regenerated speech reports share the scoped live theme and preserve an offline fallback", () => {
  const client = themeScript(report);
  assert.ok(client);
  assert.equal(themeScript(template), client);
  assert.match(template, /__RABISPEECH_REPORT_PAYLOAD__/);
  assert.match(report, /color-scheme: light dark/);
  const changes = new Map<string,string>();
  const events = new Map<string, (event?: unknown) => void>();
  const messages: unknown[] = [];
  let receive: (event: unknown) => void = () => assert.fail("no report channel");
  class Channel {
    constructor(readonly name: string) { assert.equal(name, "rabiroute:report:/manage/fixture/device/"); }
    set onmessage(callback: typeof receive) { receive = callback; }
    postMessage(data: unknown) { messages.push(data); }
    close() { messages.push("closed"); }
  }
  const style = { colorScheme: "", setProperty: (k: string, v: string) => changes.set(k, v) };
  const target = {
    document: { documentElement: { style } }, URL, BroadcastChannel: Channel,
    addEventListener: (type: string, handler: () => void) => events.set(type, handler)
  };
  vm.runInNewContext(client, { ...target, location: new URL("file:///offline.html") });
  assert.equal(messages.length, 0);
  vm.runInNewContext(client, { ...target, location: new URL("https://example.test/manage/fixture/device/reports/benchmark.html#tts") });
  assert.deepEqual(messages, ["theme?"]);
  receive({ data: { scheme: "dark", values: { text: "#abcdef", "radius-l": "9px", surface: "url(example)" } } });
  assert.equal(style.colorScheme, "dark");
  assert.equal(changes.get("--rr-text"), "#abcdef");
  assert.equal(changes.get("--rr-radius-l"), "9px");
  assert.equal(changes.has("--rr-surface"), false);
  events.get("pagehide")?.();
  events.get("pageshow")?.({ persisted: true });
  assert.deepEqual(messages, ["theme?", "closed", "theme?"]);
});
