English | [简体中文](home-camera-events.md)

# Camera events and Home Assistant recovery

Status: source implementation and fixture verification. Real UAC, elevated logon-task startup, HAOS recovery and camera-event clips require installed acceptance.

## Startup and privilege

Bootstrap consumes its own `--elevated-task` marker before invoking Host Core. Control commands and other arguments are preserved, and unsupported combinations remain rejected by Core.
A successful status query that reports `stopped` still enters first-start elevation. Only a running or starting Host is reused directly.

The stable Windows `RabiRouteHost.exe` resolves local Host Core through `current.json` and checks the highest-privilege task scoped to this installation and user. A missing task requests UAC once. Approval registers `RabiRoute.Host.Elevated.<installation-and-user-hash>` with a fixed `--elevated-task` Host action, interactive user-logon and on-demand startup. A verified existing task is reused without another UAC prompt. An elevated task-launched Host does not recursively launch itself. Status, self-test and control commands do not request elevation.

Task checks include user SID, installation path, fixed action, highest privilege and interactive logon. Foreign or modified tasks are neither run nor overwritten. Refusal or unavailable task services leaves Host running with limited privileges, reported through `/meta.hostPrivilege`, the HA deployment panel and local `data/runtime/privilege-status.json`. The autostart setting controls the logon trigger without disabling on-demand startup.

Elevation applies to the entire Host: Manager, plugins and children inherit administrator privileges, including existing authenticated Agent operations. Review trusted plugins and remote connections before enabling it. This change does not introduce a second API authorization model.

## Managed HA recovery

`HomeAssistantDeployment` reuses QQ's `NapcatSupervisorService` lifecycle for single activation, isolated failure, cancellation and disposal. Only local deployments with `autoStart=true` are recovered. External services are not taken over, missing system components are not installed automatically, and background recovery never prompts for UAC. Bundled PowerShell runs as the plugin's hidden, cancellable child with inherited Host privileges, not as another resident application or independent HA task. Independent Hyper-V autostart is disabled; Rabi owns startup.

`home-assistant-deployment.json` supports `healthCheckIntervalMs` (default 30000), `recoveryCooldownMs` (default 300000) and `recoveryMaxAttempts` (default 3, range 1–10). Cooldown after a failed recovery starts when that attempt ends. These are infrastructure-health checks, not device/business polling. Positive HTTP readiness resets the consecutive recovery budget. Exhaustion leaves observations active but stops VM mutations. Manual Start resets the budget. Unavailable, recovered and exhausted transitions use existing event delivery and audit ports; an unbound persona is never guessed.

Recovery verifies VM ownership through the installation receipt, VM Notes and disk chain. Automatic Start/Observe only observes an unready running VM and never stops or restarts it. Before starting an Off VM, the original owner compares actual startup memory with host free memory. Insufficiency or a current Start-VM 0x800705AA race waits for the existing cooldown without consuming budget, and startup resumes automatically when resources return. Current adapter ownership, guest Core ports 80/8123 and legacy mapping proof still constrain dynamic loopback connections and credential migration. A running VM or installation receipt is not HTTP readiness.

Core still depends on a working HAOS Supervisor startup chain. Automatic startup preserves running image pulls and updates; the explicit native Recover compatibility entry retains one graceful restart with no forced power-off. Only this child's unique final result classifies a wait; cancellation, nonzero exit or missing/duplicate results cannot do so. The budget is current-runtime memory, not persistent state. SSH is not enabled; Windows PowerShell Direct is not used against Linux HAOS.

Authorization/subscription has a transport deadline. A subscribed event WebSocket sends HA protocol ping every 30 seconds; a missing matching pong causes reconnection. Status exposes last event time, transport error category and delivery state. Failed delivery or missing matching Routes is audited, and failed clip delivery is not mislabeled as failed capture. Agent delivery requires a correctly bound Xiaomi message Route; appending the ledger alone is not delivery success.

Ordinary state events require a state change: attribute updates while an entity remains offline or motion remains active do not repeat the alert. Camera recordings use their separate recording identity, so a new clip is still recognized when the entity state is unchanged.

Event routing defaults to at most 4 concurrent workers and 128 queued entries; clip capture defaults to 2 active captures and 32 queued entries. Exhaustion reports `delivery_queue_full` or `camera_capture_queue_full` rather than claiming delivery or recording success. Event-ledger appends remain independent and failures are audited. Stopping the owner prevents queued work from starting and joins admitted work. A Route startup failure is reported separately from other Routes.

`scripts/Test-XiaomiHomePrerequisites.ps1` reads Xiaomi health and deployment endpoints through the current Manager identity fence by default. Manager verifies its existing protected authorization; the script neither reads nor forwards HA or recording environment tokens. An explicit `-HomeAssistantBaseUrl` receives only a credential-free network check. Authorization is reused only when that origin matches the current owner; otherwise it is reported as not checked. Legacy token environment parameters remain for caller compatibility. `ffmpeg` is required for capture; `ffprobe` provides optional metadata. A healthy connection does not prove real camera events or recordings.

## Cameras and persona storage

The existing Xiaomi Home plugin remains the owner. `cameraEvents.ts` defines the common event, adapter and path contracts; `xiaomiMiotCameraAdapter` is the first adapter. RTSP, ONVIF and other brands are not implemented. Events continue through existing Rabi state, situation, intent, decision and action layers; the camera layer does not decide Agent actions.

`settings.json.agentRoleId` must be explicit. Missing binding disables event transport rather than selecting a private persona. The host injects existing `roleDirForApi`, resolving the persona directory from the Manager configuration repository's `rolesRoot`. Clips use:

```text
<persona-directory>/camera/<cameraId>/<YYYY-MM-DD>/<eventId>.mp4
```

Dates use event-time UTC. Unsafe filename characters use reversible percent encoding. Stable event IDs include adapter, camera, occurrence time and event kind, never rotating signed URLs. Storage rejects missing persona roots, junctions and traversal. Exclusive copying supports cross-volume destinations without overwriting existing files. Artifact deduplication includes both persona and sourceEventId. `camera_clip_ready` records retain original `sourceEventId`, `cameraId` and `artifactId`.

Xiaomi capture requires genuine HA `motion_video_*` attributes and `cameraClipCaptureEnabled=true`. An empty `cameraClipAllowedHosts` list imposes no host restriction. When configured, the list applies to playlists, redirects and segments. Configure it for authorized media sources; signed URLs are not disclosed to Agents.

In a persona's Xiaomi message trigger settings, **Open recordings folder** opens that persona's `camera` directory. The previous `xiaomi-media` directory remains in place and is not migrated or deleted automatically.

### Xiaomi event recordings

Open **Role configuration → Message connectors → Xiaomi Home → Settings**. Adding or enabling Xiaomi Home checks the Home Assistant connection first. If setup is needed, the connection tab opens, an installed service with autostart enabled starts automatically, and the request resumes after verification. Use **Events and recordings** to check cameras and open the latest clip. **Open recording authorization** opens the Xiaomi Miot flow directly, and Rabi checks devices again when you return.

1. On the installed Rabi instance, run `scripts/Test-XiaomiHomePrerequisites.ps1` to verify HA authentication, enabled capture and FFmpeg availability. Check the entities exposed by HA for the intended device. An `event.*` people-motion entity alone can deliver alerts. Capture also needs a recording source.
2. To ingest Xiaomi cloud event recordings, one option is [Xiaomi Miot Auto](https://github.com/al-one/hass-xiaomi-miot/blob/v1.1.6/README.md) on local HA. Verify a pinned version and check that the target root contains Core's `configuration.yaml`. If the official Xiaomi Home integration is present, verify `custom_components/xiaomi_home/manifest.json` under the same root. `homeassistant_config` defaults to `/homeassistant`. Terminal & SSH may provide a `/config` symlink, which `readlink -f /config` can verify. Install `xiaomi_miot` in the verified `custom_components` directory and match the directory permissions of existing components before publishing it. A staging directory created by `mktemp -d` starts with mode `0700`. Run the built-in configuration check, restart Core, and verify that **Add integration** opens the Xiaomi Miot Auto setup flow. Record the file verification, Core restart and integration setup separately. [Home Assistant folder mappings](https://contributors.home-assistant.io/apps/reference/configuration/#folders)
3. The account holder signs in and completes Xiaomi verification on the local HA page. This version persists the account password and session credentials in HA configuration. Select the device region and cloud connection, then filter to the individual device. Keep credentials and signed media URLs inside the integration.
4. Verify that a new recording from the intended entity supplies `motion_video_time` and an event playlist through `motion_video_latest` or Xiaomi's `/common/app/m3u8` `stream_address`. Verify the Rabi source event, `camera_clip_ready`, the artifact's `sourceEventId` and Route delivery. Read the artifact and verify that it decodes. When the official alert and recording come from different entities, keep both original IDs. Linking them requires matching device and event evidence. Preserve ambiguity when events occur close together.

`no_matching_artifact` means the current query found no matching recording record. Check the original event ID for a capture attempt and failure receipt, then check the recording attributes on the source entity. An alert with no capture attempt and missing recording inputs calls for investigation of the source. When an artifact exists but cannot be read, check access, the file and decoding.

## Installed acceptance and legacy cleanup

1. Schedule activation of a successfully built candidate; source editing does not restart the running Host.
2. Personally confirm the first UAC prompt. Test refusal and visible limited-mode behavior separately.
3. Verify task SID, fixed executable, logon trigger, on-demand start and actual process privileges. A second start must not repeat UAC.
4. Verify Core, live IP, forwarding, event subscription and one bounded failure/recovery, including unavailable/exhausted/recovered reporting.
5. Trigger a real camera event and verify its persona event record, matching eventId clip, artifact digest and playback.
6. Only after acceptance, decide whether to disable/remove the legacy `RabiRoute.HomeAssistantOs.Recovery.<hash>` task and its dedicated ProgramData helper. Export task XML and verify Description, user, action and installation ownership first. Never remove VM, VHDX, HA configuration, credentials or recordings. Preserve old files before acceptance, but do not run old and new recovery owners concurrently.

The elevated Host control pipe grants access only to the account SID so its ordinary CLI can query status and use existing authenticated lifecycle commands. It grants no access to Administrators, Everyone, or other accounts.
