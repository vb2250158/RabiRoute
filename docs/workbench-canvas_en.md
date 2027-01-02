English | [简体中文](workbench-canvas.md)

# Workbench canvases

## Check the running Workbench version

In the target computer's WebGUI, open **Plugins → Workbench** and check **Running status** and **Running version** under **Plugin information**. Workbench ships with the full app and can be updated separately. The `versions/…/dist/plugins/packages/` directory holds bundled versions, and `data/plugins/packages/` holds separately imported versions. An older bundled copy can remain on disk while an updated plugin runs.

| Feature | First Workbench plugin version | Where to check |
| --- | --- | --- |
| Resource node | 0.2.188 | **Resource** in the canvas context menu |
| Automatic artifact collection for command nodes | 0.2.193 | **Execution settings → Input materials and artifacts** on a command node |
| Per-node search service selection | 0.2.195 | **Search service** on a Web Search node |

Before editing a canvas through the API, check the version and capabilities on the Manager that owns the canvas.

1. Call `manager.plugins.instances.read`. Find `instanceId: "manager:video"` and check `status: "active"` and `runningVersion`. The `version` field is the configured selection.
2. Call `manager.workbench.definition` for available nodes. The top-level `version` identifies the definition format.
3. To choose a search service, call `manager.workbench.search-services` and set `config.searchServiceId` to one of the returned `services[].id` values. Omit the field to use automatic selection.

## Use the canvas

Right-click an empty area to add a Web Search node. Enter a query or link an upstream text node. Use Search service to select an authorized search service or Codex subscription. Automatic prefers a configured search service, then a Codex subscription that supports search. Link the output to a downstream text node to pass along result titles, URLs, and available snippets.

Choose Delete from the context menu or press `Delete` to remove the selected nodes and their connections from the canvas immediately. You can keep editing while the deletion saves in the background. If saving fails, the affected nodes return and Workbench prompts you to try again.

While a node runs, you can add nodes, adjust layouts, and save text. Each run uses the canvas revision it started with. Workbench merges changes to different nodes or fields and keeps the local draft when two edits conflict. Text saved by an editor during a run stays on the canvas, and the generated output remains available in the run record.

Right-click a node to run it. With multiple nodes selected, use the context menu to run, group, copy, clone empty nodes, export parameters or delete the selection. Press `Delete` to remove the selected cards directly. Right-click a group to run it. Independent workflow nodes start together. Each dependent node starts when its own inputs are ready. Sources outside the selection supply existing results. Missing required inputs block the affected branch while independent branches continue.

When you run a node, its panel names any prerequisites currently running. Node submission and execution errors appear at the bottom of the canvas. The water level animates on running cards, then turns green, fills the card, and fades when the node succeeds. The badge on a card names its state: pending, ready, running with elapsed time, waiting for a person, waiting for confirmation, waiting for an Agent, stopping, stopped, succeeded or failed with duration, skipped, blocked by a dependency, or interrupted. A node that reused a verified result shows Reused. Failed, blocked, interrupted and stopped cards show the reason. Running cards show the latest output line. A running node with no new output for 10 minutes (30 minutes for Agent nodes) is marked as suspected stalled on the card and in the toolbar; waiting for a person, confirmation or an Agent, and queueing, are normal. The toolbar shows the latest run's finished count, failures, waits, suspected stalls and elapsed time, and opens the run panel when clicked. Reopening a canvas restores its run state and latest verified artifacts. Each card previews its first artifact. Select the node to see and download the rest.

A node can report real progress by printing one line on stdout or stderr: `RABI-PROGRESS {"current":3,"total":8,"unit":"segments","label":"voice"}`. Workbench reads `current` and the optional `total`, `unit` and `label`, and shows a progress bar with "3/8 segments" at the bottom of the running card. The line is not written to the run log and does not change exit codes or artifact checks. The local workbench voice node reports progress per segment automatically.

Text, image, video and audio nodes can hold existing content or generate a result. Double-click text to edit it directly. Select a node to see its floating composer. Open an attachment tile to preview it or use its corner × to remove it. Opening an attachment with generated upstream text loads the full archived result. On images and videos, Add to workflow saves the current generation settings on the media node. Update workflow settings captures subsequent edits. Execution uses the media job receipt.

The bottom row of each generation panel holds its model, options and paper-plane send button. In the text model menu, pick a provider on the left and a model on the right. Search matches both. When you follow a CLI default, the bottom row and menu show the default model name if the CLI reports it. Workbench saves workflow node models, prompts, and settings automatically, including when you click the canvas to close the panel. Images and videos can be added to the workflow from the same row. To select multiple files, right-click the canvas and choose Upload materials.

Press briefly and release on the same node to open its parameters, centered below the card when space permits. Holding for half a second or dragging a closed card keeps its panel closed. Drag a node by its title or body to move it. Double-click text to edit it, or double-click an empty video card to choose a video file. Double-click an image or audio card to upload or replace its asset.

Open a project from My Projects and choose a canvas. The editor fills the browser viewport. Select Exit Canvas in the upper-left corner to save your edits and return to the project's canvas list.

You can view and edit workflow nodes and canvas parameters while media drafts load. Media cards show their names and positions until their contents are ready to edit. If a media read fails, retry it from the canvas or exit the canvas. Reopening the same saved revision can reuse a media draft already loaded on the page.

Agents can call `manager.workbench.canvases-list` to get each canvas's `editorPath`. Resolve it against the Manager origin used for the query to open that canvas directly. The path has the form `/gui?project=<projectId>&canvas=<canvasId>#/video`.

Hold the middle mouse button anywhere in the canvas editing area and drag to pan.

Workbench upgrades legacy projects on first open, keeps their name and identifier, and places their original cards, layout, and prompts in the first canvas. It retains a recoverable copy of the prior record. Flow node settings appear below the selected card. Drag from a Flow Next port to schedule the next node, or link text cards to pass text into other media cards.

Migration backs up the complete original, fences the legacy file against old writers, then commits the new project. Interrupted commits appear as “恢复迁移” in the project list and resume on the original machine. A changed source or backup digest stops recovery and preserves both records.

```text
projects/<projectId>/
  project.json
  canvases/<canvasId>/
    canvas.json
    materials/
  .canvas-index/
```

Each canvas has its own revision and CAS. Reopening a canvas with a media draft restores its saved viewport first. A save notification does not create a new revision for an unchanged media draft. If a real edit changes the revision during run submission, reload and review the changes. Editing another canvas does not update the project revision. When workflow edits and media drafts contend for a revision, the page reads the latest version and retries safe saves in the background. Competing changes to a media draft stay visible locally with a save status next to the toolbar. A committed canvas stays saved if updating its derived summary or thumbnail fails. A pending marker lets the service read the committed version, and maintainers can rebuild the index.

You and an Agent can edit the same canvas at the same time. Each write through the same Manager sends a save event as soon as the canvas is committed. Other nodes and connections keep updating while you drag a node. Your drag and unfinished input stay local. Independent workflow edits merge. Different changes to the same field show a conflict and keep the local draft. Media drafts follow their existing save rules.

Agents first read the canvas with `manager.workbench.canvas-read`, then call `manager.workbench.canvas-edit` (`PATCH /api/workbench/v2/projects/{projectId}/canvases/{canvasId}`). Send `{ "base": <original read result>, "edited": <edited copy> }` with matching canvas IDs and revisions. Use the saved canvas returned by each command as the base for the next command. On `409`, reread it and resolve the overlapping fields before resubmitting. Existing `PUT` clients can keep saving full records with a revision check.

The canvas list is a responsive grid ordered by recent updates and supports name searches. A tile shows its media cover when available. Other visible tiles load node and connection geometry for the requested revision from the thumbnail endpoint. On first opening an older project, the server builds a local pagination index from its summaries. The shared directory keeps at most 64 recent summary updates for other computers to apply. If the project changes during pagination, the interface retains the current cards and asks the user to reload.

Copying a canvas folder includes its definition and private materials. Copy/register operations allocate new identities and remap internal graph references. Junctions, escaping paths and broken references are rejected. Shared models, external assets, machine bindings and templates remain explicit dependencies. Copies do not inherit running processes or execution claims.

## Planned multi-user collaboration

Browser and Agent edits through the same Manager already share a canvas revision and merge independent changes. Multi-user editing builds on that mechanism.

- One Manager owns commits for a canvas. Use the authenticated session to identify the author, and check read, edit, run and approval permissions per project. Deduplicate writes by mutation ID and a server-verified base revision. Independent changes merge by object and field. Conflicting changes preserve the local draft and identify the affected field.
- Each run pins the accepted graph, parameters and input file versions. Output versions belong to their original attempts. Updating the current output checks the current revision so a late run cannot replace a manual edit. Reads may share resources. Writes to the same file, overlapping paths, repeated executions of a node, and explicit resource keys require coordination. Initially allow overlapping runs only for independent nodes with verifiable access scopes.
- Store the receipt and change record with the committed revision before publishing the canvas ID, revision, change ID and affected objects. Reconnect resumes from the last applied revision using that record. When the retained range has a gap, reload the authoritative snapshot and merge pending local edits. Run state has its own sequence and tracks each attempt. Logs remain paginated per run. Artifact events send identifiers and versions, and clients load file contents separately. Presence and drag previews can be coalesced or dropped.
- Reuse one connection per session and restrict subscriptions by canvas permission. Maintain a rebuildable index for active attempts and current outputs. Serve canvas state from that index and load historical runs, logs, and version bodies on demand. Batch UI changes per frame and render only visible cards.

Initial targets for a fixture with 1,000 nodes, 1,500 edges, 10,000 past runs and eight editors are p95 at or below 250 ms for commit acknowledgement, 500 ms for applying a colleague's change, and 200 ms for a warm activity query. Raising history to 50,000 runs must leave the number of history reads and file hashes per activity query unchanged. Before rollout, exercise conflicts, duplication, event reordering, reconnects and Host retirement. No confirmed edit may disappear, no execution may be duplicated, and writes to a shared artifact must remain exclusive.

## Choose a node

Open **Workbench Settings** on the workbench home page to choose default models for text, Agent, image, video, and audio nodes. For media models, choose a computer, then a service on the left and a model on the right. Search matches service and model names. Your browser stores these choices. Media defaults depend on the model service computer used by the canvas. Each new node inherits the applicable default and can then be configured individually.

When you reopen the workbench, project lists, canvas lists, and model menus show the last results from this browser while refreshing in the background. Model lists are stored per computer and type. The refresh preserves your selected defaults.

| Node | Use it for | Actions and results |
| --- | --- | --- |
| Text | Dialogue, narration, prompts or notes | Double-click to write. To generate, choose a language model, add attachments and enter a prompt. Connect the text to another node. |
| Image | Reference stills and generated images | Upload or choose a model and aspect ratio to generate. Add the current settings to the workflow. |
| Video | Source footage and generated shots | Use a prompt, first and last frames, or reference media. A workflow step can wait for the media job. |
| Audio | Reference sounds and voice-over | Upload a recording or synthesize written lines with a voice model. Preview or download the result. |
| Agent | Hand work to an Agent session or CLI | Enter the task, select its executor and specify input or output files when needed. |
| Resource | Pass existing project files downstream | Enter one project-relative file path per line. Connect the files as materials. |
| Web Search | Gather public web sources | Enter or connect a query and choose a search service. Pass the results to a downstream Text or Agent node. |
| Command | Run a configured workspace tool | Choose the tool and arguments. Inspect its exit state and artifacts. |
| Human check | Pause for review | Set the review instructions. Record who confirmed the result and on what evidence. |
| Sub-canvas | Reuse another workflow in the project | Select a canvas, pass parameters and configure whether to wait for completion. |

[Check the running Workbench version](#check-the-running-workbench-version) on the target Manager before creating or editing a canvas through the API. The `manager.workbench.definition` response provides three configuration examples under `capabilities.agent.executionModes`.

- **Agent session** reuses an existing session's context and tools. Use `config.agentBindingKey` or specify the source and target sessions.
- **Agent CLI** can handle research that needs project files or CLI tools. Set `kind: "agent"` and put the provider and optional model in `config.cli`. Use `manager.workbench.cli-list` to check available providers and models on the execution computer.
- **Direct API model** lets text nodes generate from prompts and materials. Check the model ID with `manager.model-services.api-models.read` and set `config.apiModelId`, `config.textOutput: true` and `config.textPrompt`. Workbench can supply the brief, upstream content and attachments the model supports, and save the resulting text as a declared artifact.

To run a script already bound to the workspace, set `kind: "command"`, select the tool with `config.toolKey` and pass arguments in `config.argv`.

Text nodes can use local Codex CLI, WorkBuddy CLI, or a registered API model. CLI generation uses the prompt, node parameters, linked text, and text or image attachments. The answer becomes the current node’s text. For audio and video, choose an API model that supports that input.

API models with streaming output show text on the card as it arrives. The complete text is saved to the node and made available to connected nodes after generation succeeds.

Connect a material to an Agent or Text node to see the generated file by name in the attachments area. Click it to preview supported formats. Workbench reads linked text artifacts when it runs the node, so the prompt can describe the task directly.

Under **Model services → Services**, find WorkBuddy, Codex or Grok and select **Supports API** to see its models. Select **Supports CLI** on a service to inspect its local CLI models. Rabi can connect to the signed-in WorkBuddy desktop account and import enabled Codex and Grok authorizations from the local DSH subscription plugin. Rabi manages subsequent calls and token refreshes. Select the specific model in the Workbench text node.

WorkBuddy API streams text through `/v2/chat/completions` and sends the default system message `You are a helpful assistant.`. Codex API and Grok API use their respective `/responses` endpoints.

The text node groups models under names such as WorkBuddy API, Codex API, and Grok API. The picker can show the locally saved catalog while a refresh runs. Submitting a node checks the current model and authorization.

Legacy notes open as editable text nodes. Use Agent for rehearsals. Existing asset steps keep their file paths and output contracts. Existing generation steps retain their job records.

## Editing and execution

### Run an audio card as a workflow step

On a canvas with a bound output directory, choose audio generation, a local model and a voice, then add the card to the workflow. Connect one text source or a single upstream TXT/JSON artifact. A file input cannot be mixed with card text. Reference cards stay manual. Workflow audio only loads local models. It does not start playback or switch to a remote computer or cloud fallback. Settings show the bound voice; the speech service applies the role preset during synthesis.

Plain text accepts `<#0.5#>`, `<#1#>` and `<#2#>` pauses. For structured narration use `{"segments":[{"id":"a","text":"…","pauseAfterMs":150}]}` with unique IDs. Only `text` is spoken. The step publishes a mono 48 kHz WAV (`audio`) and a timeline in seconds (`timing`). `speechStart` through `speechEnd` measure the clip, not individual words; `end` includes the following pause. Connect just `timing` to a text step and pass `audio` separately to media commands. Reordering segments or changing pauses within the same output scope can reuse valid clips while rebuilding the timeline.

Use control edges, variables and groups to organize the workflow. When a canvas contains media, the media editor shares its revision and stores its draft as a referenced material.

Drag a card's bottom-right handle to resize its preview, or focus the handle and use the arrow keys. The canvas saves the size and updates its connections and minimap. Click an output icon at the lower right of a card to choose which file to preview and download. Double-click a text, resource, or CLI card to open the content window. Click a filename in the title bar to switch files. The window displays text and images and plays video and audio. CLI cards also have an execution result tab.

Saved text, resource text, and archived CLI text appear in the version history on the right. Selecting a read-only version previews it. If an archived body is missing, text from the original run that matches the version hash is available as a read-only preview. Opening that preview leaves the current text and downstream nodes unchanged. Restoring an editable version updates the downstream nodes that use it directly. Prerequisite conditions and approvals still apply.

Clients can add `preview=1` when reading an individual text version. A response with `version.preview: true` marks the text as preview-only. Existing requests keep their original archive-read contract.

When dragging a connection from an output, drop it anywhere along the target card's left edge. The line snaps to the input port.

Flow Next defines execution order. The condition stays visible on a control connection. Click it or activate it with the keyboard to change it. Material ports connect declared outputs to downstream inputs. A node can accept multiple sources. Select it to see, locate, or remove its sources below the card. Nodes and incoming links reflect the live run state.

Ordinary control edges use success or completed, with AND joins. A mandatory gate failure stops further dispatch. Ordinary failures remain visible in the run result. Ready nodes can run concurrently. Nodes with the same resourceKey execute in sequence. Run requests accept a nonempty nodeIds array to specify the execution scope.

### Generate images from a list

Enable list execution on a generation node and choose upstream output text, an upstream JSON artifact, or a JSON file in a bound directory. Choose a unique key field. Use `${listKey}`, `${listItem}`, and `${listValue}` in prompts and generation parameters for the key, the full JSON item, and the selected field. Concurrency defaults to 1. The stop policy lets submitted jobs settle and leaves undispatched items available for individual retry.

The canvas shows progress, images, and errors per item. A success edge waits for all items by default. Set a prefix count on the edge to release a downstream node once that many items at the start of the list succeed. Commands receive the producer-to-results JSON in the file named by `RABI_WORKBENCH_INSTANCE_INPUTS_FILE`. Agent nodes receive the same results in their brief.

Supply `resumeRunId`, `nodeId`, `instanceKey`, and the current `attemptId` to retry a failed item in its original run through the existing run-create endpoint. Supply the parent run's frozen `revision` and reuse the same `id` for repeated submissions. Retry becomes available after the original run and media jobs settle. Progress retains node counts and adds `totalInstances`, `finishedInstances`, and `instances`.

### Repair a draft after failed validation

Use a command node to validate the draft. Connect the draft to the validator through the forward workflow, then add a failure edge from the validator back to the draft and set the maximum number of rounds. Downstream nodes wait for validation to pass. A repair Agent receives the previous validation error in its brief. A repair command receives it in `RABI_WORKBENCH_REPAIR_ERROR`. The validator can write details to stderr and return a nonzero exit code to record failure.

Run history records each round's state, input evidence, artifacts, and errors. At the round limit, edit the draft and run the validation step on its own. Place image generation after validation. Each repair uses a separate forward path, and ordinary dependencies remain acyclic.

After connecting an upstream file to a command node, name its path parameter under **Input materials**, for example `report`. Put `{input:report}` on its own line in **Command arguments**. The command receives the absolute path of one verified local file as a single argument, preserving spaces in the filename.

Choose a collection mode under **Execution settings → Input materials and artifacts**. **Auto** uses custom artifact checks when specified and collects files automatically otherwise. **Custom only** uses the configured checks. **Automatic and custom** combines both and keeps the custom artifact name when both find the same file. Automatic collection registers files added or modified in a successful run, within the output directory or a specified project subdirectory. Collected files can be linked as downstream inputs.

Through the API, set `config.commandArtifactMode` to `auto`, `manual`, or `combined` for these three modes. Existing nodes that omit this field use Custom only. To collect files from a project subdirectory, set `config.commandArtifactRoot: "project"` and supply the relative subdirectory in `config.commandArtifactDirectory`.

Run this node reuses verified prerequisite results and runs any prerequisites with missing results. When a working text file is overwritten, Workbench can use the archived copy that matches the successful run's receipt. Clearing prerequisite run state from the card's context menu reruns all prerequisites on the next run. When a command node produces archived text, double-click the card body or select View full text to read it. Run logs are available under Execution result in the parameters panel.

If the submission receipt is delayed, Workbench checks the original run ID in the background. Once the receipt arrives, the node shows that run's state and any failure reason. Select Check original request to check immediately.

Submitting an Agent node switches the same panel to its conversation. Bound sessions show real chat history. CLI nodes carry their own conversation into the next turn. Follow-up messages run the same node again. Verified files appear as node outputs.

When you reopen the same Agent session, Workbench shows the chat history cached in this browser and refreshes it in the background. Run events trigger a read for new replies. Workbench clears the cached history if access is revoked and keeps the visible history during temporary failures.

In Task settings, open Inputs and outputs to choose whether to include the final reply. Auto is the default and saves the reply as a Markdown artifact when the turn produced no artifacts. Exclude keeps only the turn's artifacts. Include saves the reply alongside them. The reply remains in the conversation in all three modes.

The Canvas Parameters panel floats in the upper-left corner. Expand it to add, remove, or edit text, number, toggle, date, and date-time parameters. Sub-canvas nodes can override these values. Structured fields such as command arguments still accept `${parameterName}`.

Date selects a calendar day. Date and time also lets you pick hours, minutes and seconds. Edits retain the displayed UTC offset instead of converting to the browser’s time zone. Run parameters only override the current run; clearing a date-time sends an empty string. The API accepts an empty `datetime` or an ISO timestamp with `Z` or an offset, such as `2026-01-02T17:30:15+08:00`. The optional `utcOffset` sets the offset for a blank picker; the fallback is UTC.

In a text node, type `@` in the task prompt to search canvas parameters and attached files. Use the arrow keys to highlight a suggestion, then press Enter or Tab to select it. Selecting a canvas parameter also attaches it. A mention uses the value for the current run or the canvas default when there is no override. Use the **+** button above the prompt to add project files or multiple parameters. Adding parameters there converts matching `${parameterName}` placeholders to `@parameterName`.

Resolved mentions are colored in the prompt, and media mentions show a type icon. Click a mention to see the parameter default, read the text, preview the image, or play the audio or video.

Workbench automatically saves canvas settings, canvas parameters, and node parameters. Click outside the canvas settings dialog to save and close it. When you click Run, it saves the current edits and runs the saved revision. If the JSON is invalid or saving fails, the editor displays the reason and keeps your edits. Exports include the current variables and node positions.

Canvas and run-history pages append to the current list. Logs load 100 entries per request and retain the latest 500 loaded entries in the page. Use the continue-reading control to advance or the restart control to return to the beginning.

Configure trusted machine-local tools and roots in the video component's `workbench-bindings.json`. See the JSON example in the [Chinese guide](workbench-canvas.md). projectsRoot may point to shared storage; without it, the original project root is used. Legacy records stay in their original location until explicit migration. The runtime root must be local. The implicit canvas root resolves to the current canvas folder, allowing references such as `{ "root": "canvas", "path": "materials/brief.txt" }`.

Commands use toolKey, an argv string array, optional timeoutMs and validationOnly. Environment variables are referenced from trusted machine configuration. Processes use the existing ProcessLeaseRegistry with shell disabled and hidden windows. A working directory is not an OS sandbox.

Open **Project resources** in the upper-right corner of the canvas to browse the current project in a single-column tree. Empty folders use an outline icon and accept dropped files. Folders with resources show an expansion arrow. Expand them in place and select several file rows to create one Resource node. You can also add a Resource node from the canvas menu and enter one project-relative file path per line. After a run, each file is available as a separate input for downstream nodes.

**Add attachments** on a Text node opens the same project file tree. Select existing files or use **Upload files**. Drop files onto empty space to upload to the current directory, onto a folder row to upload to that folder, or onto a file row to upload to its containing directory. Uploads from the project root go to `resources/`. Duplicate filenames are saved separately.

Command and CLI nodes run from the current Workbench project folder by default. Set `roots.project` in the workspace binding to override this, or set `cwd` on an individual command tool. An Agent session node also uses the project folder when its **Working directory** field is blank.

An Agent node groups its targets into local CLIs, Agents already connected to this computer, and other computers. The CLI group lists the detected Codex CLI / WorkBuddy CLI with their models; the other two groups come from the connected instance directory, and picking one binds that Agent's exact session (threadId together with instanceBinding) into the node target, so sessions on this computer and on computers reached over RabiLink are both selectable. Open **Agent settings** to detect local installations or open official installation instructions. The text model picker shows the cached local CLI catalog while refreshing in the background. Access denial clears the preview and keeps the saved model ID.

With multi-turn enabled, the CLI receives the node's last 20 complete messages in the next brief. Bound Agent sessions keep the context from the original session. The execution target determines how much input it can process.

After a session target is bound, the node panel shows that session's real conversation and lets you send a message; the message follows the delivery receipt and never fabricates a reply. Listing sessions, reading history and sending all use the original `/api/agent/threads` or instance-level threads entry, and another computer answers through its own Manager.

To use an existing session, configure the exact target (agentAdapter and threadId), source (sourceAgentType and sourceThreadId), and briefRef. The original adapter owns delivery. Formal result JSON contains `status=succeeded` or `status=failed` and a reason. `independentFromNodeId` can require a reviewer task distinct from the author. If the connector confirms that the task has yet to be sent, the run waits for the Agent. After the connection is restored, checking the run can retry that delivery with its original ID and brief. If the outcome is uncertain, checking reads the original receipt.

Generate nodes submit through the original media owner or reference an existing jobId, then await that owner's terminal receipt. Human completion includes the original attemptId, reviewer identity and evidence. All use the same artifact validator.

Drag an output port to another node’s input to connect them; cycles and invalid ports are rejected. Stage layout, basic parameter forms and advanced JSON edit the same graph data.

## Artifacts and recovery

Requirements declare key, root, relative path, type=file, required, minCount and freshness. Only single-level filename wildcards are supported. Every required declaration must pass. Produced artifacts are compared with stable pre-execution hashes; old files, empty directories and missing required results fail. Identical rewrites need attempt-specific write evidence. Validation-only commands bind validated receipts to input hashes.

Runs freeze graphs, variables, resolved templates, bindings and external input hashes. Resume creates a new run and rechecks configuration, inputs and artifact hashes. A changed predecessor invalidates affected descendants. Unless a different range is specified, Resume keeps the original nodes and mandatory checks. For example, a run that stopped at rendering will not proceed to publication on resume. If an original node was deleted, review the selection. The run panel shows successful and reused nodes, the execution scope, and excluded nodes. Filter to issues and locate the affected card on the canvas. Reconcile unresolved work before resuming. Resume uses the current canvas revision and the original run parameters; if parameters were added, removed, or changed type, review the scope and start a new run. To use different parameters, expand New run and check whether it targets the full canvas or a selection. Recorded digest counts do not prove current availability. Expand Published outputs to check which files are available for download. Cancellation waits for confirmed process exit; an unconfirmed stop remains pending after three seconds. Recovery retains resource locks when original execution liveness is unknown.

Use `/api/workbench/v2/projects` for projects and canvases and `/api/workbench/v2/runs` for execution records. Agents discover `manager.workbench.*` operations and use the existing authenticated Manager connection. Legacy `/api/video/v2/...` and `manager.video.workbench.*` calls still use the same canvases and run records. Logs use incremental sequence cursors. An audio declaration with `previewExistingAudio` allows auditioning the file in the bound output directory when an earlier run has no verification record for it.

## Material bundles and edition triggers

Import accepts either a plain workflow definition or a bundle `{source,materials}`. Each material has a canvas-relative path, base64 payload and optional sha256. The owner checks size, digest, duplicate paths and ownership before publishing. Reusing an import ID with different content returns 409.

Nodes retain parameterSchema and parameterValues. Typed ordinary parameters become argv; check overrides require a trusted per-machine parameterDocuments binding to the original configuration. Unbound checks remain read-only. Explicit default flags already present in the source argv are preserved.

Trusted root bindings may expand date variables, while argv and briefs use `{root:name}` references. Agent nodes can select exact frozen target/source bindings with agentBindingKey. contextProjection supplies declared fields from upstream structured input. Accepted Agent requests are observed automatically and resume the graph only after formal completion.

Enter per-run values in the Run dialog and choose Direct run or Independent run. Direct runs execute on the current canvas and queue in submission order when it is busy. You can continue editing and see node status on the canvas. Independent runs use private runtime copies dated in Hong Kong time. They can run in parallel and appear in run history. The project canvas list excludes these copies. Sub-canvas nodes run independently by default.

Agents use the same entry point through `manager.workbench.run-create`. Pass `independent: false` for a direct run or `independent: true` for an independent run. Pass per-run overrides in `variables`. Omitted variables use their canvas defaults.

Schedulers and event callers share `POST /api/workbench/v2/projects/{projectId}/canvases/{canvasId}/trigger`. Send a stable id, a Hong Kong edition date and an optional label. Each template and date creates its own canvas. Retrying the same request returns the original run. Query uncertain results through `GET .../canvases/{canvasId}/triggers/{triggerId}`. The existing automation system owns scheduling.

### Run a canvas and check progress via API

1. Read the saved canvas `revision` with `GET /api/workbench/v2/projects/{projectId}/canvases/{canvasId}`.
2. Send `{"id":"<caller-generated UUID>","revision":12}` to `POST /api/workbench/v2/projects/{projectId}/canvases/{canvasId}/runs`. HTTP `202` returns the run ID as `id`. Pass a nonempty `nodeIds` array to scope the run. Ready nodes with independent dependencies and resources run in parallel. The canvas lock protects each canvas from overlapping runs.
3. Poll `GET /api/workbench/v2/runs/{runId}/progress`. If the start response is lost, check the original UUID before retrying the same request. Automation's `workflowRunId` also works here. MCP and CLI expose `manager.workbench.run-create` and `manager.workbench.run-progress`.

`totalNodes` counts nodes included in this run. `finishedNodes` includes failures and skips. `remainingNodes` includes nodes that are still running or waiting. `nodeStateCounts` counts nodes by their actual state. An omitted state has a count of zero. `updatedAt` is the time the latest state was written.

`runningNodes` lists the nodes running now. `runningGroups` lists groups in the run's canvas snapshot that contain running nodes and includes each group's `runningNodeIds`. `waitingNodes` shows human, approval, and agent waits. Use `terminal` to check whether polling can stop and `state` to distinguish success, failure, and interruptions that need recovery. Read the full record at `GET /api/workbench/v2/runs/{runId}`.

### Published artifacts

Select a node's declared file artifact in the canvas and give it an output key unique to that canvas. To save outputs via API, supply the `outputs` array in the canvas. Each entry has a public `key`, a `nodeId` and `artifactKey` for the file declaration, and an optional `label`. A run uses the saved output settings it started with. When one declaration matches several files, the response lists each file.

Use `GET /api/workbench/v2/runs/{runId}/artifacts` (`manager.workbench.artifacts-list`) to list a run's outputs. Each file includes its name, byte size, SHA-256, status, and available read locations.

- An agent on the execution computer can read the absolute `localPath` when it is returned.
- A remote agent can download from `downloadPath` using the same authenticated Manager connection. The `manager.workbench.artifact-content` operation also takes `runId` and `artifactId`.
- Files can have any extension. Downloads check that the file belongs to the original run and matches its SHA-256. The listing reports whether an output is pending or a file has gone missing or changed.

Use untilSourceNodeId on a trigger, or untilNodeId on run creation, to execute the selected boundary and its complete dependency closure without later production/publication. Template edits leave existing editions unchanged. Production scheduler cutover requires explicit execution ownership handover.

To create a new edition from an exact template revision, pass `expectedSourceRevision` (the source canvas's nonnegative integer `revision`, not the project or edition revision). Workbench checks it under the source canvas lock. A revision mismatch or an existing edition whose provenance cannot be verified returns 409 without starting a new run. After a revision-pinned trigger creates an edition for a template and date, a new trigger ID cannot adopt that copy, even without a revision pin. Use the original trigger ID to retrieve its receipt. This option does not pin independent material files or transfer execution ownership. An accepted trigger returns its original receipt without comparing the current template revision. If the trigger is `prepared`, Workbench completes the receipt only when it can verify the original durable run against the original intent. Otherwise, it preserves the record for the Workbench owner to reconcile. Do not replay automatically or substitute a new trigger ID.

## Acceptance scope

Tests cover independent CAS, interrupted migration, material copies, 5000-summary pagination, graph/parameter rejection, real Node command artifacts, failure propagation, resume, idempotency, cancellation and original Agent receipt queries. Templates, concurrency and the media-owner bridge have matching tests.

The real 15-node collection workflow and three Agents, production, review, publication, cross-machine handover, installed runtime and scheduled entry points require separate acceptance. The legacy news workflow remains authoritative. Import only converts data and reports unresolved contracts. The edition trigger API is implemented; production scheduler cutover still requires acceptance.
