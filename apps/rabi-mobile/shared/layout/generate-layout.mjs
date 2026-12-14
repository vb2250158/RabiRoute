import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const layoutFile = path.join(here, 'layout.json');

/** Reads the layout contract and rejects an incomplete or out-of-range definition. */
export function readLayoutTokens(source = fs.readFileSync(layoutFile, 'utf8')) {
  const tokens = JSON.parse(source);
  const required = { radius: ['chip', 'control', 'field', 'card', 'pill'], space: ['tight', 'compact', 'snug', 'base', 'comfortable', 'loose'],
    text: ['caption', 'label', 'body', 'title', 'heading', 'display'], target: ['min', 'comfortable'],
    row: ['avatar', 'height', 'gap'] };
  for (const [group, keys] of Object.entries(required)) {
    for (const key of keys) if (tokens[group]?.[key] === undefined) throw new Error(`Missing layout token: ${group}.${key}`);
  }
  for (const [group, entries] of Object.entries({ ...tokens.radius, ...tokens.space, ...tokens.text, ...tokens.target, ...tokens.row })) {
    if (typeof entries !== 'number' || !Number.isFinite(entries) || entries <= 0) throw new Error(`Invalid layout token: ${group}=${entries}`);
  }
  const sizes = Object.entries(tokens.text);
  if (sizes.some(([, value]) => value < tokens.rule.minTextSize)) throw new Error(`A text token is below the readable minimum of ${tokens.rule.minTextSize}`);
  if (tokens.target.min < 44) throw new Error('The minimum touch target cannot be smaller than 44');
  if (tokens.target.comfortable < tokens.target.min) throw new Error('The comfortable target cannot be smaller than the minimum');
  if (tokens.row.gap < 8) throw new Error('The row gap must keep at least 8 between neighbouring targets');
  return tokens;
}

/** CSS custom properties shared by the bundled workspace, thread and assistant surfaces. */
export function cssVariables(tokens = readLayoutTokens()) {
  return [
    ...Object.entries(tokens.radius).map(([key, value]) => `--layout-radius-${key}:${value}px`),
    ...Object.entries(tokens.space).map(([key, value]) => `--layout-space-${key}:${value}px`),
    ...Object.entries(tokens.text).map(([key, value]) => `--layout-text-${key}:${value}px`),
    ...Object.entries(tokens.target).map(([key, value]) => `--layout-target-${key}:${value}px`),
    ...Object.entries(tokens.row).map(([key, value]) => `--layout-row-${key}:${value}px`),
    `--layout-min-text:${tokens.rule.minTextSize}px`,
  ];
}

export function androidSource(tokens = readLayoutTokens()) {
  const floats = (group, suffix) => Object.entries(tokens[group])
    .map(([key, value]) => `    const val ${key.toUpperCase()}_${suffix} = ${value}f`).join('\n');
  return `// Generated from shared/layout/layout.json. Do not edit.
package com.rabi.link

internal object RabiLayoutTokens {
${floats('radius', 'RADIUS')}
${floats('space', 'SPACE')}
${floats('text', 'TEXT')}
${floats('target', 'TARGET')}
${floats('row', 'ROW')}

    const val MIN_TEXT_SIZE = ${tokens.rule.minTextSize}f
}
`;
}

export function iosSource(tokens = readLayoutTokens()) {
  const floats = (group, suffix) => Object.entries(tokens[group])
    .map(([key, value]) => `    static let ${key}${suffix}: CGFloat = ${value}`).join('\n');
  return `// Generated from shared/layout/layout.json. Do not edit.
import CoreGraphics

enum PhoneLayoutTokens {
${floats('radius', 'Radius')}
${floats('space', 'Space')}
${floats('text', 'Text')}
${floats('target', 'Target')}
${floats('row', 'Row')}

    static let minTextSize: CGFloat = ${tokens.rule.minTextSize}
}
`;
}

export function generateAndroid(output, tokens = readLayoutTokens()) {
  const directory = path.join(output, 'com/rabi/link');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'RabiLayoutTokens.kt'), androidSource(tokens));
}

export function generateIOS(output, tokens = readLayoutTokens()) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'PhoneLayoutTokens.swift'), iosSource(tokens));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [target, output] = process.argv.slice(2);
  const tokens = readLayoutTokens();
  if (target === 'android') generateAndroid(path.resolve(output ?? path.join(here, 'generated/android')), tokens);
  else if (target === 'ios') generateIOS(path.resolve(output ?? path.join(here, 'generated/ios')), tokens);
  else throw new Error('Usage: generate-layout.mjs <android|ios> [output]');
}
