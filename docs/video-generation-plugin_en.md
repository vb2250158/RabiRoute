[English](video-generation-plugin_en.md) | [简体中文](video-generation-plugin.md)

# Media Workbench

Video previews loop by default. The loop toggle sits between mute and fullscreen and can be turned off at any time.

Image nodes support Z-Image Turbo text-to-image with PNG output and the official eight-step CFG 1 res_multistep/simple workflow, with AuraFlow shift 3. Images and H3 share the managed ComfyUI process and serial queue. Model management scans or downloads the diffusion model, Qwen 3 4B encoder and AE VAE on demand. A single model root is shared; stop the service before changing it. Image dimensions must be multiples of 32 between 256 and 2048. Generated images can become video references. Image editing, reference-conditioned image generation and batches are not implemented.

Canvas nodes support dragging, left-button marquee selection, middle-button panning, a minimap, duplication and removal. Editors sit below selected nodes. Projects, cards and parameters save automatically on the server and restore by project ID after refresh. Save failures and concurrent conflicts display errors. Jobs and assets are persisted separately; see [media projects and autosave](video-projects_en.md).

Audio cards synthesize through RabiSpeech and display voice, speed, language and style controls according to model capabilities. Fixed voices come from the selected computer's VITS configuration; pause tags insert silence in the browser. Generated audio is saved with the project and can be uploaded as a video reference, subject to reference limits. After switching projects, remaining audio fragments from the old project are not sent to the new project's computer.


Aspect presets include 16:9, 4:3, 1:1, 3:4, 9:16 and 21:9. The 480P and 720P target tiers use the short edge and align both dimensions to multiples of 32. Actual dimensions are displayed, for example 1280×736 for 16:9 at the 720P tier. Combinations above 1032192 total pixels are unavailable; an oversized aspect change preserves the current settings and asks for a lower resolution first. The page currently offers the listed aspect and resolution presets; custom dimensions can be submitted through the protected job API.

`io.rabiroute.manager.video` adds a separate Media Workbench page at `/#/video`, alongside Speech. Manager owns plugin lifecycle, authentication, process leases and events. The plugin owns jobs and results; ComfyUI on the selected computer performs H3 inference. Requests do not enter an Agent and videos are not automatically sent anywhere.

The dark workbench provides text, first/last frame and multimodal reference modes in a centered preview card and compact composer. The left toolbar opens job history on demand; selecting a job closes it. Download and parameter reuse sit below the preview. Image, video and audio references form a horizontal strip with clickable prompt labels; frames can be swapped. The bottom toolbar opens model selection and video parameters. A duration slider spans approximately 0.92–10.83 seconds in 17-frame steps, matching H3's supported frame counts. The job API retains width, height, frame count and seed fields. Filtering history preserves the preview; narrow screens retain the history toggle and a vertical creation area.

Text and first/last frames use MiniMax H3 FL2VA INT8; image, video and audio references use separate Ref2VA INT8 weights. Both models offer standard and fast routes with optional generated audio. See [workflow profiles and validation](video-workflow-profiles_en.md) for candidates, dependencies and compatibility with older API requests. Audio references condition generation; they do not guarantee dubbing, lip sync or direct soundtrack copying. Environment readiness, model availability, inference and visual acceptance remain separate checks.

First and last images may differ from the output dimensions and from each other. The generation workflow uses ComfyUI's `ResizeAndPadImage` to scale each original proportionally and center it with black padding at the selected output size, without cropping or stretching. Original images and drafts remain unchanged. The page displays the actual target size. Each PNG is limited to 9 MB and 1–4096 pixels per axis; extreme aspect ratios that scale an axis below one pixel are rejected explicitly. Missing adaptation nodes produce an update message before queueing a frame job, without blocking text-to-video.

## Use AutoDL cloud workflows

In **Model services → Video generation**, choose **Add service → Add API model**, select AutoDL ComfyUI and a workflow, enter a ComfyUI-group token in the password field, and save. Select one of the 27 video workflows in Media Workbench, or use IndexTTS2 on the Speech page. No local CUDA installation is required and existing local models are unchanged.

Fill in the required fields for the saved workflow. Use reference media URLs that AutoDL can access and that you agree to share with the provider; local paths are not uploaded automatically. Generation may incur charges. If a submission is unconfirmed, check the original task with AutoDL before starting another one. Provider result links expire after 24 hours.

## Choose a model-serving computer

Use **Connectivity Settings → Configuration → Model Services** to offer this computer’s models to authorized devices. Use **Model Scope** on the same page to configure TTS, ASR, and Workbench models individually. New installations enable these settings by default. Availability depends on connectivity and model readiness. Disabling a scope rejects new remote model requests. Submitted Workbench jobs still allow their original results to be retrieved.

When you return to the workbench, the project and canvas lists show the last loaded entries while they refresh in the background. The lists also offer a manual refresh. Service events update canvas run and media job status. Consecutive edits are saved together, and switching canvases saves the latest changes first.

Opening a RabiPC's URL shows that computer's workbench, projects and work history. The model selector changes where the workbench gets its models and compute. Existing direct URL and API access remains available.

Open the model dropdown on an image, video, or audio card. Choose this computer or a connected RabiPC, then choose a model from that machine. The canvas saves the machine chosen through the model dropdown. A canvas with only the legacy Workbench machine setting opens on this computer. Existing jobs remain available in job history. If the chosen machine already has a usable model, you can use it for generation immediately.

The current Manager owns projects, assets, jobs and work history. Previews and downloads always use local resources. Only model discovery, model management, runtime control and inference use the selected computer; asset inspection can also use its decoder. Inference inputs are temporary remote copies. Results are downloaded and checked locally before the workspace job succeeds. Remote execution receipts stay outside that computer's work history and share its GPU queue with local generation.

Both computers must support `computeProtocol: 1`. Temporary inputs and receipts live under `data/video/compute`. Successful work cleans up its inputs and outputs while retaining a minimal idempotency receipt without the prompt; replaying its key never executes again. Uncertain operations retain their copies. Later compute requests remove inputs and outputs of terminal jobs, and unreferenced inputs, older than 24 hours while preserving active inputs. Disconnects, timeouts and failures neither fall back to local inference nor replay work. The local failure record remains; resuming that target requires an explicit start. Reusing the original idempotency key reads the original local job. Switching computers does not migrate or delete saved work.

Audio cards synthesize speech on the chosen computer. Playback, pause insertion, and project storage stay in the current workspace. Use the gear in **Model Services** to choose the installation target, configure the model directory, and start or stop the generation service.

## Request authority and revocation

Authenticated, enabled remote Agents have the same public video API privileges as local callers, including model configuration, installation, assets, projects, runtime controls and jobs. This does not permit arbitrary commands, executables, network model roots or workflows. Local fixed-disk, process lease, read-only, resource ownership and body-size constraints remain enforced. Model-management requests without an Agent principal still require a loopback socket, valid Host, same-origin Origin and no proxy forwarding; a revoked Agent never falls back to local exemptions.

Requests revalidate the original authorization at body reads, serialized queue waits, filesystem operations, process and network dispatch, media response headers and raw-stream creation. Disabling global admission or an Agent, or revoking a node, invalidates the original request even after re-enabling or re-enrollment. Authorization failure returns a sanitized 403 without business data, ETag or idempotency information. For writes, `mutation: "not_started"` means no write was dispatched; `"unknown"` means a dispatched mutation has an unknown result, not that it was rolled back. Once headers are sent, the connection is interrupted instead of attempting a JSON 403.

Startup, stop, cancellation and pre-submission checks remain request-bound. Accepted model downloads, runtime installations and generation jobs are owned by the plugin lifecycle and do not retain initiating request authority. Later revocation does not claim to retract those background jobs; query their actual state after obtaining valid authorization.

## Local installation

Models and inference dependencies are installed separately. Use the gear in **Model Services** to configure the directory and install the runtime. Then return to **Image generation** or **Video generation** in the library and choose **Add model** to download a model. An NVIDIA CUDA GPU is required. The download window lists the available models and their file sizes. Models share files where possible. New downloads verify official SHA-256 hashes and file sizes. Existing files are checked for size and safetensors headers. Failed downloads retain unique temporary files, and retries download the missing models again.

Configure one model root. The catalog maps H3 to `video/minimax-h3` and Z-Image to `image/comfyui` beneath it. Existing TTS/ASR configuration remains untouched. An empty setting retains `components/video/ComfyUI/models`. Old settings without a layout retain flat paths; saving the root in the page explicitly migrates to categorized paths without moving files.

The model initialization button previews the saved root, missing download bytes, additional disk usage and available space before starting downloads. Shared targets count once and existing valid files are skipped. Insufficient space, invalid existing files and a missing runtime produce explicit errors. The budget covers weights only, excluding Python/CUDA dependencies; retained partial files already reduce available space. Directory revision and space are rechecked before starting, and space is checked before each file. Downloads verify size and SHA-256 and never overwrite existing files.

Startup requires the runtime and at least one complete workflow. Missing optional audio or acceleration weights do not block complete silent workflows. Model management lists missing files and affected workflows; startup lists missing files when no workflow is usable. Configuration and installation allow local same-origin pages and authenticated, currently enabled remote Agents; inference must still be stopped. Exiting stops downloads; restarting does not retry them. Fresh-machine CUDA compatibility requires acceptance on the target computer.

Initialization uses the same local-page or authenticated enabled-Agent authorization as model management: `GET /api/video/models/initialization` returns `{revision, modelRoot, files, downloadBytes, additionalBytes, availableBytes, canDownload, errors}`. `POST /api/video/models/initialize` accepts `{expectedRevision}` and returns a background job tracked through `GET /api/video/models` and `video.models` events. A stale revision, insufficient space or invalid existing file returns 409 without starting downloads; concurrent installation requests are rejected. Directory PATCH accepts `layout: "categorized"`; omission preserves the existing layout for old clients. Preview performs no download. The page may close after POST, but the application must stay running.

Manual import is also available. Prepare an H3-capable ComfyUI Git checkout, a local Python environment with CUDA/PyTorch/ComfyUI dependencies, and these models (the legacy silent eight-step FL2VA route; see workflow documentation for standard, audio and Ref2VA dependencies):

- `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors`
- `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
- `vae/minimax_h3_video_vae_fp16.safetensors`
- `loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`

From the video plugin package:

```powershell
.\Install-RabiVideo.ps1 -InstallRoot C:\RabiPC -ComfySourceRoot C:\Sources\ComfyUI -PythonExecutable C:\VideoPython\Scripts\python.exe -ModelSourceRoot D:\VideoModels
```

The installer exports the selected Git HEAD, copies models to local `components/video/ComfyUI/models`, and checks that safetensors files parse. It refuses to overwrite an existing component and retains failed staging for diagnosis. Python belongs to that computer and must be configured again on another computer. A virtual environment is not a portable runtime. Upstream model licenses apply independently of Rabi's MIT license.

Start from the Rabi page. Only the fixed installed ComfyUI component is launched, using an OS-assigned loopback port. API requests cannot supply scripts or arbitrary workflows. Disabling the plugin or exiting Host reclaims its child process. Restart does not resume generation automatically.

## API

To share video models with external LAN or WAN clients, issue keys and find addresses under **Model services → API management**. See [Share model services over HTTP](model-service-api_en.md).

### Multimodal references

Ref2VA installs on demand and shares the text encoder and video VAE. Its additional diffusion and audio VAE weights require about 20.1 GiB. Missing Ref2VA files do not block installed FL2VA models. The additional files are `diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors` and `vae/minimax_h3_audio_vae_fp32.safetensors`.

Install the runtime before uploading raw binary data to `POST /api/video/assets?kind=image` (or `video`, `audio`). Successful decoding returns an asset ID. `GET /api/video/assets/:id` previews it; add `?metadata=1` for type, dimensions and duration.

Reference jobs use `model: "minimax-h3-ref2va"`, `references: ["returned asset ID"]` and optional boolean `generateAudio` / `referenceVideoSound`. First/last frames cannot be mixed into this mode. Limits: nine PNG images (9 MB each, up to 4096×4096), three H.264 MP4 videos (64 MB each, 24 FPS, 2–15 seconds, up to 1920×1080 pixels), and three WAV clips (16 MB each, up to 15 seconds, stereo and 96 kHz). Invalid or oversized media do not receive readable IDs.

Prompts reference `<Picture 1>`, `<Video 1>` and `<Audio 1>`, numbered separately from one. Enabled video soundtracks precede standalone audio. Click a label to insert it; removing assets updates existing labels. Reusing reference jobs restores saved assets; first/last frame jobs require selecting images again. Assets reside in local `data/video/assets`; incomplete files are retained without automatic deletion.

### Common endpoints

Use the current Manager address published by Host READY and verified against `/meta`. Other computers use Rabi's authenticated LAN entry, never a directly exposed ComfyUI port. The generic RabiLink Manager tunnel carries model and compute APIs.

| Request | Result |
| --- | --- |
| `GET /api/video/status` | Service readiness, models, state labels and latest 100 jobs |
| `GET /api/video/models` | Local runtime/model installation state and progress |
| `GET /api/video/models/settings` | Local model directory and revision |
| `PATCH /api/video/models/settings` | `{modelRoot: string or null, expectedRevision: number}` |
| `POST /api/video/models/runtime` | Install optional inference dependencies |
| `POST /api/video/models/:id/download` | Download a catalog model; arbitrary URLs are rejected |
| `POST /api/video/runtime/start` | Start and check nodes and enumerated models |
| `POST /api/video/runtime/stop` | Stop when no jobs remain pending |
| `POST /api/video/jobs` | Create or replay using `Idempotency-Key` |
| `GET /api/video/jobs` | Latest 100 jobs |
| `GET /api/video/jobs/:id` | One job |
| `POST /api/video/jobs/:id/cancel` | Cancel a queued job |
| `GET /api/video/jobs/:id/video` | MP4 with single byte-range support |
| `GET /api/video/jobs/:id/image` | PNG result |
| `GET /api/video/projects` / `POST /api/video/projects` | List / create a project |
| `GET /api/video/projects/:id` / `PUT /api/video/projects/:id` | Read / save with revision |

Status, model management, runtime control, asset uploads and job submission accept the `computeDeviceId` query parameter; an empty value selects this computer. Projects, job reads, cancellation and media URLs always belong to the current Manager. The peer compute protocol exposes `GET /api/video/compute/status`, `POST /api/video/compute/runtime/start|stop`, `GET /api/video/compute/events` (state notifications only), `POST /api/video/compute/assets`, `DELETE /api/video/compute/assets/:id`, `POST /api/video/compute/jobs`, `GET /api/video/compute/jobs/:id`, `GET /api/video/compute/jobs/:id/events` (actual job progress), `GET /api/video/compute/jobs/:id/image|video`, and terminal `DELETE /api/video/compute/jobs/:id`. Submission requires the original idempotency key and catalog-validated generation parameters, never raw workflows. Audio model and synthesis requests accept the same compute target without modifying the global Speech server selection.

```json
{"model":"minimax-h3-fl2va","prompt":"A paper boat floats on a quiet pond, locked camera.","width":512,"height":512,"frames":22,"seed":1}
```

Optional `firstFrame` and `lastFrame` accept raw PNG Base64, at most 9 MB each. Dimensions are multiples of 32, at least 256, with at most 1032192 pixels. Frame counts follow `17k+5`, from 22 to 260, at 24 FPS. A 512×512, 22-frame request is a smoke test only.

The same key and parameters return the original job; changed parameters return 409. Replay the original key after a lost response. At most eight jobs may remain pending. Local inference failure stops the plugin-owned provider. Remote failure blocks that target and interrupts local jobs not yet submitted there; it does not stop another computer's process. No automatic resubmission occurs. A running job cannot be cancelled individually; exiting the workspace Rabi interrupts the local job record; accepted remote inference may continue and needs receipt reconciliation.

Local jobs reside under `data/video/jobs`, inputs/results under `data/video/provider-input` and `data/video/provider-output`, and logs under `logs/video`. History is not automatically deleted, compressed or migrated. APIs do not reveal local file paths. `succeeded` means the MP4 referenced by this H3 receipt exists and has a valid container header; visual quality and motion still require review.

Manager `/api/events` emits `plugin_event` messages named `video.changed` and `video.progress`. Clients reread a snapshot after reconnecting. Generation cards display the current stage, its reported percentage, sampling step count and elapsed time. Stages without counters use an indeterminate bar; no whole-video percentage or remaining-time estimate is invented. Moving to decoding or saving clears the preceding percentage. Queue time starts at submission; execution time starts at `startedAt`.

`video.progress` and job snapshots expose `progressStage`, `progressValue`, `progressMax`, `progressUnit` and `startedAt`; unavailable counters are null. The compatibility field `progress` is the current node's 0–1 fraction, not whole-video completion. Stage labels come from the catalog's `progressStages`; progress comes from ComfyUI executing/progress events rather than log polling.

## Validation

Run from a local source directory:

```powershell
node --test src/plugins/io.rabiroute.manager.video/service.test.mjs
npm run build
npm run check:config
```

Deployment acceptance additionally requires the new installed version, plugin start/stop, actual inference and playback, lease cleanup on Host exit, and authenticated access from the target computer.
