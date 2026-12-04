import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { markdownPreviewExcerpt } from "../src/markdownPreview";
import { personaPreviewBlocks } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaPreview";

const personaPageSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url),
  "utf8"
);

const documentPageSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaDocumentPage.vue", import.meta.url),
  "utf8"
);

test("persona configuration keeps the full markdown body out of the first paint", () => {
  assert.doesNotMatch(personaPageSource, /<pre[^>]+class="mono-box"[^>]*>\{\{[^}]*roleContent/);
  assert.match(personaPageSource, /personaPreviewBlocks\(personaMarkdownSource\.value, selectedRoleTitle\.value\)/);
  assert.match(personaPageSource, /class="persona-profile-preview"/);
  assert.match(personaPageSource, /:to="personaDocumentPath"/);
  assert.match(personaPageSource, /loadPersonaDocument/);
  assert.match(personaPageSource, /查看完整正文/);
});

test("the dedicated persona page renders the complete body with the safe markdown viewer", () => {
  assert.match(documentPageSource, /renderMarkdownPreview/);
  assert.match(documentPageSource, /loadPersonaDocument/);
  assert.match(documentPageSource, /v-html="renderedMarkdown"/);
  assert.match(documentPageSource, /knowledge-plan-markdown-document/);
  assert.match(documentPageSource, /:to="backPath"/);
});

test("markdown summaries are plain, bounded text", () => {
  const source = "# 角色标题\n\n" + "正文".repeat(300);
  const excerpt = markdownPreviewExcerpt(source, 120);
  assert.equal(excerpt.length, 120);
  assert.match(excerpt, /^角色标题 正文/);
  assert.match(excerpt, /…$/);
  assert.doesNotMatch(excerpt, /#/);
});

test("persona previews keep document sections and remain bounded plain text", () => {
  const source = "---\ntitle: Internal title\n---\n# Identity\n\nA [role](https://example.com).\n\n## Voice\n\n" + "正文".repeat(300);
  const blocks = personaPreviewBlocks(source);
  assert.deepEqual(blocks.slice(0, 3), [
    { heading: true, text: "Identity" },
    { heading: false, text: "A role." },
    { heading: true, text: "Voice" },
  ]);
  assert.equal(blocks.map(block => block.text).join("").length, 420);
  assert.match(blocks.at(-1)?.text ?? "", /…$/);
  assert.deepEqual(personaPreviewBlocks("第一段…\n\n第二段").map(block => block.text), ["第一段…", "第二段"]);
  assert.deepEqual(personaPreviewBlocks("# Identity\n\nAbout the role.", "Identity"), [
    { heading: false, text: "About the role." },
  ]);
  assert.deepEqual(personaPreviewBlocks("# Identity", "Identity"), [{ heading: true, text: "Identity" }]);
  const manyBlocks = personaPreviewBlocks(Array.from({ length: 10 }, (_, index) => `段落${index}`).join("\n\n"));
  assert.equal(manyBlocks.length, 7);
  assert.match(manyBlocks.at(-1)?.text ?? "", /…$/);
  const headingAtCut = personaPreviewBlocks("正文".repeat(208) + "\n\n## The next section\n\nDetails");
  assert.equal(headingAtCut.length, 1);
  assert.equal(headingAtCut[0].heading, false);
  assert.match(headingAtCut[0].text, /…$/);
  assert.deepEqual(personaPreviewBlocks(""), []);
});
