<!-- docs-language-switch -->
<div align="center">
English | <a href="./project-skill-distribution.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Project skill distribution and drift detection

Status: **current maintainer guide**. This page describes how RabiRoute-owned skills reach other projects and how a copy that has fallen behind upstream is detected.

## What is distributed is the rules, not the files

`project-skills.json` lists the skills RabiRoute maintains and publishes to downstream projects. They are installed as `.agents/skills/<name>/` in the target project and loaded by that project's `AGENTS.md` on demand.

A downstream copy is a **localized derivative**, not a byte copy:

- the body is rewritten for the project's language and business context;
- relative links to RabiRoute-internal pages are replaced with project-local pages, such as that project's own plan API reference;
- project-specific rules are appended.

Overwriting the directory with the upstream source therefore removes the project's localization and its own rules. Upstream owns the correctness of the rules; the project owns the content of its own copy.

## The copy's baseline

The last completed port is recorded by `.rabiroute-sync.json` inside the copy directory:

- `sourceFiles`: SHA-256 of every upstream file at port time;
- `targetFiles`: SHA-256 of every copy file at port time;
- `portedAt`: port time.

The file is committed by the project's own version control, so every machine working on that project sees the same baseline.

## Commands an Agent runs

Run these on a machine that has the RabiRoute checkout; `-ProjectPath` points at the target project root:

```powershell
# Report drift (read-only)
pwsh -NoProfile -File scripts/Test-ProjectSkillSync.ps1 -ProjectPath <project root>

# Use it as a gate: non-zero unless every skill is in sync and referenced by the target AGENTS.md
pwsh -NoProfile -File scripts/Test-ProjectSkillSync.ps1 -ProjectPath <project root> -Check

# Restrict the operation to selected skills
pwsh -NoProfile -File scripts/Test-ProjectSkillSync.ps1 -ProjectPath <project root> -Skill plan-task-orchestration -UpdateBaseline
```

The standard procedure:

1. Run the report and read each verdict plus the per-file lists;
2. Port the upstream changes into the localized copy, keeping project-local edits and project-specific rules, without replacing whole files;
3. After the port, run `-UpdateBaseline` to record the new baseline, then run `-Check` and confirm `in-sync`.

## Verdicts

| Verdict | Meaning | Action |
| --- | --- | --- |
| `in-sync` | Both sides still match the baseline | Nothing to do |
| `source-ahead` | Upstream moved, the copy did not | Port the upstream changes |
| `target-modified` | Upstream unchanged, the project edited its copy | Keep the project edit; upstream needs no change |
| `both-changed` | Both sides moved | Read both before porting; never take one side alone |
| `baseline-missing` | No baseline recorded yet | Review the copy once, then record the baseline |
| `target-missing` | The project has not installed the skill | Install it, or remove it from the catalog |

The report also states whether the target project's `AGENTS.md` references the copy. An installed skill with no load entry is not a valid distribution, and `-Check` fails on it.

## Boundaries

- The script never writes, edits, or deletes copy content; it only reads both sides. The single write is the baseline file under `-UpdateBaseline`.
- A symbolic link, junction, or file occupying the target path is refused outright.
- Skills outside the catalog are never written into the target project; skills the project maintains itself are untouched.
- This mechanism distributes RabiRoute-owned project skills only.

## How it differs from the other synchronization paths

| Mechanism | Synchronized object | Scope |
| --- | --- | --- |
| This page | RabiRoute-owned project skills | Upstream repository to the target project's `.agents/skills/` |
| [RabiLink cross-PC access](rabilink-peer-rpc_en.md) | Authorized reads on the target computer, without synchronized replicas | Within one trusted RabiLink application |
| LAN Agent resource catalog | Packaged `skills/*/SKILL.md` plus explicitly published documents | Authorized Agents pull them read-only on demand; see [remote Agent onboarding](lan-rabi-agent-bootstrap_en.md) |

RabiRoute does not push skills automatically. Local installation requires an explicit skill sync request. local Codex, DSH, and WorkBuddy sessions each load from their own workspace skill directories, and cross-PC persona access uses RabiLink to read the target computer rather than synchronizing persona data replicas.

## User skills and host ownership

The `agentSkills` section of `project-skills.json` records each source directory, audience, supported hosts and installation choice. Application-only entries use `install=false`. Shared runtime workflows belong to Rabi; repository development skills load only for development tasks. Private persona data is excluded.

The DSH enhancement plugin owns `skills/dsh-rabi-tools` and `skill-catalog.json`; `plugins/rabi-dsh-context` owns lifecycle events. Codex binding guidance remains in `plugins/rabi-codex-context/skills`. Search, plans and delivery policy have one shared owner.

### Installing into each local Agent endpoint (extension point)

Rabi-owned skills ship with the installation (the `skills/` directory of the installed release). Each Agent endpoint plugin implements the same pair of operations and projects that directory into **its own** skill directory:

| Operation | Effect |
| --- | --- |
| `skills.sync` | Copies Rabi skills into this endpoint's skill directory as real files; identical content is not rewritten |
| `skills.inspect` | Read-only report of which Rabi skills this endpoint has, lacks, or holds stale |

Manager-side entry points:

```powershell
# Copy into one Agent endpoint
curl -X POST "<managerBaseUrl>/api/agent-adapters/skills/sync?adapter=codex"
# Sync only the named skills
curl -X POST "<managerBaseUrl>/api/agent-adapters/skills/sync?adapter=dsh&names=rabiroute-build,plan-task-orchestration"
# Read-only check, writes nothing
curl "<managerBaseUrl>/api/agent-adapters/skills?adapter=workbuddy"
```

Each endpoint plugin decides its own skill directory: Codex uses `~/.codex/skills`, DSH uses `~/.dsh/skills`, WorkBuddy uses `skills/` under its home. Adding an Agent endpoint means implementing these two operations; Manager and the sync script stay unchanged.

**Installing and upgrading sync automatically.** Each endpoint plugin projects once during its own startup, so a fresh install or upgrade needs no manual sync. A failed skill install never disables the Agent endpoint: the real error is recorded and startup continues, leaving manual sync or a retry after diagnosis available. Set `RABI_AGENT_SKILLS=off` to disable automatic sync on one machine.

The trigger follows each plugin's own lifecycle: Codex has an explicit `start()`, while the DSH and WorkBuddy Managers trigger when they are created. Read-only installations do not sync.

**Always real copies, never junctions or symbolic links.** Links bind endpoints to each other and some hosts fail to scan through them; the installer refuses a linked target instead of writing through it.

The installer writes only catalogued skills and leaves every other source in that directory untouched. Each skill's `.rabi-skill-lock.json` records the files this mechanism installed, and only those files are removed when the source drops them; locally added files are preserved.

```powershell
node scripts/sync-agent-skills.mjs --target-root <real-skill-source> --host all
node scripts/sync-agent-skills.mjs --target-root <real-skill-source> --backup-root <external-backup-root> --host all --apply
node scripts/sync-agent-skills.mjs --source-root <DSH-plugin-source> --catalog skill-catalog.json --target-root <real-skill-source> --backup-root <external-backup-root> --host dsh --apply
```

Use `all` for a shared asset store, or `codex`, `dsh` and `workbuddy` for separate host directories. This is an explicit opt-in local installer, defaulting to dry-run: it never pushes in the background or automatically updates persona skills, configured personas, or Agent assets. Use `--apply` only for the explicitly authorized real target root. Existing unversioned files and local edits block replacement; complete semantic comparison and necessary merging before choosing the source projection.

**`--adopt --apply` authorizes replacing the target with the source projection and deleting files no longer present in that projection. It does not merely record the current target baseline or merge local edits into the source.** Preserve needed local content first and explicitly accept the replacement; timestamps never decide precedence. The installer snapshots selected trees in an independent external directory, verifies results, and restores the current skill after a write failure. Earlier successful skills retain their receipts, so the batch is not an atomic transaction. Each `.rabi-skill-lock.json` records source and installed SHA-256 hashes; an unpublished working-tree hash is not a released version.

Source, target, and backup roots must not contain one another. Existing ancestors and internal entries must not redirect writes through symlinks or junctions; backups cannot be ancestors of source or target either. Supply real paths verified with `realpath`. System aliases such as `/tmp` on Mac are also rejected: use the actual directory rather than treating this as lack of Mac support. Windows comparisons follow native case and separator semantics, not string-prefix containment. The tool is for trusted local directories without external concurrent writers; these checks are not atomic filesystem isolation against malicious link-swap races.

Cross-directory Markdown references resolve to the local source checkout in installed copies. Keep that checkout available and rerun projection after moving it. Paths and receipts remain machine-local; do not copy those projections to another machine or commit them into public skills. For cross-machine use, obtain the same fixed source commit and project on the destination machine.

Existing shared asset junctions remain intact: write their real source, not the links. Filter dedicated client entries by hosts. Shared scan roots may expose other hosts' entries, so host-only descriptions also restrict invocation. Discovery is not execution. The `skills.sync` extension point described above requires the opposite: what it writes must be a real copy, and a linked target fails outright rather than reusing the junction approach.

Run `npm run check:skills`, then rerun the installer without writing and require in-sync results. Verify host discovery, skill reading and actual first-turn tool calls separately. Public review includes references, scripts, tests and package output; remove private project, person, account, path and credential data while retaining accurate product identifiers and required license attribution.