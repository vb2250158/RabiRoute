import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const shared = 'shared/resources/web/';
const android = 'android/app/src/main/';
const kotlin = name => read(android + 'java/com/rabi/link/' + name + '.kt');
const ios = 'ios/RabiLinkPhone/';
const catalog = JSON.parse(read(shared + 'mobile-platform.json'));
const settings = catalog.settings.flatMap(group => group.items);
const tabs = catalog.tabs.map(tab => tab.id);
const screens = read(ios + 'PhoneScreens.swift');
const main = kotlin('MainActivity');

test('dashboard fallback avatar matches both native sign-in marks', () => {
  const png = path => readFileSync(new URL('../../' + path, import.meta.url)).toString('base64');
  const androidMark = png(android + 'res/drawable-nodpi/rabiroute_icon.png');
  const iphoneMark = png(ios + 'Assets.xcassets/BrandMark.imageset/BrandMark.png');
  assert.ok(iphoneMark === androidMark, 'native brand marks differ');
  const illustrations = read(shared + 'mobile-illustrations.js');
  assert.ok(illustrations.includes("const rabi = 'data:image/png;base64," + androidMark + "'"),
    'refresh the dashboard account mark when updating the sign-in artwork');
});

test('both native shells bundle the same catalog, pages and navigation', () => {
  assert.equal(catalog.version, 1);
  assert.deepEqual(tabs, ['home', 'messages', 'assistant', 'agent-services', 'settings']);
  assert.equal(new Set(catalog.quick).size, catalog.quick.length);
  assert.equal(new Set(settings.map(row => row.id)).size, settings.length);
  assert.deepEqual(settings.filter(row => row.platforms).map(row => [row.id, row.platforms]),
    [['widgets', ['android']], ['screenShare', ['android']]]);
  assert.match(kotlin('MobilePlatform'), /web\/mobile-platform\.json/);
  assert.match(kotlin('RabiBottomNavigation'), /MobilePlatform\.load\(context\)\.tabs/);
  assert.match(kotlin('MobileDashboard'), /MobilePlatform\.load\(context\)\.quick/);
  assert.match(main, /MobilePlatform\.load\(this\)\.settings/);
  const platform = read(ios + 'PhonePlatform.swift');
  assert.match(platform, /forResource: "mobile-platform", withExtension: "json"/);
  assert.match(platform, /ForEach\(catalog\.tabs\)/);
  assert.match(platform, /catalog\.settings\.compactMap/);
  assert.match(screens, /"launchActions": catalog\.launchActions/);
  assert.match(screens, /"nativeNavigation": true/);
  assert.match(read('ios/RabiLinkPhone.xcodeproj/project.pbxproj'), /\.\.\/shared\/resources\/web/);
});

test('every quick action and visible setting has a native destination or inline control', () => {
  const dashboard = read(shared + 'mobile-dashboard.js');
  const labels = dashboard.slice(dashboard.indexOf('const quick ='), dashboard.indexOf('const covers ='));
  for (const action of catalog.quick) {
    assert.ok(labels.includes(action + ':[') || labels.includes('"' + action + '":['), action);
  }
  const androidNav = main.slice(main.indexOf('private fun navigateWorkspace('), main.indexOf('private fun currentWorkers('));
  const children = main.match(/private val workspaceChildren = setOf\((.*)\)/)[1];
  const swiftNav = screens.slice(screens.indexOf('private func navigate(_ key:'), screens.indexOf('private var conversations:'));
  const androidSettings = main.slice(main.indexOf('for (group in MobilePlatform.load(this).settings)'));
  for (const row of settings) {
    assert.ok(row.label && typeof row.detail === 'string' && row.keywords, row.id);
    assert.ok(androidSettings.includes('"' + row.id + '" ->'), 'Android setting ' + row.id);
  }
  for (const id of new Set([...tabs, ...catalog.quick, ...settings.map(row => row.id)])) {
    const key = '"' + id + '"';
    if (tabs.includes(id) || catalog.quick.includes(id)) {
      assert.ok((androidNav + children).includes(key), 'Android action ' + id);
    }
    const restrictions = settings.find(row => row.id === id)?.platforms;
    if (!restrictions || restrictions.includes('ios')) assert.ok(swiftNav.includes(key), 'iOS action ' + id);
  }
});

test('native tab assets share the same vector paths in both builds', () => {
  for (const {icon} of catalog.tabs) {
    const drawable = read(android + 'res/drawable/' + icon + '.xml');
    const asset = ios + 'Assets.xcassets/' + icon + '.imageset/';
    const svg = read(asset + JSON.parse(read(asset + 'Contents.json')).images[0].filename);
    assert.equal(svg.match(/ d="([^"]+)"/)[1], drawable.match(/android:pathData="([^"]+)"/)[1], icon);
  }
});

test('the iOS app target registers every mobile Swift source', () => {
  const project = read('ios/RabiLinkPhone.xcodeproj/project.pbxproj');
  for (const file of readdirSync(new URL('../../' + ios, import.meta.url)).filter(name => name.endsWith('.swift'))) {
    assert.ok(project.includes(file + ' in Sources'), file);
  }
});

test('settings use matching icons, inline disclosure controls and day/night colors', () => {
  const swift = read(ios + 'PhonePlatform.swift');
  const panelKeys = swift.match(/private let panels: Set<String> = \[(.+)\]/)[1];
  const panels = JSON.parse('[' + panelKeys + ']');
  for (const row of settings.filter(item => !item.platforms || item.platforms.includes('ios'))) {
    const block = main.slice(main.indexOf('for (group in MobilePlatform.load(this).settings)')).split('"' + row.id + '" ->')[1];
    const item = block.match(/page\.item\(item, R\.drawable\.(\w+).*/);
    assert.equal(item[0].includes('panel ='), panels.includes(row.id), row.id);
    const icon = item[1];
    assert.ok(swift.includes('"' + row.id + '": "' + icon + '"'), row.id);
    const path = read(android + 'res/drawable/' + icon + '.xml').match(/android:pathData="([^"]+)"/)[1];
    const svg = read(ios + 'Assets.xcassets/' + icon + '.imageset/' + icon + '.svg');
    assert.equal(svg.match(/ d="([^"]+)"/)[1], path, icon);
  }
  for (const mode of ['light', 'dark']) {
    const theme = read('../../ribiwebgui/src/themes/' + mode + '/tokens.css');
    for (const [, name] of swift.matchAll(/Color\("([a-z-]+)"\)/g)) {
      const asset = JSON.parse(read(ios + 'Assets.xcassets/' + name + '.colorset/Contents.json'));
      const color = asset.colors.find(row => (row.appearances?.[0].value ?? 'light') === mode);
      const parts = color.color.components;
      const hex = ['red', 'green', 'blue'].map(key => Number(parts[key]).toString(16).padStart(2, '0')).join('');
      assert.ok(theme.includes('--rr-' + name + ': #' + hex + ';'), mode + ' ' + name);
    }
  }
});

test('press, release, panel, page and feedback use the same motion tiers', () => {
  const motion = JSON.parse(read('shared/motion/motion.json'));
  const swift = read(ios + 'PhonePlatform.swift');
  const bottom = kotlin('RabiBottomNavigation');
  const rows = kotlin('MobileSettingsPage');
  assert.match(swift, /pressed && !reduced \? PhoneMotion.scalePress : 1/);
  assert.match(swift, /pressed \? PhoneMotion.durationPress : PhoneMotion.durationExit/);
  assert.match(swift, /reducedMotion \? nil : PhoneMotion.easeEnter/);
  assert.match(swift, /PhoneMotion\.feedback\(\.light\)/);
  assert.match(swift, /PhoneMotion\.distanceEnter/);
  assert.ok(screens.includes('distancePage: CGFloat = ' + motion.distance.page));
  assert.match(screens, /PhoneMotion\.enterCurve\(PhoneMotion\.durationPage\)/);
  assert.ok(screens.includes('.timingCurve(' + motion.easing.enter.join(', ') + ', duration: duration)'));
  assert.match(rows, /RabiMotion\.press/);
  assert.match(rows, /RabiMotion\.expand/);
  assert.match(bottom, /RabiMotion\.Haptic\.LIGHT/);
  for (const name of ['SCALE_PRESS', 'DURATION_PRESS', 'DURATION_EXIT', 'DURATION_ENTER', 'EASE_ENTER']) {
    assert.ok(bottom.includes('RabiMotionTokens.' + name), name);
  }
  for (const kind of ['medium', 'error']) {
    assert.ok(screens.includes('PhoneMotion.feedback(.' + kind + ')'));
    assert.ok(main.includes('RabiMotion.Haptic.' + kind.toUpperCase()));
  }
});

test('appearance cards and previews use the same options on both platforms', () => {
  const labels = read(android + 'res/values/mobile_appearance.xml');
  const activity = kotlin('RabiAppearanceActivity');
  for (const [, label] of labels.matchAll(/<item>([^<]+)<\/item>/g)) {
    if (/^[a-z]+$/.test(label)) continue;
    assert.ok(screens.includes('"' + label + '"'), label);
  }
  for (const label of ['聊天字号', '消息与记录', '已选择', '选择后立即生效，自动保存在这台手机。']) {
    assert.ok(activity.includes(label) && screens.includes(label), label);
  }
});
