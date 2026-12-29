// Native windows load HTML files directly and may have no Web module index.
import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function localReferences(html) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
  const references = [];
  let base, match;
  while ((match = tags.exec(html))) {
    if (!match[1]) continue;
    const tag = match[1].toLowerCase();
    if (['script', 'style', 'title', 'textarea', 'template', 'noscript'].includes(tag)) {
      const end = new RegExp('</' + tag + '\\s*>', 'ig');
      end.lastIndex = tags.lastIndex;
      tags.lastIndex = end.test(html) ? end.lastIndex : html.length;
    }
    if (!['script', 'link', 'base'].includes(tag)) continue;
    const attrs = new Map();
    for (const [, name, double, single, bare] of match[2].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const key = name.toLowerCase();
      if (!attrs.has(key)) attrs.set(key, (double ?? single ?? bare ?? '').trim().replace(/&amp;/gi, '&'));
    }
    if (tag === 'base') {
      base ??= attrs.get('href');
      continue;
    }
    if (tag === 'script' && attrs.get('type') && !/^(?:module|(?:text|application)\/(?:x-)?(?:java|ecma)script)(?:\s*;.*)?$/i.test(attrs.get('type'))) continue;
    if (tag === 'link' && !/(?:^|\s)(?:stylesheet|modulepreload|preload)(?:\s|$)/i.test(attrs.get('rel') ?? '')) continue;
    const value = attrs.get(tag === 'script' ? 'src' : 'href');
    if (value && !value.startsWith('#')) references.push(value);
  }
  return { base, references };
}

// Look up a reference in the package inventory. Never fetch or open its target.
function checkReference(files, root, page, base, reference) {
  if (/^(?:https?:|data:|blob:|\/\/)/i.test(reference)) return;
  try {
    const document = pathToFileURL(path.join(root, page));
    const origin = base ? new URL(base, document) : document;
    if (['http:', 'https:'].includes(origin.protocol)) return;
    const url = new URL(reference, origin);
    if (url.protocol === 'file:' && !url.host && !/^(?:file:|[\\/]|[a-z]:)/i.test(reference)) {
      const relative = path.relative(root, fileURLToPath(url));
      if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
        if (files.has(relative)) return;
        return { page, reason: 'missing-html-asset', resource: relative.split(path.sep).join('/') };
      }
    }
  } catch { /* Do not echo a malformed URL, credentials or query string. */ }
  return { page, reason: 'unsafe-html-reference' };
}

export function pageIssues(root, name, html, files) {
  const page = name.split(path.sep).join('/');
  const { base, references } = localReferences(html);
  const issues = [];
  for (const ref of new Set(references)) {
    const issue = checkReference(files, root, page, base, ref);
    if (issue) issues.push(issue);
  }
  return issues;
}

export async function inspectLocalHtml(directory) {
  const root = path.resolve(directory);
  if (/^[\\/]{2}/.test(directory) || await realpath(root) !== root) throw new Error('Expected a local package directory.');
  const files = new Set();
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (['.git', 'node_modules', '.rabi-runtime'].includes(entry.name) || entry.isSymbolicLink()) continue;
      const name = path.join(folder, entry.name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.add(path.relative(root, name));
    }
  }
  await visit(root);
  if (!files.has('rabi.plugin.json')) throw new Error('Missing package manifest.');
  const issues = [];
  for (const name of files) {
    if (!/\.html?$/i.test(name)) continue;
    issues.push(...pageIssues(root, name, await readFile(path.join(root, name), 'utf8'), files));
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error();
    const htmlIssues = await inspectLocalHtml(process.argv[2]);
    console.log(JSON.stringify({ ok: !htmlIssues.length, htmlIssues }));
    if (htmlIssues.length) process.exitCode = 1;
  } catch {
    console.error('Supply one readable local plugin version directory with rabi.plugin.json.');
    process.exitCode = 2;
  }
}
