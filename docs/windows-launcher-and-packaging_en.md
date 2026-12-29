<!-- docs-language-switch -->
<div align="center">
English | <a href="./windows-launcher-and-packaging.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Windows Desktop Launch and Packaging

Windows Host, Developer activation and rollback launch with the current user's permissions. Xiaomi Home requests authorization for local HAOS during endpoint setup. Plugin installation, Host startup and opening settings all work with standard permissions. See [camera events and HA recovery](home-camera-events_en.md) for the privilege boundary and verification steps.

Build and packaging run with standard permissions, and packaging uses `--self-test` for its smoke check. Automated setup verification uses `RabiRouteHost.exe --command activate`, which also applies to the historical release used in upgrade tests. Developer activation reuses the installed bootstrap. Update older bootstraps through the full Windows release to adopt the new background-start behavior.

The next invocation of an existing highest-privilege Host logon task verifies ownership, changes the task to standard privileges and starts the current Host through the desktop. The task retains its logon setting, action, account and priority.

After the existing task-ownership check, Host returns immediately when logon autostart already has the requested value. It does not re-register the task or require an elevated token for an unchanged value. Actual changes retain the original Windows permission boundary; install commit and snapshot restore use the same owner. Adjacent native regression: `dotnet run --project desktop/windows-bootstrap-autostart-tests/RabiRouteAutostartOwner.Tests.csproj -c Release`. These checks use a controlled OS adapter for the original owner and do not prove actual logon behavior.

The Windows package has one application-lifecycle entry: `RabiRouteHost.exe`. Manager owns business state and the tray/task window is presentation; both are same-generation children created by Host. The tray is neither a lifecycle owner nor a second desktop application.

Generation retirement waits for the original Job to become empty and for the original Manager and tray kernel process handles to confirm exit before releasing ownership or launching a replacement. If exit remains unconfirmed, Host revokes the Manager endpoint, retains those handles and the original cleanup operation, and keeps its control surface available in `faulted`. The original restart/quit operation receives `generation_exit_unconfirmed` with its original operationId. Fenced recovery resumes that same cleanup before replacement; faulted quit reports `stopped` only after confirmed exit. Identity reset cannot bypass this boundary.

## Process names, icons, and ownership

The build writes product metadata and `assets/rabiroute-icon.ico` into the actual executables before manifest hashing. A command-line title does not replace executable identity.

| Purpose | Task Manager name | Executable |
| --- | --- | --- |
| Application lifecycle | RabiRoute Host | `RabiRouteHost.exe` |
| Manager and background workers | RabiRoute Runtime | `runtime/RabiRoute.Runtime.exe` |
| Tray and desktop windows | RabiRoute Desktop | `desktop-runtime/python/pythonw.exe` |
| Local speech service | RabiSpeech | `runtime/speech/RabiSpeech.exe` |
| Windows remote Agent main process and workers | Rabi Agent Runtime | `runtime/windows-<arch>/RabiAgent.Runtime.exe` beside the private configuration |
| Remote Agent desktop panel | Rabi Agent Tray | `dist/native/RabiAgent.Tray.exe` |
| Remote Agent terminal | Rabi Agent Terminal | `dist/native/RabiAgent.Terminal.exe` |
| Remote Agent computer operations | Rabi Agent Computer | `dist/native/RabiAgent.Computer.exe` |

The standard speech Python receives the same branding without requiring optional speech models. Modified interpreters retain engine versions and copyright while removing the upstream signature that no longer applies; branded files do not claim upstream signing. The first migration from `runtime/node.exe` changes the firewall executable path once; subsequent releases keep it stable. Independent third-party applications retain their own identity.

Manager directly starts the branded speech executable in packaged mode; source mode without portable Python retains its PowerShell entry. Descendants inherit the same Windows Job owned by Host. The process tree may have several levels while one Host owns the whole generation. Task Manager grouping and parent PIDs are diagnostic clues; check live Job membership before calling a process orphaned. Host status contains a publication-time member snapshot rather than a live complete list.

Adopting new executable identities requires a Host-managed generation switch. A source build or isolated test does not mean the installed application has adopted them.

### Module shutdown and process trees

Shared Windows process leases create a separate Job before launch. A trusted Node entry joins using its own original handle before importing business code or starting a Python, PowerShell or other target. Node IPC, arguments and module preloads preserve their semantics. A root exit does not release descendant leases; the current Job must be empty and all acquired original member handles must signal exit. Failed admission never executes the business entry. Initial cancellation stops the unadmitted root before terminating the Job.

Internal callers use structured `fork` / `spawn` descriptors rather than executing arbitrary factories before acquiring ownership. `--import`, `--require` and `NODE_OPTIONS` preloads run after admission, with package resolution retaining the original working directory and ESM/CJS conditions. Fork loader/eval/env-file/config-file startup modes that cannot be migrated equivalently fail before creation with migration guidance instead of silently dropping arguments. This new kernel-tree proof targets Windows; Linux keeps its existing implementation without claiming cgroup-level cleanup.

- A module owns the processes, descendants, in-flight work and resource handles it creates. Host's generation-wide exit guarantee does not replace cleanup when an individual module is disabled.
- Hot replacement explicitly transfers the same resource owner; failed preparation retains existing resources. Final shutdown closes admission, finishes accepted work and confirms that the owned tree has exited before releasing records, configuration or device sessions.
- Failed or uncertain termination and unreadable identity retain the original record and retirement fence. Reconcile that owner before creating a replacement.
- Windows tree ownership is proven by kernel Jobs and original handles. Root-process exit, IPC disconnection, sending a termination request or a fixed delay alone does not prove descendant cleanup.
- An existing external QQ, independently started application or external model service retains its identity and lifecycle; the module owns only its connection. Check Task Manager grouping separately from parent relationships and Job membership.

Regression checks cover normal shutdown, deadlines/cancellation, crashes, root exit before descendants, module disable, hot replacement, retry after failed cleanup and preservation of external instances. Camera and model owners retain processes after termination failure; compilers and helpers report completion only after actual closure. Process-entry changes also verify build outputs, signed asset catalogs and the actual installed files.

See [Rabi Agent](../apps/rabi-agent/README_en.md) for the Windows branded bundle, fixed runtime path and startup entry. It explicitly adopts a verified matching Node/npm version and architecture, without editing the system interpreter or adding architecture-specific binaries to the generic Node source release.

### Startup artwork

[Theme Workshop](user-guide/interface-theme_en.md) configures an icon and effect for this PC or for a theme. The Manager reads local and selected theme designs from `data/desktop/startup-designs` and publishes `data/desktop/startup-theme.json` with a local icon under `startup-theme-assets`. The Windows launcher and desktop remote viewer read the cache directly. Missing or unreadable artwork falls back to the Rabi icon. Taskbar, shortcut and executable icons stay unchanged.

## Load on demand at startup

When opening the application, Bootstrap uses `current.json` to locate the local version and Host Core. It does not read the release manifest, enumerate the complete package, or hash every file. A missing, malformed or stale manifest, an extra backup file, or changes to unrelated resources do not block the whole application from starting.

Host logs a warning about retired lifecycle files and continues without executing those entries. Failure of that check or its warning also does not interrupt Host startup. Each feature reports and handles its own loading failures without disabling unrelated features.

Build and installation tools can still use release manifests to identify artifacts, verify candidates and establish rollback ownership. Those offline operations are no longer a scan performed whenever the application opens. Version-path resolution, actual Host Core loading, the single Host owner and generation fences retain their respective runtime responsibilities.

## Controlled file lists for local snapshots without Git

`build-windows-release.ps1 -TrackedFilesManifest <local-json>` replaces `git ls-files` enumeration for the existing release trees. Omitting it preserves Git behavior. The nonempty contract is `{ "version": 1, "files": [{ "path": "scripts/example.mjs", "sha256": "<64 hex>" }] }`. Export eligible paths from the verified source checkout's Git index, then hash the actual snapshot files. Keep this manifest as a local execution artifact, without committing machine paths. It is not a signature and does not prove Git tracking or publication authorization by itself.

Manifest mode rejects duplicates, path escapes, private data/environment paths, reparse points, missing files and hash drift; copied files are hashed again. It never enumerates untracked files. New runtime dependencies require independent review and explicit required-file or runtime-closure inclusion. Do not use an empty manifest or fabricate a Git repository to bypass this boundary. Final release manifests and dependency checks remain necessary. Run `scripts/Test-ReleaseTrackedManifest.ps1` locally for isolated validation; it starts neither Host nor an installer. Packaging is separate from installation: use a fresh output directory, not an existing runtime directory.

## Installation, upgrades, and recovery

For routine upgrades, use [Update Center](update-center_en.md). The public channel selects a release and recovery assets from signed history. A separate worker verifies the live generation, idle state, plugin settings and local digests before handing the selected components to the installer transaction. It checks the new Manager generation and running plugin versions and attempts recovery on failure. Both Host releases must appear in the signed catalog.

### Release and acceptance criteria for installation and updates

The Windows Setup base installation includes Host, Manager, the Web UI, the tray, and their shared runtime. Custom installation offers individual Agents, message endpoints, and the Remote Controller. Select Remote Controller to let this PC receive remote desktop control, capture screenshots, record, and display annotations. The base Web UI can still control connected computers with a desktop worker. The Roles module lets you select Memory, Plans, and Desktop Pet independently. Setup includes the dependencies of each selection and verifies every component archive against SHA-256. Place the component ZIPs next to Setup for an offline installation. The full portable ZIP includes all modules.

Open Setup and choose Recommended or Custom. Recommended uses the default location and modules, or keeps the location and installed modules of an existing installation. Custom lets you choose the location and modules. Setup asks before replacing RabiRoute program files in an existing folder. Both paths continue directly to installation. Select Finish when the installation succeeds. Upgrades keep the existing Windows sign-in setting. Setup retries component acquisition and records diagnostic details in its log.

For a silent base installation, pass `/COMPONENTS="core,desktop"`. Additional selections use names such as `remote_controller`, `agents\agent_codex`, `messages\endpoint_webhook`, and `roles\role_plans`. Role is optional as a filter or context for general search and delivery. Targets inside a role require that role's identity.

For a user installation or update, start with the [install and update guide](../INSTALL_en.md) to select the channel and entry point.

See [Getting Started](getting-started_en.md#check-for-a-public-windows-update) to check the public channel. The Windows release workflow collects the installer, portable ZIP and each component against the checksum list. Separate disposable Windows runners test a clean install and an upgrade from an earlier public release. Both check the Host, Manager and WebGUI before the optional publication step. Run **Release Windows package** in GitHub Actions with the default `publish_release=false` to check a candidate. Setup logs from a failed installation are available in the run artifacts.

“Update to latest” means the latest published version for this computer's selected channel and platform. Check the installed version, channel and target before updating. Use the published installer or component for routine installs and updates. When a specifically requested version exists only in source, report the gap and have the release owner prepare the missing artifact.

The release owner builds the installer and its required components from fixed source, dependencies and tooling in the release environment. Qualify the same candidate against the scenarios below before marking it available. Record the version, artifact digest, starting state, elapsed time, manual steps and outcome. Compiling source, editing lockfiles and adjusting build safeguards belong in the release environment. A user installation that requires these steps fails acceptance.

| Scenario | Passing result |
| --- | --- |
| Clean Windows install | Install from the actual distribution entry on a clean supported system. Start the Host and open its WebGUI through the normal user entry. The installer handles runtime prerequisites without a preinstalled development toolchain. |
| Upgrade an existing installation | Start with a supported older version and representative existing configuration. Upgrade through the supported entry and verify the running version, device identity and retained settings. Recheck previously working features affected by the update, using the features enabled on that installation. Record pre-existing offline or degraded states. |
| Interrupted or failed installation | Setup retries recoverable component acquisition errors and records the failed stage and diagnostic details. Verify the previous version still works after a pre-switch failure. Restore and verify it if startup fails after switching. Release acceptance checks the original transaction and rollback status. Setup shows a brief result. |

Packaging rebuilds only `version-payload`, `distribution` and this version's installer artifacts, rather than clearing all of `OutputRoot`. Existing artifacts are copied to `build-backups/<random ID>` and verified file by file with SHA-256. Newly built Desktop/Host runtimes and unrelated sibling files remain intact, so runtimes may occupy separate child directories inside `OutputRoot`. Overlap with payload/distribution, escaped paths and reparse points in the backup fail before deletion. See `scripts/release-output-lifecycle.test.mjs` for the regression fixture.

A portable ZIP and `SHA256SUMS.txt` are also published. The ZIP uses the `RabiRouteHost.exe + current.json + versions/<releaseId>` layout and must be extracted only into a new empty directory; use Setup for every existing installation. Setup embeds that exact ZIP, stages it on the installation volume, verifies every manifest hash and size plus private-path, reparse-point, and Host self-test gates, then issues a generation-fenced quit. Only a valid candidate can atomically replace `current.json` and the bootstrap; failure restores the previous pointer and bootstrap. Exactly identified retired lifecycle entries move into installer-owned, non-executable quarantine names ending in `.retired`; rollback or power-loss recovery restores them in place, while foreign and similarly suffixed files never move. `data/`, `logs/`, and foreign files are neither overwritten nor removed by uninstall. Windows packages are currently unsigned, so verify the checksum before accepting a SmartScreen unknown-publisher warning.

Recovery of an older install transaction performs a read-only ownership check before restoring the pointer/bootstrap, startup settings or scheduled task, moving quarantine entries, deleting a version, or cleaning up transaction evidence. The current `current.json` must be byte-identical to that transaction's saved backup or candidate and have a valid pointer structure; the bootstrap must also match its backup or candidate. A file that originally did not exist may remain absent or match the candidate, allowing the two files to independently occupy old/new states during an interrupted switch or rollback. Missing required backups, identity, or matching evidence fails closed. A third release, corrupt pointer, or bootstrap drift rejects recovery and retains the journal, backups, and related resources rather than overwriting a later successful release. `rolled-back` may still describe an incomplete rollback, so it is not grounds to discard or skip a journal. Preserve evidence and investigate an ownership rejection; do not delete the journal and retry blindly. This check is not a full terminal-state redesign and does not establish ownership of later startup-setting changes.

Release-manifest generation checks the in-process Web entries declared by enabled plugins in the desktop profile. Each entry must exist inside its package; otherwise packaging fails with the plugin identity and missing path. Rebuilding plugin packages alone removes entries generated by the later Web build, so complete Web Bundle synchronization before freezing release artifacts. Manager health and a downloadable HTML document are not sufficient acceptance checks: also read the module catalog pinned to the HTML `webRelease` and its module entries.

To recover an existing transaction without starting another installation, append `-RecoverOnly` to the complete original `Install-RabiRouteReleaseTransaction.ps1` invocation. This uses the same installation mutex, read-only ownership checks and recovery flow. Later releases and file drift are rejected; journal validation is never skipped. Success returns `state: recovered` without extracting a candidate, quitting Host or creating another transaction. With no pending transaction, the current installation stays unchanged.

### Installer child-process failure evidence

Transaction `Invoke-Checked` applies Windows argument quoting to preserve empty arguments, spaces, quotes and trailing backslashes. Each invocation writes uniquely named `*.stdout.txt` and `*.stderr.txt` files under the current `transactionRoot`. The directory is created with candidate/backup before the first candidate self-test; no previous transaction or shared temporary directory is reused. Nonzero exits still fail immediately, without automatic replay or bypassing the generation fence. The failure journal adds only the operation label, exit code and evidence paths, never raw output. Launch exceptions are stored separately in `*.launch-error.txt`; an unavailable exit code fails closed as `unknown`.

Internal Host calls in `Stop-RabiRouteHostFenced.ps1` retain their own stdout/stderr on nonzero exit, invalid JSON or missing `ok:true`, with paths only in the exception; successful calls still remove their internal evidence. Business JSON errors may appear on stdout, so inspect both streams. Failed transactions retain their directory for inspection; successful transactions still remove the entire staging directory. Raw files may contain sensitive information and should not be uploaded directly. An older journal containing only `Fenced Host stop ... ExitCode=1` does not establish the root cause, and the argument fix alone does not prove the real installation failure is resolved. The archive entry below still accepts only its original exact legacy error text, not new errors containing evidence paths.

### Case-variant names in the inherited environment

Setup's Windows PowerShell child may inherit a native environment block containing both `NO_PROXY` and `no_proxy`. Output redirection makes .NET Framework construct a case-insensitive dictionary in `ProcessStartInfo.get_EnvironmentVariables`, causing a duplicate-key `ArgumentException` before the candidate bootstrap self-test actually starts. This is not a failed bootstrap self-test and does not justify changing the generation fence.

Before each redirected launch, the install and stop scripts inspect all environment variables: names are grouped with `OrdinalIgnoreCase`, and values are compared exactly with `Ordinal`. Equal-value duplicates lose only redundant entries, leaving one original entry, including an empty value. Different values fail before the target starts; `*.launch-error.txt` records the conflicting name and remediation guidance, never environment values. Align the conflicting values in the environment that launches Setup before retrying; neither uppercase nor lowercase wins automatically. Proxies are neither cleared nor disabled, and user/system environments are not changed. Normalization affects only the current install/stop script process and its subsequent children.

Both standalone scripts carry the same small function, with a regression test enforcing equality. Existing Setup embedding stays unchanged and no separately deployed helper is added. `node --test scripts/windows-environment-case.test.mjs scripts/windows-invoke-checked.test.mjs` launches Windows PowerShell with a temporary native `CreateProcessW` environment block to cover actual duplicate inheritance, equal/conflicting/empty values, preservation of unrelated values, and existing argument/log behavior. It does not perform a real installation or Host quit.

### Archive an old rolled-back journal after manual verification (narrow case)

The independent maintenance entry `scripts/Archive-RabiRouteRolledBackTransaction.ps1` **has no default installation path and is never automatically called by Setup or Developer Channel**. First manually establish that a later third release was successfully published and record the current pointer and old journal SHA256 values. Omitting `-Archive` performs read-only admission; actual archival requires separate explicit authorization and that switch:

```powershell
# Supply manually verified values; do not execute these placeholders unchanged.
.\scripts\Archive-RabiRouteRolledBackTransaction.ps1 `
  -InstallRoot '<canonical-local-install-root>' `
  -ExpectedCurrentReleaseId '<verified-current-release-id>' `
  -ExpectedJournalSha256 '<64-hex-journal-sha256>' `
  -ExpectedCurrentPointerSha256 '<64-hex-current-json-sha256>'
# Admission is not archival; append -Archive with identical parameters only after approval.
```

For large packages, explicitly append `-Verbose` to see start/completion of the `transaction-tree`, `release-tree`, `manifest-hash`, `extra-files` and `cas` stages, with a manifest count after every 1000 verified entries; `scope=staged-candidate` and `scope=current` identify the release being checked. Progress is off by default and changes no validation or admission rule. Messages use PowerShell's Verbose stream (stream 4); the success stream still returns only final JSON. An external `powershell.exe` console may render progress on standard output, so machine consumers must redirect it separately at the PowerShell invocation layer with `4> '<progress-log-path>'`, rather than parse merged console text as JSON. A completed stage is not proof of completed archival or runtime health.

Admission currently requires `rolled-back`, empty `quarantineMoves`, `versionMoveState=not-started`, boolean `versionCommitted=false`, `legacyTaskMigrationState=restored`, `autostartState=captured`, and the exact error `Fenced Host stop failed with ExitCode=1.`. All of these additional conditions must hold:

- The old transaction originally had a pointer and bootstrap, with intact backups. The installation destination `versions/<old-release>` and quarantine directory must be absent. Current is neither the backup nor candidate release.
- A `not-started` move normally leaves the complete candidate under `.install-staging/<transaction-id>/candidate`; that is not a committed installation version. The candidate must now be intact: its root contains only a nonempty bootstrap, valid `current.json` and `versions`, whose sole version matches the old journal. Candidate and current release share one read-only validator for the complete manifest, file sizes/hashes, required entries, extra files, canonical payload/releaseId and reparse boundaries. Missing or damaged candidates are rejected. All candidate evidence stays in place and no candidate program is executed. The candidate bootstrap is checked only as a regular nonempty file with a safe path; the release manifest does not cover the root bootstrap, so this does not authenticate its signature or independent provenance.
- The old task backup explicitly records `wasPresent=false, wasRunning=false`, without XML. Both startup-link snapshots explicitly record absence. An existing settings snapshot must match its saved hash. Current user settings, shortcuts and scheduled tasks are neither read nor restored.
- The complete current manifest passes required-file, every-file size/hash, extra-file and canonical payload/releaseId checks against the pointer. The root bootstrap matches the old backup byte-for-byte. These are read-only file checks, not Host execution, self-test or runtime health requests; the operator must independently verify runtime health.
- Installation and evidence paths must be canonical local absolute paths, without escapes, aliases or reparse points in ancestors or evidence trees. Missing/conflicting evidence and all other states are rejected read-only, with no force bypass.

The entry shares the install/Developer mutex and checks journal/pointer SHA256 before and after acquisition and immediately before commit. It first persists the original journal bytes using `CreateNew`, `WriteThrough` and `Flush(true)` into the transaction-owned `.install-staging/<transaction-id>/journal-<sha256>.original.json`, then moves the active journal without replacement to `journal-<sha256>.removed.json` in the same directory. Versions, backups, candidates, snapshots and interrupted `.pending` evidence are retained; nothing is deleted or restored, and the old journal state is not rewritten. Retries recognize both durable-original-before-move and completed-move states; conflicting archives are never overwritten. This `Local\` mutex/CAS contract fences only cooperating writers in the same Windows logon session using the same canonical root. Before execution, exclude writers in other logon sessions or using different filesystem aliases; it does not guarantee cross-session exclusion, protection against malicious local-administrator replacement, or storage hardware power-loss semantics. Existing installer recovery gates remain unchanged; this is not a general claim that every `rolled-back` transaction completed.

## Lifecycle ownership

Background failures are separate from core API readiness: memory-consolidation and other background incidents alone do not degrade `health.state`. `health.backgroundState` and `health.backgroundIncidentCount` retain the failure state, with details in `backgroundLifecycle` and logs. Required capabilities, plan-storage startup and Route readiness checks remain unchanged. Background work backs off independently without blocking unrelated APIs. Uncertain memory delivery persists a pending receipt; subsequent attempts only read the original receipt and never automatically resend an unconfirmed message. Removed schedule targets no longer contribute to current failure summaries.

Each health probe has a thirty-second deadline, and rebuilding still requires three consecutive process-probe failures. A cold plan-storage `/health` request may take several seconds within that deadline. Host retains generation, instance, PID, endpoint and event-loop liveness checks against the accepted READY. With a valid HTTP response and `live=true`, `requiredReady=false` reports a degraded generation instead of rejecting startup or rebuilding the whole application. Manager still reports the missing capabilities truthfully. Unreachable endpoints, wrong identities, non-live responses and malformed probe metadata remain failures. This tolerance does not replace diagnosis of long stalls.

When discovering allowed workspaces for the thread bridge, Manager queries only task IDs, directories and archive flags from the Desktop index, retaining the latest ten-thousand-record scope. It does not load task bodies or the sidebar-name index. Task-name resolution and model settings remain governed by the existing Desktop owner contract; workspace discovery does not replace delivery identity checks.

Host enters `faulted` after five generation failures within fifteen minutes and stops automatic rebuilding until an explicit Host restart command, bounding minute-long failure cycles. During the first three minutes, Manager samples CPU at 10 ms and writes `startup_cpu_sample` every ten seconds to `logs/manager/manager-runtime-YYYY-MM-DD.jsonl`. Records contain elapsed time, timer delay and the top twelve function locations, not messages, arguments or full absolute paths. Sampling opens no debug port, stops automatically and does not block startup on failure.

| Component | Owns | Does not own |
| --- | --- | --- |
| RabiRoute Host | Per-user singleton, application generation, child Job, startup order, bounded restart, local control commands | Routes, plugin business logic, WebGUI state, desktop presentation |
| Manager | HTTP API, business facts, plugin generation, persistence, Routes and Gateways | Windows application singleton, starting the tray, repairing the tray |
| Tray/task window | Render Manager DTOs, collect user actions, open the current WebGUI, request Host exit | Start or stop Manager, scan ports, write business files, remain resident alone |
| Manager plugin | Provide declared capabilities within a Manager generation | Own the Host/Manager/tray application lifecycle |

```mermaid
flowchart TD
    A[User, login startup, or installer] --> H[RabiRoute Host]
    H --> J[Windows Job for this generation]
    J --> M[Manager child]
    M -->|same-generation READY: generation + instance + URL| H
    H --> T[Tray/task-window child]
    T -->|HTTP DTO / command| M
    T -->|named pipe: activate / quit| H
    M --> P[plugin generation]
```

Host uses a per-user named Mutex for single instance and a per-user named pipe for `activate`, `status`, `restart`, and `quit`. A second launch activates the existing Host instead of creating another Manager or tray.

Manager also holds an operating-system named-pipe lease derived from the current user and product-install identity, preventing a legacy/manual entry from becoming a second state writer. Windows releases the lease with the process. `manager-instance.lock` is diagnostic metadata only; ownership no longer depends on whether a reusable PID happens to be alive, so power loss, Job termination, or PID reuse cannot permanently lock Manager out.

For every application generation, Host creates a new Windows Job. Manager and tray are created with `CREATE_SUSPENDED`, assigned to the Job, and then resumed, so closing Host or the Job cannot leave orphan children. Manager starts first. Host accepts only a structured READY carrying the expected `applicationGenerationId`, Manager PID, `managerInstanceId`, and loopback `baseUrl`; the tray starts only after that validation succeeds.

Workbench saves the verified Host Job scope before launching a local command or native CLI. After a crash, restart, or upgrade, Manager can confirm that the original local process tree exited by checking that its named Job has disappeared in the same machine, Windows session, and Job namespace. Recovery releases the original execution's resources and leaves exit code, artifacts, and external outcomes unconfirmed. Historical records without this scope, different Windows sessions, and lookup failures still require original execution evidence.

Each release still stores its manifest-validated Node.js copy at `versions/<releaseId>/node.exe`. Before Manager starts, Host verifies and synchronizes that file to the fixed install-root path `runtime/RabiRoute.Runtime.exe`; Manager, Routes, and workers all start through that path. An upgrade changes release content without changing the network-program path seen by Windows, so enabling LAN WebGUI or RabiLink LAN remote access no longer causes a new firewall prompt for every `releaseId`. Host repairs `runtime/RabiRoute.Runtime.exe` when it differs from the active release copy. Uninstall removes it only when the hashes match and preserves every other file.

Host also provides Manager and Desktop with a read-only package root (`RABIROUTE_PACKAGE_ROOT`) and a stable writable state root (`RABIROUTE_STATE_ROOT`). Desktop loads code and icons from the package root, while screenshot images, region history, pin state, selected-text settings, and generated COM caches are written only under the installation root. Runtime data does not enter `versions/<releaseId>`. Release manifests serve build and installation tools; normal startup and status reads do not scan the entire version.

## Instance identity reset

Use the [reset button in RabiLink configuration](user-guide/instance-identity_en.md) for normal operation. Manager sends the confirmed request to the official installed Host. Host checks the actor, current generation and operation ID, persists `queued`, then stops the generation and executes the offline identity transaction. Backups are private. Host supplies `RABIROUTE_HOST_EXECUTABLE`; the page cannot select an executable. Remote management proxies cannot call the reset API.

If copied identity checks prevent Manager startup, use the formal Host recovery command. Run `RabiRouteHost.exe --command status --json` and take `controlFenceGenerationId` from current status (a healthy runtime may also use `applicationGenerationId`). Read current `rabiGuid` from runtime `data/Config.json`. Write only this GUID and a fresh UUID to a private UTF-8 request file: `{ "operationId": "<new UUID>", "expectedGuid": "<current GUID>" }`. Then run:

```text
RabiRouteHost.exe --command reset-instance-id --application-generation-id <current fence> --identity-reset-request <absolute private request-file path> --json
```

An absent Host, missing or stale fence, or mismatched GUID never permits an unconditional reset. `queued` means acceptance only. Result state is in `data/rabilink/identity-resets/<operation ID>/host-status.json`; backups and the identity transaction receipt are in the same directory. If a request or acknowledgment is lost, query the original operation instead of generating another operation and replaying. After restart, rediscover `managerBaseUrl` through Host, check `/meta` generation and instance, then read the new identity.

On cold start with `identity-reset-pending.json`, Host recovers that operation before launching Manager. Recovery verifies all files against backups and before/after hashes. Unconfirmed recovery retains the transaction and faults; do not delete markers, quit without a fence or start Manager separately. Machine ownership is not network authorization and grants no additional services to other PCs.

## Traceable design basis

This design borrows lifecycle invariants, not another project's process layout or ports:

- On Sunshine's current `master`, [`src/system_tray.cpp`](https://github.com/LizardByte/Sunshine/blob/master/src/system_tray.cpp) runs the tray as a managed thread inside the Sunshine process, and its quit callback calls [`lifetime::exit_sunshine`](https://github.com/LizardByte/Sunshine/blob/master/src/entry_handler.h). Tray actions therefore return to one application-exit boundary instead of creating an independently resident program.
- Sunshine's Windows [`tools/sunshinesvc.cpp`](https://github.com/LizardByte/Sunshine/blob/master/tools/sunshinesvc.cpp) places the child in a Job with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, watches child exit, and on normal stop requests graceful termination for up to 20 seconds before force termination. RabiRoute retains the single owner, Job, unified quit/restart, and graceful-then-force invariants.
- RabiRoute Manager runs on Node.js, the tray runs on Python/Qt, and plugins need separate fault domains. RabiRoute therefore uses Host plus two same-generation children instead of putting the tray on a Manager thread. This intentional runtime difference does not dilute Host's sole lifecycle ownership.
- DSH informs only plugin scopes and dependency-aware unload: RabiRoute applies generations, `readyRequires`, process leases, and reverse-dependency release. A DSH-style in-process isolate is not treated as a security sandbox; RabiRoute `in_process` is a trusted extension and `isolated` is a separate fault domain, while OS permissions remain the actual security boundary.

Sunshine's fixed base-port convention is not one of the adopted invariants. RabiRoute does not write a fixed installation port; Host caches only the last successfully started port, while the current generation still binds, publishes, and validates it again.

## Startup failure caused by duplicate environment keys

If the Host log reports `An item with the same key has already been added. Key: NO_PROXY` with a stack pointing to `BuildEnvironmentBlock`, an older Host cannot handle inherited variable names that differ only in case. This does not indicate damaged knowledge data or require deleting system proxy settings. The fixed Host merges inherited variables using Windows case-insensitive name semantics (the last enumerated value wins), then applies explicit Host overrides; a `null` override removes the key. The output remains a key-sorted, double-NUL-terminated UTF-16 environment block. Parent/system environments are unchanged and variable values are not logged.

Install the fixed Host Core through Setup or the local Developer Channel, preserving existing data and a version rollback point. Retrying the same old Host does not fix this failure. After recovery, obtain the URL dynamically from Host `status`, match the generation, instance and PID against `/meta`, and verify the WebGUI document and its module entries. Do not scan ports, start Manager independently or replace DLLs inside the active version.

## Host status query receives no response

`RabiRouteHost.exe --command status --json` reads the Host control pipe directly. Host answers valid `status` requests before inspecting the peer. Lifecycle commands retain actor verification and durable auditing. A timeout, disconnected pipe, denied access or damaged response returns `ok:false`, `state:"unknown"` and exit code 2. Without a response, Host presence remains unconfirmed. An existing Host reports its actual `faulted` state through its response.

On first launch, a preflight probe that cannot connect still proceeds through the existing startup path. The startup window continues waiting for an actual response. Preserve the query error and inspect Host logs, then use the formal startup or recovery entry.

When you open RabiRoute from the desktop, the logo lights up as startup progresses. The stars follow the current theme and stay still when Windows animations are off. The launcher embeds `assets/rabi-starlight.json` in its executable. The desktop viewer installs a local copy of the same file.

## Dynamic Manager endpoint

Developer Channel stages Qt dependencies at the short local `%TEMP%/rabi-qt-<unique-id>` path to avoid Windows PowerShell path limits during dependency pruning. The complete tray is still rebuilt and included in the candidate; installation and business data locations stay unchanged.

On its first launch, Manager passes port `0` to the operating system and receives an available loopback port. Host then records the port only after the complete generation passes health admission. The next generation tries that port first. If it is occupied, blocked by browser Fetch, or the cache is invalid, Manager automatically asks the operating system for another safe port and Host replaces the cache after the new generation passes health admission. Normal restarts therefore retain the WebGUI address while port conflicts still self-recover.

The cache stores only a port, never a URL, `applicationGenerationId`, or `managerInstanceId`. Endpoint identity still consists of:

- `applicationGenerationId`: the generation created by Host;
- `managerInstanceId`: the Manager instance in that generation;
- `managerBaseUrl`: the generation's actual loopback URL;
- Manager PID: READY must come from the child Host just created.

Host status and the tray carry these fields. They are not guessed by scanning ports or reused across generations. The tray validates both generation and Manager instance through `/meta` and only presents Offline on failure. Host's independent health probe is the sole owner that rebuilds the complete generation after consecutive unreachable or identity-mismatch results.

Query the current state with:

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command status --json
```

Only the returned `managerBaseUrl` is the current WebGUI and local API address. **Open RabiRoute WebGUI** in the tray opens this Host-bound address.

## Start, restart, and quit

Installed RabiSpeech uses the stable `runtime/speech/RabiSpeech.exe` entrypoint while the current release supplies `windows_host.py`, business code and dependency locations. The verified release prepares the entrypoint on first launch, leaves identical bytes untouched and replaces changed bytes atomically. A running executable that cannot be replaced fails explicitly instead of falling back to a versioned executable path. Routine updates therefore retain the Windows firewall path identity. Migration may still require one authorization. No public-network allow rules are created or expanded; existing listener and phone connection settings are preserved.

The installed Start-menu, desktop, and login-startup entries launch `RabiRouteHost.exe` directly. The source repository no longer provides a production-launch compatibility entry. Use `npm run dev` for source development or `npm run dev:hot` when WebGUI hot reload is needed. To validate a built Windows runtime, start only `RabiRouteHost.exe` from the local build or installation directory.

For routine changes, [choose the update path for the affected component](../skills/rabiroute-build/SKILL.md#按变更选择发布入口). Use the installed version's plugin activation, Web patch, tray switch, or source patch entrypoint. Verify the active component version and the behavior that changed.

Use the Developer Channel when a full generation update is explicitly requested or when compatibility checks against the running baseline show that it is required. Copy the NAS source into a local development directory, install the locked dependencies, and run the following command locally.

```powershell
.\scripts\Publish-RabiRouteDeveloperCandidate.ps1 -SourceRoot C:\path\to\local\RabiRoute
```

For an existing immutable candidate, run `Invoke-RabiRouteDeveloperApply.ps1 -CandidateRoot <path> -Preview` to read the current application generation, Manager PID, component changes, and whether Host Core differs. Preview is read-only. Use the documented compatibility and source patch checks for their respective results.

Developer activation preserves the installer's `componentsInstalled` selection in `current.json`. Installations without that field keep their default behavior. If the field has an invalid type, activation stops before shutting down the running Host. Rollback restores the complete previous release pointer.

Developer packaging copies the embedded MCP runtime from a single build, including the version metadata, server entry point and computer card. Standalone MCP installations keep the entry point configured in each client.

When packaging a Git checkout, the developer channel refreshes `src/plugins` with the Windows installer's public file rules, drops retired sources and retains the native speech executable. For a frozen source tree, pass `--tracked-manifest <file>` to `new-rabiroute-developer-candidate.mjs`. Use the Windows build's version 1 manifest with a `path` and `sha256` for every tracked plugin source. Compiled overlays without Git or a manifest retain the base source copies. Check the active Manager's loaded package and hash to verify which version is running.

Before sealing a developer release, the builder replaces the prior setup and recovery scripts with the current build’s copies. For releases with a Web snapshot it rebuilds `web-release.json`, `web-release.zip` and `web-release-info.json` from the final backend and page assets. It checks the hash of every ZIP entry in memory and skips the source tree’s `dist/web-patches` cache. A missing snapshot builder or setup dependency stops packaging and leaves the current installation in place.

The Developer Channel runs the incremental build locally, derives a manifest-identified candidate from the current immutable version, then uses the single Host for a fenced quit, an atomic `current.json` switch, and a complete new application generation. It verifies Host→Manager/Tray ownership plus the dynamic URL and `/meta` identity. A failed candidate restores the previous pointer and runtime automatically. It never runs code from NAS, starts Manager or Tray directly, or creates release archives. Changes to `package-lock.json`, the root Bootstrap, or dependency runtimes still require a full release. By default it rebuilds both the tray Desktop runtime and Host Core so a candidate cannot silently reuse stale binaries from its base. Pass `-RebuildDesktopRuntime:$false` or `-RebuildHostCore:$false` only when deliberately reusing the installed build.

When a candidate reuses an installed tray runtime, it omits the `__pycache__` directories generated by Python at startup so writable caches stay out of the release manifest. The candidate still includes the tray source.

Repeated activation checks the installation pointer, candidate digest, and Host status field `applicationReleaseId` for the same ready generation. For an older Host without the release ID, it uses the Manager entry path when that path is available. Matching evidence returns `changed=false` and preserves the running processes. A completed candidate switch returns `changed=true`.

Candidates fully replace `docs/`, `plugins/`, `skills/`, and `source-patches/` from the current source tree, removing retired files in those candidate layers. This prevents stale interface contracts, missing module development guides, and old plugin entrypoints or catalogs. Missing input directories fail candidate construction without changing the previous version. Business data, patch operation receipts, and dynamic registration records are not release directories and are not cleaned by the build.

Both root README language versions and changelogs must also come from the current build source. A missing file fails construction instead of retaining the base release's old instructions.

Before construction and before sealing, validate the built `dist/plugins/profiles/desktop.json`, every enabled plugin's manifest, identity and runtime entries, and Web Bundles with their assets. Missing plugin directories or profiles fail construction so an incomplete build cannot be sealed and used to stop the previous service. Do not independently clean or rebuild the same source tree during a build or candidate copy; the installation mutex protects activation, not exclusive access to build output.

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe"
```

Restart the complete generation explicitly:

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command restart --json
```

**Exit RabiRoute** sends Host a local-control request fenced by the current `applicationGenerationId`. Host stops that generation and then exits; a stale tray cannot quit a newer application. Ordinary Manager HTTP APIs do not expose application start or shutdown commands.

If Manager or tray exits unexpectedly, Host closes the complete Job and creates a fresh generation with bounded backoff. Repeated failures open the restart circuit and leave evidence instead of causing infinite resurrection. The tray never remains alive and reconnects to an arbitrary port after Manager disappears.

## Running from source

Cross-platform and backend development can still run Manager alone:

```powershell
npm install
npm run build
npm run start:manager
```

This is a development entry, not the packaged Windows lifecycle. Manager prints the operating-system-assigned URL to stdout; source-mode callers use that explicit URL. There is no product-level fixed-port discovery contract.

## Dynamic LAN discovery

Manager publishes the standard DNS-SD service `_rabiroute._tcp.local.` only when the user enables WebGUI LAN access and Manager actually listens on the LAN. The SRV record carries the operating-system-assigned port for the current generation. TXT contains the protocol version, the `/.well-known/rabiroute-manager` path, stable `guid`, `applicationGenerationId`, and `managerInstanceId`; it never publishes the WebGUI credential, Host control token, or private paths.

The Android SDK's parameterless `scanLan()` consumes that service, reads the well-known identity document from the resolved host and port, and returns the complete dynamic Manager URL. Missing protocol data, identity mismatch, resolution failure, and timeout are explicit failures or empty discovery results; there is no fallback scan of `8790..8799`. Discovery locates and fences identity only. Other Manager APIs remain protected by the WebGUI LAN authorization policy.

Manager selects multicast egress separately for every non-loopback IPv4 interface. `/meta.lanDiscovery.interfaces` reports each interface's name, address, publication state and errors; partial success retains other failures. `published` is local transmission evidence, not proof of client receipt. Updated remote connectors treat verified addresses with the same guid/generation/instance as one Manager, while different live generations or instances remain ambiguous. The connector automatically checks discovery, well-known, self and meta; Agents do not manually recheck identity or obtain another grant. Verify discovery on the target network rather than substituting loopback success.

## Build

Build Windows artifacts on a local disk. NAS storage may hold source, but not application execution, intermediate build output, or runtime logs.

The release includes precompiled terminal, computer control and tray components identified by their current Agent script sources. Packaging verifies their presence, assembly format and copied hashes, and fails if any are missing.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-windows-release.ps1 `
  -OutputRoot C:\RabiRouteBuild
```

For a managed Windows environment, use an approved build session to package an already built source tree in a separate output directory.

```powershell
.\scripts\build-windows-release.ps1 -SkipBuild -RespectPowerShellExecutionPolicy -OutputRoot C:\RabiRouteBuild-Managed
```

The resulting `*-managed-setup.exe` inherits the target environment’s effective PowerShell execution policy for installation, recovery, uninstall preflight, uninstallation and the scripts called by those transactions. The standard installer, component selection and integrity checks stay unchanged. For manual recovery, include both `-RespectPowerShellExecutionPolicy` and `-RecoverOnly` with the complete transaction arguments. If policy blocks execution, check the Setup log and transaction journal and use your organization’s approved deployment procedure.

The legacy wearable scheduled task overrides execution policy in its launch command. If managed Setup identifies that task or a pending transaction needs to restore it, Setup stops before switching versions or stopping the Host. It preserves the task and recovery evidence. Resolve the legacy task or complete the original transaction through the approved procedure before retrying managed Setup.

GitHub Actions explicitly sets a local Runner output directory through `RABIROUTE_RELEASE_OUTPUT` and uses it for packaging, workflow artifacts and Release uploads. Dependency installation, the full build, tests and public configuration checks run in separate steps. The Agent runtime is built before tests that require it, and any failed step blocks publication.

The release contains:

- a self-contained, single-file .NET 9 `RabiRouteHost.exe`;
- the `dist/` Manager, RibiWebGUI, and selected plugin packages. The full portable archive includes every plugin.
- a local Node.js runtime and production dependencies;
- the presentation-only PySide6/Qt Desktop under `desktop-runtime/`;
- default configuration and public assets.

`RabiRouteHost.exe` is the only target for Start-menu, desktop, login-startup, and uninstall-stop flows. Before upgrade, the installer stops the active generation through Host control and removes retired parallel lifecycle and startup artifacts. No side path remains able to resurrect the old architecture.

The portable ZIP supports extraction to a new empty folder only; it is not an in-place upgrade medium. A ZIP cannot remove surplus executables, watchers, scheduled tasks, or sign-in entries from an old directory, so an existing installation must be upgraded by Setup's fail-closed stop and migration flow. As a final composition-root gate, Host checks both the active version package root and the state/install root for exact retired Desktop, Tray, and watcher files before creating Manager or the tray. Any match returns `legacy_overlay_blocked`, deletes nothing, and directs the user to a clean folder or Setup. Similarly suffixed backup files do not match, and a clean Setup installation is not blocked.

## Daily Windows releases

Run [`daily-windows-release.ps1`](../scripts/daily-windows-release.ps1) with `-PlanOnly` to check remote main, the target version, and existing releases. A regular run builds and prepares notes from a pinned commit, then verifies Setup, the portable archive, and components against `SHA256SUMS.txt`. It checks the remote again before publishing. An existing draft, a tag conflict, or a change to remote main leaves the existing release and generated artifacts available for review. The script records the outcome in `report.json` in its work directory.

## Logs and acceptance

Host writes:

```text
%LOCALAPPDATA%\RabiRoute\diagnostics\host\host-YYYYMMDD.log
```

Desktop keeps one crash-evidence bundle per launch; Manager, plugins, and Routes keep their own sources of truth. Acceptance must cover at least:

1. repeated launches leave one Host and one Manager/tray generation;
2. occupying a familiar local port does not prevent a new dynamic endpoint;
3. the tray appears only after exact Manager READY validation;
4. terminating Manager or tray ends the old generation and creates exactly one replacement;
5. quit leaves no Host, Manager, tray, or leased plugin process, and nothing resurrects;
6. `--command status --json` matches Manager `/meta` generation, instance, and URL;
7. retired lifecycle entries, fixed-port defaults, and Manager HTTP application-start/stop routes are absent from the production path and package.
8. Manager and its Node.js children execute through `<install-root>/runtime/RabiRoute.Runtime.exe`; an upgrade does not fall back to `versions/<releaseId>/node.exe`.

## Isolated Host acceptance

For development acceptance, prepare a separate distribution under a local temporary directory. Its root contains only the verified `RabiRouteHost.exe`, `current.json` and `versions/`; do not copy `.env`, `data/`, routes, roles or credentials. Create `.rabiroute-acceptance` at the root with the exact content `RabiRoute isolated acceptance fixture v1` and no newline. Set the launcher process `TEMP` and `TMP` to the local parent directory, and launch it with an environment that contains no business credentials.

Start that Host with `--acceptance`; add the same flag to status and generation-fenced quit commands. Acceptance uses a separate singleton and control pipe, a read-only Manager, an independent lock and children that do not inherit the business environment. Route autostart is disabled and no formal elevated task is registered or changed. Normal startup and status behavior remain unchanged. Verify the separate generation, Manager and Tray identities, page resources and normal exit, and independently confirm that the formal Host identity and health remain unchanged. An acceptance directory is not a formal installation; passing acceptance does not mean the release was activated.
