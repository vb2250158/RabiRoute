import { Marked } from 'marked';

export type ChatAttachment = { name?: string; kind?: string; url?: string; size?: number; mimeType?: string };

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export function chatImageData(value: string) {
  return /^data:image\/(?:png|gif|jpeg|webp|avif);base64,[a-z\d+/]+=*$/i.test(value);
}

export function webAddress(value: string) {
  return /^https?:\/\/[^\s\\]+$/i.test(value);
}

// Keep formatting, never pass raw markup or file and script URLs to the page.
const parser = new Marked({
  gfm: true, breaks: true,
  renderer: {
    html({ text }) { return escape(text); },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return webAddress(href)
        ? '<a target="_blank" rel="noopener noreferrer" href="' + escape(href) + '">' + label + '</a>'
        : label;
    },
    image({ href, text }) {
      const alt = escape(text || 'Image');
      if (!webAddress(href) && !chatImageData(href)) return alt;
      return '<img loading="lazy" referrerpolicy="no-referrer" alt="' + alt + '" src="' + escape(href) + '">';
    }
  }
});

export function chatMarkdown(text: string): string {
  try { return parser.parse(text, { async: false }); }
  catch { return escape(text); }
}
