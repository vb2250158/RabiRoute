English | [简体中文](README.md)

# Workbench plugin

Provides independent canvas folders, graph execution, media editing, H3 generation and durable runs. The page is enabled by default; users start the GPU service explicitly. `host.manager.video@2` reuses process leases, original Agent delivery and the contract factory. `host.manager.operations@1` registers authenticated Manager APIs; events and the original conditional body reader still come from `host.manager.http@1`.

Media and new `/api/video/v2/*` Workbench endpoints share operation definitions and active discovery, including PNG/MP4/WAV, Range, SSE, independent canvas CAS and run receipts. The current plugin module creates and injects its native owner without wrapping the retired HTTP dispatcher. See the [media API contract](../../../../docs/video-api-contract_en.md) and [Workbench guide](../../../../docs/workbench-canvas_en.md) for directory layout, bindings, graph contracts and acceptance scope.

Agent nodes pick their target from three groups: local CLIs, Agents already connected to this computer, and other computers. Opening a canvas with Agent nodes starts loading these options. Select an option as soon as it appears, or retry a failed read from the picker. CLIs use the detected Codex CLI / WorkBuddy CLI and their models; the other two groups bind the exact session on a connected instance, and the node panel shows that session's real conversation with a composer. The node's multi-turn option feeds a CLI's own earlier turns back into the next brief; session targets keep their context in the original session instead.

Open **Model services → Services** and choose **Supports CLI** on a service to see its local CLI and models. Manager checks installed CLIs in the background at startup and saves the results locally. Workbench Agent nodes use the same list. The page shows cached results when reopened in the same browser session, and Manager can reuse its disk cache after a restart. Manager rechecks when it receives a file change notification for a known CLI path and notifies open Model Services pages. Once the cache is five minutes old, the next read checks for missed changes. Use the refresh button at the top right to run a fresh check.

Workbench reads run history in batches at startup. Runs awaiting a human decision or execution confirmation retain their state. Opening Workbench in read-only mode or cancelling startup leaves existing runs under their original owner. If you cancel while a media job is being submitted, closing Workbench also waits for the same cancellation response. You can retry after the response if the job is still running.

When Workbench updates, it cancels any pending check for the default Codex model. If the probe stops responding, Workbench closes the reader and waits for the probe to exit before the new version takes over.

On Windows, RabiRoute looks for existing local authorization that matches the current WorkBuddy desktop login and queries the account catalog through WorkBuddy's bundled CLI. When WorkBuddy is marked CLI startup list, the page shows the options reported at CLI startup.

The Host provides `requestAccess(request)`; the plugin revalidates after asynchronous waits and before filesystem/process/network/stream dispatch. Accepted background tasks belong to the plugin lifecycle and do not retain initiating request authority. Revocation returns a sanitized 403; mutation outcomes distinguish `not_started` from `unknown` without claiming rollback.

AutoDL.Art workflows run without starting the local GPU. Use a token from the AutoDL ComfyUI group; never include it in a prompt or chat. Each workflow in the [official catalog](https://autodl.art/large-model/comfyui) defines its own duration, resolution and reference media requirements. Before using first/last frames or motion retargeting, make sure you may send the source media to the cloud service. Submission may incur charges. If no task ID arrives, check AutoDL before submitting again. Provider result links expire after 24 hours.

See [Video generation plugin](../../../../docs/video-generation-plugin_en.md) for installation, APIs, data locations and acceptance boundaries. Models and private runtime data are not included in this package.

Damaged job and project files are isolated and retained unchanged. Status and project lists expose affected IDs, scopes and reasons in `recordIssues`; healthy records remain available. Identifiable damaged job keys remain reserved, and duplicate identities never execute automatically. If an original record cannot establish its idempotency key, only unmatched submissions in that job domain (local or compute) return 409. Existing valid receipts, the other domain, model management and projects remain usable. Restore the original file and reload the plugin to recheck it; do not resend under a different ID.
