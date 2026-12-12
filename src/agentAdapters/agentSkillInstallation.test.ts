import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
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
  const lock = JSON.parse(fs.readFileSync(path.join(target, "shared-skill", ".rabi-skill-lock.json"), "utf8"));
  assert.deepEqual(lock.installed, ["SKILL.md"]);
  assert.deepEqual(inspectRabiSkills({ packageRoot, targetRoot: target }).stale, []);
  assert.deepEqual(installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }).installed, []);
  fs.writeFileSync(path.join(source, "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\nbody v3\n");
  assert.deepEqual(installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }).removed, []);
  assert.equal(fs.readFileSync(path.join(target, "shared-skill", "local-note.md"), "utf8"), "keep me\n");
});

test("an existing different skill with the same name prevents the batch from changing files", t => {
  const { packageRoot, target } = scaffold(t);
  const existing = path.join(target, "shared-skill", "SKILL.md");
  fs.mkdirSync(path.dirname(existing));
  fs.writeFileSync(existing, "independent skill\n");
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /Unowned Skill file.*shared-skill\/SKILL\.md/);
  assert.equal(fs.readFileSync(existing, "utf8"), "independent skill\n");
  assert.equal(fs.existsSync(path.join(target, "other-skill")), false);
});

test("matching content is usable without claiming the existing file", t => {
  const { packageRoot, source, target } = scaffold(t);
  const existing = path.join(target, "shared-skill", "references", "guide.md");
  fs.mkdirSync(path.dirname(existing), { recursive: true });
  fs.writeFileSync(existing, "guide\n");
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const lock = JSON.parse(fs.readFileSync(path.join(target, "shared-skill", ".rabi-skill-lock.json"), "utf8"));
  assert.deepEqual(lock.installed, ["SKILL.md"]);
  fs.unlinkSync(path.join(source, "shared-skill", "references", "guide.md"));
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.equal(fs.readFileSync(existing, "utf8"), "guide\n");
});

test("old ownership lists without matching file hashes preserve external files", t => {
  const { packageRoot, target } = scaffold(t);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const directory = path.join(target, "shared-skill");
  const lockPath = path.join(directory, ".rabi-skill-lock.json");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  lock.installed.push("local-note.md");
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  fs.writeFileSync(path.join(directory, "local-note.md"), "preserve existing file\n");
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.equal(fs.readFileSync(path.join(directory, "local-note.md"), "utf8"), "preserve existing file\n");
  assert.equal(JSON.parse(fs.readFileSync(lockPath, "utf8")).installed.includes("local-note.md"), false);
});

test("locally edited files remain intact when the corresponding source changes or is retired", t => {
  const { packageRoot, source, target } = scaffold(t);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const relative = path.join("shared-skill", "references", "guide.md");
  const edited = path.join(target, relative);
  fs.writeFileSync(edited, "local edit\n");
  fs.writeFileSync(path.join(source, relative), "updated guide\n");
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /Locally edited Skill file/);
  fs.unlinkSync(path.join(source, relative));
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /Locally edited Skill file/);
  assert.equal(fs.readFileSync(edited, "utf8"), "local edit\n");
});

test("a linked Skill directory is refused instead of being written through", t => {
  const { packageRoot, root, target } = scaffold(t);
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "shared-skill"), { recursive: true });
  try { fs.symlinkSync(path.join(outside, "shared-skill"), path.join(target, "shared-skill"), "junction"); }
  catch { t.skip("This platform does not allow creating a link for the fixture."); return; }
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /link/i);
});

test("a symbolic ownership lock is rejected before the installation writes any Skill", t => {
  const { packageRoot, root, target } = scaffold(t);
  const directory = path.join(target, "shared-skill");
  const lock = path.join(directory, ".rabi-skill-lock.json");
  const keep = path.join(root, "keep.json");
  fs.mkdirSync(directory);
  fs.writeFileSync(keep, "fixture\n");
  try { fs.symlinkSync(keep, lock, "file"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    // Directory junctions are supported on Windows without file symlink privilege.
    fs.symlinkSync(path.dirname(keep), lock, "junction");
  }
  assert.ok(fs.lstatSync(lock).isSymbolicLink());
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target }), /unlinked file/);
  assert.equal(fs.readFileSync(keep, "utf8"), "fixture\n");
  assert.equal(fs.existsSync(path.join(target, "other-skill")), false);
});

test("an unknown selection or unsafe target ancestor does not create the requested root", t => {
  const { packageRoot, root, target } = scaffold(t);
  const missing = path.join(root, "missing-target", "skills");
  assert.deepEqual([...inspectRabiSkills({ packageRoot, targetRoot: missing }).missing].sort(), ["other-skill", "shared-skill"]);
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: missing, names: ["unknown"] }), /Unknown Skill/);
  assert.equal(fs.existsSync(path.dirname(missing)), false);
  const alias = path.join(root, "alias");
  fs.symlinkSync(target, alias, "junction");
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot, targetRoot: path.join(alias, "skills") }), /real directory/);
  assert.deepEqual([...inspectRabiSkills({ packageRoot, targetRoot: alias }).stale].sort(), ["other-skill", "shared-skill"]);
  assert.equal(fs.existsSync(path.join(target, "skills")), false);
});

test("the source resolver rejects an alternate directory linked in place of its skills root", t => {
  const { root, source, target } = scaffold(t);
  const alternate = path.join(root, "alternate");
  fs.mkdirSync(alternate);
  fs.symlinkSync(source, path.join(alternate, "skills"), "junction");
  assert.throws(() => installRabiSkills({ type: "fixture", packageRoot: alternate, targetRoot: target }), /real directory/);
  assert.equal(fs.existsSync(path.join(target, "shared-skill")), false);
});

test("a failed ownership update restores already changed files and can be retried", t => {
  const { packageRoot, source, target } = scaffold(t);
  const install = () => installRabiSkills({ type: "fixture", packageRoot, targetRoot: target, names: ["shared-skill"] });
  install();
  const file = path.join(target, "shared-skill", "SKILL.md");
  const lock = path.join(target, "shared-skill", ".rabi-skill-lock.json");
  const previousFile = fs.readFileSync(file);
  const previousLock = fs.readFileSync(lock);
  fs.writeFileSync(path.join(source, "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\nnew body\n");
  const nativeRename = fs.renameSync;
  const failure = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (to === lock) throw new Error("fixture locked ownership record");
    nativeRename(from, to);
  });
  assert.throws(install, /fixture locked ownership record/);
  assert.deepEqual(fs.readFileSync(file), previousFile);
  assert.deepEqual(fs.readFileSync(lock), previousLock);
  failure.mock.restore();
  assert.deepEqual(install().installed, ["shared-skill"]);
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
  const running = autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.equal(fs.existsSync(path.join(target, "shared-skill")), false, "startup returns before projection begins");
  const receipt = await running;
  assert.ok(receipt);
  assert.deepEqual([...receipt.installed].sort(), ["other-skill", "shared-skill"]);
});

test("an abort before dispatch cancels the child without installing any files", async t => {
  const { packageRoot, target } = scaffold(t);
  const cancellation = new AbortController();
  const running = autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target, signal: cancellation.signal });
  cancellation.abort();
  assert.equal(await running, null);
  assert.equal(fs.existsSync(path.join(target, "shared-skill")), false);
  assert.equal(fs.existsSync(path.join(target, "other-skill")), false);
});

test("auto sync adopts only hash-verified files from the earlier CLI lock", async t => {
  const { packageRoot, source, target } = scaffold(t);
  installRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  const directory = path.join(target, "shared-skill");
  const lockPath = path.join(directory, ".rabi-skill-lock.json");
  const { hashes } = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const foreign = path.join(directory, "notes.md");
  const note = "keep this local note";
  fs.writeFileSync(foreign, note);
  fs.writeFileSync(lockPath, JSON.stringify({
    schemaVersion: 1, name: "shared-skill", source: "skills/shared-skill", sourceRoot: source,
    sourceHashes: Object.fromEntries(Object.entries(hashes).map(([file]) => [
      file, createHash("sha256").update(fs.readFileSync(path.join(source, "shared-skill", file))).digest("hex")
    ])),
    installedHashes: { ...hashes, "notes.md": createHash("sha256").update(note).digest("hex") }
  }));
  fs.writeFileSync(path.join(source, "shared-skill", "references", "guide.md"), "updated by new source\n");
  const receipt = await autoSyncRabiSkills({ type: "fixture", packageRoot, targetRoot: target });
  assert.deepEqual(receipt?.installed, ["shared-skill"]);
  assert.equal(fs.readFileSync(path.join(directory, "references", "guide.md"), "utf8"), "updated by new source\n");
  assert.equal(fs.readFileSync(foreign, "utf8"), note);
  assert.deepEqual(JSON.parse(fs.readFileSync(lockPath, "utf8")).installed.sort(), ["SKILL.md", "references/guide.md"]);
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
