#!/usr/bin/env node
// WebGUI style ratchet. Fails when a stylesheet or component style block adds hard-coded
// colors, raw durations, !important or breakpoint widths beyond the recorded baseline, or
// references an undefined --rr-* token.
// Usage: node ribiwebgui/scripts/check-webgui-styles.mjs [--check | --write-baseline]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const baselinePath = path.join(root, "ribiwebgui", "scripts", "webgui-style-baseline.json");
const mode = process.argv.includes("--write-baseline") ? "write" : process.argv.includes("--check") ? "check" : "report";
// Set at runtime by the shell and by custom themes rather than by a stylesheet.
const RUNTIME_TOKENS = new Set(["--rr-card-radius", "--rr-content-height"]);
const EXCLUDED = new Set(["ribiwebgui/src/motion.css"]);

function walk(dir, files) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "dist") walk(full, files);
    } else if (/\.(?:css|vue|jsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

const files = [
  ...walk(path.join(root, "ribiwebgui", "src"), []),
  ...walk(path.join(root, "src", "plugins"), []).filter(file => /[\\/]web[\\/]/.test(file))
].map(file => path.relative(root, file).split(path.sep).join("/")).sort();

function styleText(file, raw) {
  if (file.endsWith(".css")) return raw.replace(/\/\*[^]*?\*\//g, "");
  const parts = [];
  for (const match of raw.matchAll(/<style[^>]*>([^]*?)<\/style>/gi)) parts.push(match[1]);
  for (const match of raw.matchAll(/\sstyle="([^"]*)"/g)) parts.push(match[1]);
  return parts.join("\n").replace(/\/\*[^]*?\*\//g, "");
}

const texts = new Map();
const defined = new Set(RUNTIME_TOKENS);
for (const file of files) {
  const text = styleText(file, fs.readFileSync(path.join(root, file), "utf8"));
  texts.set(file, text);
  for (const match of text.matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(match[1]);
}

const report = {};
const problems = [];
for (const [file, text] of texts) {
  if (EXCLUDED.has(file)) continue;
  // A reference without a fallback renders as an unset custom property; one with a fallback only warns.
  const tokens = [...new Set([...text.matchAll(/var\(\s*(--rr-[a-z0-9-]+)\s*([,)])/g)].filter(match => !defined.has(match[1]) && match[2] === ")").map(match => match[1]))].sort();
  const fallbackTokens = [...new Set([...text.matchAll(/var\(\s*(--rr-[a-z0-9-]+)\s*,/g)].map(match => match[1]))].filter(name => !defined.has(name)).sort();
  const colors = (text.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length + (text.match(/rgba?\(\s*\d{1,3}\s*,/g) || []).length;
  const durations = (text.match(/(?:\btransition|\banimation)(?:-[a-z]+)?\s*:[^;{}]*?(?<![\w.-])\d*\.?\d+m?s\b/g) || []).length;
  const important = (text.match(/!important/g) || []).length;
  const breakpoints = [...new Set([...text.matchAll(/@media\s*\(\s*max-width:\s*(\d+)px/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
  if (tokens.length || fallbackTokens.length || colors || durations || important || breakpoints.length) report[file] = { tokens, fallbackTokens, colors, durations, important, breakpoints };
  if (tokens.length) problems.push(file + ": undefined tokens without a fallback " + tokens.join(", "));
  if (fallbackTokens.length) console.warn(file + ": undefined tokens with a fallback " + fallbackTokens.join(", "));
}

if (mode === "write") {
  const baseline = Object.fromEntries(Object.entries(report)
    .map(([file, value]) => [file, { colors: value.colors, durations: value.durations, important: value.important, breakpoints: value.breakpoints }]));
  fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n");
  console.log("Wrote " + Object.keys(baseline).length + " file entries to ribiwebgui/scripts/webgui-style-baseline.json");
}

if (mode === "check") {
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : {};
  for (const [file, value] of Object.entries(report)) {
    const allowed = baseline[file] || { colors: 0, durations: 0, important: 0, breakpoints: [] };
    for (const key of ["colors", "durations", "important"]) {
      if (value[key] > allowed[key]) problems.push(file + ": " + key + " " + value[key] + " exceeds the recorded baseline " + allowed[key]);
    }
    const known = new Set(allowed.breakpoints || []);
    const added = value.breakpoints.filter(width => !known.has(width));
    if (added.length) problems.push(file + ": new breakpoint widths " + added.join(", "));
  }
}

const totals = Object.values(report).reduce((sum, value) => ({
  colors: sum.colors + value.colors,
  durations: sum.durations + value.durations,
  important: sum.important + value.important
}), { colors: 0, durations: 0, important: 0 });
console.log("Scanned " + files.length + " files: " + totals.colors + " hard-coded colors, " + totals.durations + " raw durations, " + totals.important + " !important in " + Object.keys(report).length + " files.");
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
} else if (mode === "check") {
  console.log("Style ratchet passed.");
}
