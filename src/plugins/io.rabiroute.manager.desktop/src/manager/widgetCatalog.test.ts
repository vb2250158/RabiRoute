import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import test from "node:test";
import { parseWidget, parseWidgetText, widgetLink, WIDGET_CATALOG } from "../widgetPackage.js";

test("shared desktop widgets match the public file, download metadata and export format", () => {
  const catalog = JSON.parse(readFileSync(resolve("widgets/marketplace.json"), "utf8"));
  assert.equal(catalog.schemaVersion, 1);
  assert.ok(catalog.widgets.length > 0);
  const seen = new Set();
  for (const row of catalog.widgets) {
    const file = basename(widgetLink(row.archive).archive);
    assert.equal(row.archive, new URL(file, WIDGET_CATALOG).href);
    assert.ok(!seen.has(file));
    seen.add(file);
    const source = readFileSync(resolve("widgets", file), "utf8");
    assert.equal(row.bytes, Buffer.byteLength(source));
    assert.equal(row.sha256, createHash("sha256").update(source).digest("hex"));
    const pack = parseWidgetText(source);
    for (const key of ["kind", "name", "version", "author"] as const) assert.equal(pack[key], row[key]);
    assert.equal(source, JSON.stringify(pack, null, 2) + "\n");
    for (const extra of [{ enabled: true }, { anchor: 0 }, { content: { ...pack.content, command: "open" } }]) {
      assert.throws(() => parseWidget({ ...pack, ...extra }));
    }
  }
});
