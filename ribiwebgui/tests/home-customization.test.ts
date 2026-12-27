import assert from "node:assert/strict";
import test from "node:test";
import { englishCatalog } from "../src/i18n/catalog";
import { japaneseCatalog } from "../src/i18n/japaneseCatalog";
import { cleanLayout, defaultHome, lastVisibleBlock, resetHomeSection, type HomeLayout } from "../src/workspace/homeLayout";

test("the built-in Home artwork choices have English and Japanese labels", () => {
  for (const label of ["星海投递员", "山湖", "跟随主题"]) {
    for (const catalog of [englishCatalog, japaneseCatalog]) {
      assert.ok(catalog[label]?.trim(), label);
      assert.notEqual(catalog[label], label);
    }
  }
});

function customized(): HomeLayout {
  return {
    ...defaultHome(), type: "image", media: new Blob(["test"], { type: "image/gif" }),
    headline: "My card", caption: "Today", x: 14, y: 70, zoom: 150, shade: 18, action: "global.device-link",
    order: ["recent", "banner", "devices", "pending"], hidden: ["pending"]
  };
}

test("resetting a card leaves the arrangement and hidden sections intact", () => {
  const original = customized();
  const card = resetHomeSection(original, "card");
  assert.deepEqual(cleanLayout(card), { ...defaultHome(), order: original.order, hidden: original.hidden });
  card.order.reverse();
  card.hidden.push("devices");
  assert.deepEqual(original.order, customized().order);
  assert.deepEqual(original.hidden, ["pending"]);
  assert.equal(original.media?.size, 4);
});

test("resetting sections retains the card media, crop, text and destination", () => {
  const original = customized();
  const result = cleanLayout(resetHomeSection(original, "modules"));
  assert.strictEqual(result.media, original.media);
  assert.deepEqual(result, { ...original, order: defaultHome().order, hidden: [] });
  assert.deepEqual(original.hidden, ["pending"]);
  const html = { ...original, type: "html" as const, code: "<main>Hello</main>", media: undefined };
  assert.equal(cleanLayout(resetHomeSection(html, "modules")).code, html.code);
});

test("only the last visible section is locked and a hidden section can always return", () => {
  const current = defaultHome();
  for (const block of current.order) {
    current.hidden = current.order.filter(id => id !== block);
    assert.deepEqual(current.order.filter(id => lastVisibleBlock(current, id)), [block]);
    current.hidden.pop();
    assert.equal(lastVisibleBlock(current, block), false);
  }
  assert.throws(() => cleanLayout({ ...current, hidden: current.order }), /至少保留/);
});

test("new cards show the courier without replacing a saved landscape or a theme wallpaper", () => {
  assert.equal(defaultHome().type, "courier");
  for (const type of ["landscape", "theme", "courier"] as const) {
    const prior = { ...defaultHome(), type, headline: "Rabi", hidden: ["pending"] as HomeLayout["hidden"] };
    assert.deepEqual(cleanLayout(prior), prior);
    assert.equal(resetHomeSection(prior, "modules").type, type);
    assert.equal(resetHomeSection(prior, "card").type, "courier");
  }
  const image = customized();
  const clean = cleanLayout({ ...image, type: "courier" });
  assert.equal(clean.media, undefined);
  assert.equal(clean.headline, image.headline);
  assert.equal(clean.action, image.action);
  assert.equal(cleanLayout(image).media, image.media);
});
