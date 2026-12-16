import assert from "node:assert/strict";
import test from "node:test";
import { cleanLayout, defaultHome, lastVisibleBlock, resetHomeSection, type HomeLayout } from "../src/workspace/homeLayout";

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
