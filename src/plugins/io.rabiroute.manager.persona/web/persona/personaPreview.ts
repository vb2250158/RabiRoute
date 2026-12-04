import { Marked } from "marked";
import { markdownPreviewExcerpt } from "../../../../../ribiwebgui/src/markdownPreview";

const markdown = new Marked({ gfm: true });

export function personaPreviewBlocks(source: string, roleTitle = "") {
  const document = source.replace(/^\uFEFF/, "")
    .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  const tokens = markdown.lexer(document).filter(token => token.type !== "space" && token.type !== "def");
  const first = tokens[0];
  if (tokens.length > 1 && first?.type === "heading" && first.depth === 1 && first.text.trim() === roleTitle.trim()) {
    tokens.shift();
  }
  const blocks: { heading: boolean; text: string }[] = [];
  let remaining = 420;
  let truncated = false;

  for (const token of tokens) {
    const heading = token.type === "heading";
    const text = markdownPreviewExcerpt(heading ? token.text : token.raw, remaining + 1);
    if (!text) continue;
    if (blocks.length === 7 || remaining === 0) {
      truncated = true;
      break;
    }
    if (text.length > remaining) {
      const excerpt = text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
      blocks.push({ heading, text: excerpt });
      remaining -= excerpt.length;
      truncated = true;
      break;
    }
    blocks.push({ heading, text });
    remaining -= text.length;
  }
  if (truncated) {
    while (blocks.length > 1 && blocks.at(-1)?.heading) {
      remaining += blocks.pop()!.text.length;
    }
    const last = blocks.at(-1);
    if (last && !last.text.endsWith("…")) {
      if (!remaining) last.text = last.text.replace(/.$/u, "").trimEnd();
      last.text += "…";
    }
  }
  return blocks;
}
