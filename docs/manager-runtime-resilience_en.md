<!-- docs-language-switch -->
<div align="center">
English | <a href="./manager-runtime-resilience.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Manager Runtime Resilience and Incident Evidence

Resilience starts with one owner per fact. RabiRoute Host owns the Windows application; Manager owns business state and plugin generations; the tray renders Manager DTOs; plugin processes must hold Manager-issued leases. Retired parallel guardians and tray self-repair are outside the current architecture.

## Two generation layers

| Layer | Identity | Owner | Failure boundary |
| --- | --- | --- | --- |
| Windows application generation | `applicationGenerationId` | RabiRoute Host | An unexpected Manager or tray exit closes the whole Windows Job before a bounded full-generation rebuild |
| Manager plugin generation | Plugin Kernel generation/revision | Manager | A failed candidate is never committed; a replaced graph drains and disposes in reverse dependency order |

The application generation exists before any plugin generation. A plugin cannot start, stop, or replace Host, and application lifecycle must never appear as an ordinary plugin contribution.

## Startup-ready contract

When a route reader takes longer than the shutdown deadline, the Manager keeps the last available catalog and waits for the original children to close. It confirms their exit before scheduling another read. During the retry delay, an explicit operation takes priority. If it fails, the read stays pending until a complete catalog has been applied. Saves run one at a time, including the time to apply the changes. If applying a successful save fails, the Manager checks the receipt and catalog revision under the original operation ID. It retries an unconfirmed save only on its original storage roots. A change of roots ends that retry and triggers a fresh read of the active catalog. Stopping the Manager cancels the retry.

The package watcher shares 32 slots between directory listings and file metadata reads. It starts the next operation as soon as a slot opens. A timeout does not release a slot while the operating system still has the read in flight. If all slots stall, the scan reports a partial result and keeps the last published versions until it can read the directories again.

Manager lets the operating system allocate its loopback port. After configuration, Routes, and the Profile are activated, Manager becomes ready only when all Profile `readyRequires` capabilities exist. Under Host, Manager writes one structured READY line to its stdout containing at least:

```text
applicationGenerationId
managerInstanceId
pid
baseUrl
readyAt
```

Host validates generation, PID, Manager instance, and loopback URL before starting the tray. A listening port is not readiness, and a responding old endpoint is not the current generation.

Plan-storage recovery is not part of the application READY gate. Manager may publish READY as soon as its endpoint and identity, complete required-plugin set, and handler READY are established; it does not wait for plan recovery on NAS. A terminable one-shot child performs plan-storage recovery in the background. Background recovery status is diagnostic and does not grant or deny plan reads, mutations, feedback, or opening the bound plan Agent. These requests continue through their existing target owners; the target plan Repository still handles its own transaction and directory conflicts. `/health` reports recovery status, and Host and Tray retain the current application generation.

The core request layer exposes `/health` without depending on the diagnostics plugin. It returns the current `applicationGenerationId`, `managerInstanceId`, and `managerBaseUrl` together with three layered judgments: `live` confirms that the event loop responds, `requiredReady` confirms that the Profile `readyRequires` set is still complete, and `businessReady` reports whether plan-storage recovery status and every enabled Route ingress are ready. Host treats identity mismatch, `live != true`, or invalid health metadata as generation failure. Explicit `requiredReady=false` with `healthy` or `degraded` health retains the current generation in a degraded state. Degraded plan-storage recovery status sets `businessReady=false` without revoking application READY or restarting the generation. Optional-plugin, external-Route, and background-work degradation remains observable without causing a pointless whole-generation restart.

`/meta` reuses the same health snapshot and adds plugin-generation, Route, and background-work diagnostics. Same-generation clients verify that identity. Outside Host, source-mode callers use the URL explicitly printed by Manager.

The bundled desktop Profile requires `manager.diagnostics@1` and `manager.agent-communication@1` before READY, so `/meta` identity checks and Agent APIs are available without waiting for optional activation. Custom Profiles must declare the capabilities their clients require.

Standalone source mode uses its fresh `managerInstanceId` as `applicationGenerationId` in `/health` and `/meta`; this provides a non-empty per-process identity without claiming a Host owner or enabling Host controls.

When reading plugin settings, the Manager lists the local directory first to skip absent default files. After reading extra instance definitions, it rechecks the directory if defaults were missing. A visible writer lock, a failed recheck or a UNC path triggers individual reads. The Web entry reuses its open file handle only within the current request.

The plugin list uses the manifest for the requested package and version as soon as the running instance publishes it. The Manager reads missing manifests two at a time, checking access before each read. On cancellation or a change of authority, it stops scheduling reads and waits for both readers to finish. A manifest that becomes available during the request takes precedence over an earlier read error.

JavaScript and CSS responses use disk reads of up to 128 KiB. If data is still queued, the next read uses at most 64 KiB. The Manager checks the file and connection before each 64 KiB frame and verifies the file again after the last frame. A short read continues from the actual offset. An unexpected end of file interrupts the response.

## Recovery

Preparation, activation and each startup effect have separate time limits. The Manager captures the configured limit before yielding to the event loop and starts the timer after the yield. An abort during the wait prevents entry. Once a phase starts, slow work still counts against that limit. A timeout alone cannot confirm that the previous instance has exited. Package loading and staging cleanup have separate deadlines.

When Manager or tray exits unexpectedly, Host does not apply a local resurrection patch. It stops the generation Job, releases all children, and starts a new generation with bounded backoff. Reaching the failure limit opens the circuit and preserves logs until an explicit start or restart.

Plugin reload follows prepare → validate → commit inside Manager:

1. parse schema/profile v2 without running entry top-level code in the package loader;
2. prepare candidates in dependency order and validate permissions, services, and `readyRequires`;
3. route new requests to the committed generation;
4. stop old-generation consumers before providers;
5. abort `lifecycle.signal`, then close effects/disposers and process leases;
6. keep the previous committed generation when a candidate fails, leaving no half-active process.

## Process leases

Every long-lived child created by Manager or a plugin must use the shared Process Lease Registry. A lease records its generation, plugin instance, and purpose; plugins may not create ownerless background processes outside the Registry. Generation disposal, plugin removal, and Manager shutdown reclaim their leases, and repeated release is idempotent.

The Windows Job is the final application-generation boundary. Process leases are the internal Manager ownership boundary. They reinforce but do not replace each other.

## HTTP 502 and connection failures

HTTP 502 means an upstream failed for that request; it does not by itself prove Manager exited. Check, in order:

1. whether Host `--command status --json` still reports a current generation;
2. whether `/health` generation, Manager instance, and URL match and both `live` and `requiredReady` are `true`;
3. whether Host, Manager, and plugin/Route logs record a child exit, reload, or upstream error;
4. whether the caller reused a previous generation's URL;
5. whether connection budgets, concurrent reads, file handles, or the remote Relay were exhausted.

Manager makes local service ready first. Relay, remote pages, and nonessential adapters connect in the background, so remote failure cannot block local READY. Large reads, aggregation, and directory walks stay off the core request path, and timeout/AbortSignal must reach real I/O. Plan-feedback recovery discovers candidates from feedback ledgers first, then resolves only those plans through bounded asynchronous reads inside the Manager read worker; it must not return to a synchronous all-plan walk or serial synchronous `getPlan()` calls.

## Evidence locations

```text
%LOCALAPPDATA%\RabiRoute\diagnostics\host\host-YYYYMMDD.log
%LOCALAPPDATA%\RabiRoute\diagnostics\desktop\YYYY-MM-DD\desktop-*\
data/route/<configName>/logs/
```

Host logs prove generation and child transitions; Desktop bundles prove Qt/Python startup and exit; Route and plugin logs prove business handling. None substitutes for another.

## Verification

```powershell
npm test
npm run build
npm run check:config
powershell -ExecutionPolicy Bypass -File .\scripts\build-windows-host.ps1 -OutputRoot C:\RabiRouteBuild\host
```

Machine acceptance must additionally cover dynamic-port conflicts, repeated launch, separate Manager/tray crashes, explicit restart, user quit, Host termination, isolated-plugin process reclamation, and absence of retired lifecycle owners. Passing tests proves their contracts, not the complete installed lifecycle.
