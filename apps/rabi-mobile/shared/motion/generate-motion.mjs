import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const motionFile = path.join(here, 'motion.json');

/** Reads the motion contract and rejects an incomplete or out-of-range definition. */
export function readMotionTokens(source = fs.readFileSync(motionFile, 'utf8')) {
  const tokens = JSON.parse(source);
  const required = { duration: ['press', 'exit', 'enter', 'page', 'ambient'], easing: ['enter', 'exit', 'state'],
    distance: ['enter', 'exit', 'page'], scale: ['press', 'sheet', 'pop'], haptic: ['light', 'medium', 'error'] };
  for (const [group, keys] of Object.entries(required)) {
    for (const key of keys) if (tokens[group]?.[key] === undefined) throw new Error(`Missing motion token: ${group}.${key}`);
  }
  for (const [key, value] of Object.entries(tokens.duration)) {
    if (!Number.isFinite(value) || value <= 0 || value > 5000) throw new Error(`Invalid motion duration: ${key}=${value}`);
  }
  for (const [key, value] of Object.entries(tokens.easing)) {
    if (!Array.isArray(value) || value.length !== 4 || value.some(number => !Number.isFinite(number) || number < 0 || number > 1)) {
      throw new Error(`Invalid motion easing: ${key}`);
    }
  }
  for (const [key, value] of Object.entries(tokens.scale)) {
    if (!Number.isFinite(value) || value <= 0 || value > 1.5) throw new Error(`Invalid motion scale: ${key}=${value}`);
  }
  if (tokens.duration.exit >= tokens.duration.enter) throw new Error('Exit motion must be shorter than enter motion');
  return tokens;
}

/** CSS custom properties shared by the bundled workspace, thread and assistant surfaces. */
export function cssVariables(tokens = readMotionTokens()) {
  const ease = name => `cubic-bezier(${tokens.easing[name].join(', ')})`;
  return [
    ...Object.entries(tokens.duration).map(([key, value]) => `--motion-duration-${key}:${value}ms`),
    ...Object.keys(tokens.easing).map(key => `--motion-ease-${key}:${ease(key)}`),
    ...Object.entries(tokens.distance).map(([key, value]) => `--motion-distance-${key}:${value}px`),
    ...Object.entries(tokens.scale).map(([key, value]) => `--motion-scale-${key}:${value}`),
  ];
}

/** The same values for hosts without CSS custom properties, used only when getComputedStyle is unavailable. */
export function scriptFallback(tokens = readMotionTokens()) {
  return `const MOTION_FALLBACK = ${JSON.stringify({ duration: tokens.duration, easing: tokens.easing, distance: tokens.distance, scale: tokens.scale })};`;
}

export function androidSource(tokens = readMotionTokens()) {
  const floats = values => values.map(value => `${value}f`).join(', ');
  return `// Generated from shared/motion/motion.json. Do not edit.
package com.rabi.link

internal object RabiMotionTokens {
    const val DURATION_PRESS = ${tokens.duration.press}L
    const val DURATION_EXIT = ${tokens.duration.exit}L
    const val DURATION_ENTER = ${tokens.duration.enter}L
    const val DURATION_PAGE = ${tokens.duration.page}L
    const val DURATION_AMBIENT = ${tokens.duration.ambient}L

    val EASE_ENTER = floatArrayOf(${floats(tokens.easing.enter)})
    val EASE_EXIT = floatArrayOf(${floats(tokens.easing.exit)})
    val EASE_STATE = floatArrayOf(${floats(tokens.easing.state)})

    const val DISTANCE_ENTER = ${tokens.distance.enter}f
    const val DISTANCE_EXIT = ${tokens.distance.exit}f
    const val DISTANCE_PAGE = ${tokens.distance.page}f

    const val SCALE_PRESS = ${tokens.scale.press}f
    const val SCALE_SHEET = ${tokens.scale.sheet}f
    const val SCALE_POP = ${tokens.scale.pop}f
}
`;
}

export function iosSource(tokens = readMotionTokens()) {
  const floats = values => values.map(value => `${value}`).join(', ');
  return `// Generated from shared/motion/motion.json. Do not edit.
import CoreGraphics

enum PhoneMotionTokens {
    static let durationPress: Double = ${tokens.duration.press} / 1000
    static let durationExit: Double = ${tokens.duration.exit} / 1000
    static let durationEnter: Double = ${tokens.duration.enter} / 1000
    static let durationPage: Double = ${tokens.duration.page} / 1000
    static let durationAmbient: Double = ${tokens.duration.ambient} / 1000

    static let easeEnter: (Double, Double, Double, Double) = (${floats(tokens.easing.enter)})
    static let easeExit: (Double, Double, Double, Double) = (${floats(tokens.easing.exit)})
    static let easeState: (Double, Double, Double, Double) = (${floats(tokens.easing.state)})

    static let distanceEnter: CGFloat = ${tokens.distance.enter}
    static let distanceExit: CGFloat = ${tokens.distance.exit}
    static let distancePage: CGFloat = ${tokens.distance.page}

    static let scalePress: CGFloat = ${tokens.scale.press}
    static let scaleSheet: CGFloat = ${tokens.scale.sheet}
    static let scalePop: CGFloat = ${tokens.scale.pop}
}
`;
}

export function generateAndroid(output, tokens = readMotionTokens()) {
  const directory = path.join(output, 'com/rabi/link');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'RabiMotionTokens.kt'), androidSource(tokens));
}

export function generateIOS(output, tokens = readMotionTokens()) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'PhoneMotionTokens.swift'), iosSource(tokens));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [target, output] = process.argv.slice(2);
  const tokens = readMotionTokens();
  if (target === 'android') generateAndroid(path.resolve(output ?? path.join(here, 'generated/android')), tokens);
  else if (target === 'ios') generateIOS(path.resolve(output ?? path.join(here, 'generated/ios')), tokens);
  else throw new Error('Usage: generate-motion.mjs <android|ios> [output]');
}
