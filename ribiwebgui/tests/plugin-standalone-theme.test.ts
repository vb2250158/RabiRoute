import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = (file: string) => readFileSync(new URL(
  "../../src/plugins/io.rabiroute.manager.persona/web/components/" + file, import.meta.url
), "utf8");

test("group badges keep distinct text and surface pairs even in light mode", () => {
  const panel = readFileSync(new URL("../src/messageServices/components/QqGroupMembers.vue", import.meta.url), "utf8");
  for (const [selector, role] of [[".qq-member-badge ", "accent"], [".qq-member-badge.qq-owner", "warning"]]) {
    const line = panel.split("\n").find(row => row.startsWith(selector));
    assert.ok(line?.includes("var(--rr-" + role + "-text)"));
    assert.ok(line?.includes("var(--rr-" + role + "-surface)"));
  }
});

test("role and device histories share readable timeline defaults and keyboard feedback", () => {
  const ruler = readFileSync(new URL("../src/components/timelineRuler.css", import.meta.url), "utf8");
  const timeline = component("PersonaRoleTimeline.vue");
  const rows = component("personaRecordingReview.css");
  assert.match(ruler, /:focus-visible::before\s*\{[^}]*--timeline-focus,\s*var\(--rr-text\)/);
  assert.match(ruler, /\.timeline-cursor\s*\{[^}]*--timeline-playhead,\s*var\(--rr-text\)/);
  assert.match(ruler, /\.failed::before\s*\{[^}]*--rr-error-text/);
  assert.match(rows, /\.recording-event-row\.active\s*\{[^}]*--rr-accent-text/);
  assert.match(rows, /\.recording-event-row:focus-visible\s*\{[^}]*--rr-text/);
  assert.doesNotMatch(timeline, /color:\s*"#[0-9a-f]/i);
  assert.match(timeline, /'--event-color': source.color/);
});

test("plan details keep borders and muted labels tied to the card palette", () => {
  const details = component("PlanImplementationDetails.vue");
  assert.doesNotMatch(details, /rgba?\(\s*\d|opacity:\s*\.7/);
  assert.match(details, /border: 1px solid var\(--rr-border\)/);
  assert.match(details, /border-top: 1px solid var\(--rr-border\)/);
  assert.match(details, /\.plan-implementation-kind [^}]*var\(--rr-muted\)/);
});
