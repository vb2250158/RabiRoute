import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installRabiSkills, inspectRabiSkills, resolveRabiSkillSource, autoSyncRabiSkills } from "./agentSkillInstallation.js";

/** Minimal Rabi-owned Skill source: two Skills, one with a nested support file. */
function scaffold(t: { after(fn: () => void): void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-skill-install-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packageRoot = path.join(root, "package");
  const source = path.join(packageRoot, "skills");
  fs.mkdirSync(path.join(source, "shared-skill", "references"), { recursive: true });
  fs.writeFileSync(path.join(source, "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\nbody\n");
  fs.writeFileSync(path.join(source, "shared-skill", "references", "guide.md"), "guide\n");
  fs.mkdirSync(path.join(source, "other-skill"), { recursive: true });
  fs.writeFileSync(path.join(source, "other-skill", "SKILL.md"), "---\nname: other-skill\n---\nbody\n");
  // Ambients that the catalog does not own must survive every projection.
  const target = path.join(root, "agent-skills");
  fs.mkdirSync(path.join(target, "foreign-skill"), { recursive: true });
  fs.writeFileSync(path.join(target, "foreign-skill", "SKILL.md"), "foreign\n");
  return { root, packageRoot, source, target };
}

test("installs Rabi-owned Skills as real copies and leaves other sources untouched", t => {
  const { packageRoot, target } = scaffold(t);
  const receipt = installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.deepEqual([...receipt.installed].sort(), ["other-skill", "shared-skill"]);
  assert.equal(fs.readFileSync(path.join(target, "shared-skill", "references", "guide.md"), "utf8"), "guide\n");
  assert.equal(fs.readFileSync(path.join(target, "foreign-skill", "SKILL.md"), "utf8"), "foreign\n");
  // Real files only: the destination must not be a link of any kind.
  for (const name of ["shared-skill", "other-skill"]) {
    assert.equal(fs.lstatSync(path.join(target, name)).isSymbolicLink(), false);
  }
  assert.ok(fs.existsSync(path.join(target, "shared-skill", ".rabi-skill-lock.json")));
});

test("a second identical install rewrites nothing and reports every Skill unchanged", t => {
  const { packageRoot, target } = scaffold(t);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const receipt = installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.deepEqual(receipt.installed, []);
  assert.deepEqual([...receipt.unchanged].sort(), ["other-skill", "shared-skill"]);
});

test("updates changed content and retires only files this installer previously owned", t => {
  const { packageRoot, source, target } = scaffold(t);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  // A local note that Rabi never installed must survive the next projection.
  fs.writeFileSync(path.join(target, "shared-skill", "local-note.md"), "keep me\n");
  fs.rmSync(path.join(source, "shared-skill", "references", "guide.md"));
  fs.writeFileSync(path.join(source, "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\nbody v2\n");
  const receipt = installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.ok(receipt.installed.includes("shared-skill"));
  assert.ok(receipt.removed.some(entry => entry.startsWith("shared-skill:") && entry.includes("references/guide.md")));
  assert.equal(fs.existsSync(path.join(target, "shared-skill", "references", "guide.md")), false);
  assert.equal(fs.readFileSync(path.join(target, "shared-skill", "local-note.md"), "utf8"), "keep me\n");
});

test("a linked Skill directory is refused instead of being written through", t => {
  const { packageRoot, root, target } = scaffold(t);
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "shared-skill"), { recursive: true });
  try { fs.symlinkSync(path.join(outside, "shared-skill"), path.join(target, "shared-skill"), "junction"); }
  catch { t.skip("This platform does not allow creating a link for the fixture."); return; }
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /link/i);
});

test("inspect reports missing and stale Skills without writing", t => {
  const { packageRoot, source, target } = scaffold(t);
  const initial = inspectRabiSkills({ packageRoot, targetRoot: target });
  assert.deepEqual([...initial.missing].sort(), ["other-skill", "shared-skill"]);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  fs.writeFileSync(path.join(source, "other-skill", "SKILL.md"), "---\nname: other-skill\n---\nchanged\n");
  const report = inspectRabiSkills({ packageRoot, targetRoot: target });
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.stale, ["other-skill"]);
  assert.ok(report.present.includes("shared-skill"));
});

test("an unknown Skill name fails before any Skill is written", t => {
  const { packageRoot, target } = scaffold(t);
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target, names: ["nope"] }), /Unknown Skill/);
  assert.equal(fs.existsSync(path.join(target, "shared-skill")), false);
});

test("the source resolver reads the installed package skills directory", t => {
  const { packageRoot } = scaffold(t);
  const resolved = resolveRabiSkillSource(packageRoot);
  assert.deepEqual(resolved.catalog.skills.map(skill => skill.name).sort(), ["other-skill", "shared-skill"]);
});

test("cross-Skill and repository links are rewritten, in-Skill links are left relative", t => {
  const { packageRoot, source, target } = scaffold(t);
  fs.mkdirSync(path.join(packageRoot, "docs"), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, "docs", "contract.md"), "# contract\n");
  fs.writeFileSync(path.join(source, "shared-skill", "SKILL.md"), [
    "---", "name: shared-skill", "---",
    "[Sibling Skill](../other-skill/SKILL.md)",
    "[Repo doc](../../docs/contract.md#usage)",
    "[Own reference](references/guide.md)",
    "[External](https://example.test/doc)"
  ].join("\n"));
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const text = fs.readFileSync(path.join(target, "shared-skill", "SKILL.md"), "utf8");
  const repository = packageRoot.replaceAll("\\", "/");
  // Links that leave the Skill directory must become absolute, or they break where the Skill is copied.
  assert.ok(text.includes(`](<${source.replaceAll("\\", "/")}/other-skill/SKILL.md>)`), text);
  assert.ok(text.includes(`](<${repository}/docs/contract.md#usage>)`), text);
  // Links inside the Skill keep working because those files travel with it.
  assert.ok(text.includes("](references/guide.md)"), text);
  assert.ok(text.includes("](https://example.test/doc)"), text);
  assert.ok(text.includes("本机来源："), "installed SKILL.md records where the authority now lives");
});

test("a broken repository link fails the install instead of shipping a dead reference", t => {
  const { packageRoot, source, target } = scaffold(t);
  fs.writeFileSync(path.join(source, "other-skill", "SKILL.md"), "---\nname: other-skill\n---\n[gone](../../docs/missing.md)\n");
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /Broken source reference/);
});

test("inspect compares against the projected form, so a fresh install is not reported stale", t => {
  const { packageRoot, target } = scaffold(t);
  fs.mkdirSync(path.join(packageRoot, "docs"), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, "docs", "contract.md"), "# contract\n");
  fs.writeFileSync(path.join(packageRoot, "skills", "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\n[doc](../../docs/contract.md)\n");
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const report = inspectRabiSkills({ packageRoot, targetRoot: target });
  assert.deepEqual(report.stale, []);
});

test("auto sync installs on activation and reports the receipt", async t => {
  const { packageRoot, target } = scaffold(t);
  const receipt = await autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.ok(receipt);
  assert.deepEqual([...receipt.installed].sort(), ["other-skill", "shared-skill"]);
});

test("auto sync never blocks the Agent endpoint when installation fails", async t => {
  const { packageRoot, root, target } = scaffold(t);
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "shared-skill"), { recursive: true });
  try { fs.symlinkSync(path.join(outside, "shared-skill"), path.join(target, "shared-skill"), "junction"); }
  catch { t.skip("This platform does not allow creating a link for the fixture."); return; }
  // A refused target must degrade to a recorded failure, not a startup failure.
  await assert.doesNotReject(() => autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target }));
  assert.equal(await autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), null);
});

test("auto sync can be turned off on one machine", async t => {
  const { packageRoot, target } = scaffold(t);
  const previous = process.env.RABI_AGENT_SKILLS;
  process.env.RABI_AGENT_SKILLS = "off";
  try {
    assert.equal(await autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), null);
    assert.equal(fs.existsSync(path.join(target, "shared-skill")), false);
  } finally {
    if (previous === undefined) delete process.env.RABI_AGENT_SKILLS; else process.env.RABI_AGENT_SKILLS = previous;
  }
});
