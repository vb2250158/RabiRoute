import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import { renderMarkdownPreview } from '../src/markdownPreview';

test('role skill cards open a separately loaded Markdown dialog with no mutation controls', () => {
  const file = new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/RoleSkillBrowser.vue', import.meta.url);
  const source = fs.readFileSync(file, 'utf8');
  const { descriptor, errors } = parse(source);
  assert.deepEqual(errors, []);
  const script = compileScript(descriptor, { id: 'role-skill-browser' });
  const template = compileTemplate({ source: descriptor.template!.content, filename: file.pathname, id: 'role-skill-browser', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  assert.match(source, /class="skill-card" @click="openDetail\(item\)"/);
  assert.match(source, /<v-dialog v-model="detailOpen"/);
  assert.match(source, /renderMarkdownPreview\(state.detail.content\)/);
  assert.match(template.code, /innerHTML:\s*\$setup\.detailHtml/);
  assert.doesNotMatch(source, /innerHTML|localStorage|setInterval/);
  assert.match(source, /onBeforeUnmount\(browser.dispose\)/);
  assert.match(source, /overflow-wrap: anywhere/);
});

test('role skill Markdown keeps headings, lists, and tables while escaping raw HTML and disabling unsafe links', () => {
  const rendered = renderMarkdownPreview([
    '# Skill', '- First step', '', '| Key | Value |', '| --- | --- |', '| a | b |', '',
    '<script>alert(1)</script>', '', '[bad](javascript:alert(1))'
  ].join('\n'));
  assert.match(rendered, /<h1>Skill<\/h1>/);
  assert.match(rendered, /<li>First step<\/li>/);
  assert.match(rendered, /<table>/);
  assert.match(rendered, /&lt;script&gt;/);
  assert.doesNotMatch(rendered, /<script|href="javascript:/i);
});
