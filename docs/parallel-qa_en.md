<!-- docs-language-switch -->
<div align="center">
English | <a href="./parallel-qa.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Parallel QA

Build once and exercise devices, skills and persona settings in independent Managers. Each case gets a process, synthetic persona, loopback port, temporary directory, instance lock and fresh browser context. All cases use the same build. No account or remote device is required.

## First run

Run these commands from the repository root.

```sh
npm ci
npx playwright install chromium
npm run build
npm run qa:parallel
```

Reuse an unchanged build by running the last command. To use an existing Chromium executable, set `RABIROUTE_QA_CHROMIUM` to its absolute path in the current shell. Browser tests use temporary profiles.

| Case | Actions | Expected behavior |
| --- | --- | --- |
| `nodes` | Open node management and refresh from the toolbar. Delay the instance response in the browser, return 503, fail the remote host directory separately with 502, then recover | No early success message. A warning appears on failure. A directory failure also warns. Success appears only when both lists recover |
| `skills` | Open the fixture persona’s skills. Simulate success, 503, 403, recovery, 401 and recovery, then click a skill | Temporary failure keeps the list. Permission loss and sign-out clear it with different explanations. Recovery opens the details |
| `draft` | Add two wake words during a slow refresh and a third while the first save is pending. Refresh again | All three words remain. Both simulated saves carry the expected revision and an idempotency key. The Manager’s test configuration and revision stay unchanged |

Each case verifies the actual persona catalog and target API before injecting failures in the browser. Browser fixtures supply a peer directory, sample skills, simulated saves and a local acknowledgement for the test persona selection. Read-only mode prevents business writes. Screenshots show synthetic data and provide no evidence of live account connectivity.

## Read results and rerun

The command prints a fresh evidence directory under `data/acceptance/qa-*` by default. Open `index.html` for screenshots, timings, failure stages and single-case rerun commands by round. `report.json` contains instance identities, module digests and the raw results for automated checks. Failures include the stage, error, rerun command and a `failed.png` screenshot when the page is available. Independent cases continue after a failure. The command waits for shutdown before reporting its final status. Each round’s `readiness` trace measures plugin activation from the start of the API check. During startup, QA polls identity and activation progress. It reads the full instance catalog to verify running versions once all required plugins are active. On timeout the report lists up to eight plugins still pending in the last sample.

```sh
npm run qa:parallel -- --case nodes
npm run qa:parallel -- --case skills
npm run qa:parallel -- --case draft
npm run qa:parallel -- --jobs 3
npm run qa:parallel -- --jobs 1
npm run qa:parallel -- --repeat 3
npm run qa:parallel -- --api-only
npm run qa:parallel -- --full-profile
npm run test:qa
```

- The default runs up to two instances simultaneously. Use `--jobs 3` to start all three cases together. Use `--jobs 1` to run the same cases sequentially on a busy machine. Keep the build, browser, cases and profile identical when comparing timings.
- `--repeat 3` runs three rounds against each scenario’s own Manager. Every round verifies identity and the business API again, opens a fresh browser and stores screenshots under `round-N`. Restart the command after rebuilding.
- `--api-only` checks APIs, identity and lifecycle. Focused cases select enabled plugins from the build. Run `--full-profile` before release to exercise the default desktop plugin set. Allow more time and memory for this check.
- `--output DIR` sets the evidence parent. The report distinguishes control-plane readiness (`readyMs`), target API readiness (`businessMs`) and total time including shutdown (`elapsedMs`). QA compares Manager entry points, the backend module catalog, plugin profile, build evidence and Web revision at the start and end of the run. Changed or missing outputs at the end fail the run and preserve each scenario’s evidence.
- Shutdown targets only the test processes started by this run. Check any retained directory and its process status before cleanup.

To add a case, define the required instances, route and read endpoint in `scripts/lib/qa-manager-scenarios.mjs`. Implement the browser actions and assertions in `scripts/lib/qa-manager-browser.mjs` and extend `scripts/qa-manager.test.mjs`. Keep fixtures separate from the installed Manager and user workspace.

## Limit QA CPU time on Windows

When sharing the machine with other programs, run these commands from the repository root with Python 3. The launcher reuses the build and QA runner above. It requires only the Python standard library and `node.exe` on PATH.

```powershell
python tests/qa-manager-windows.py --jobs 3 --repeat 3
python tests/qa-manager-windows.py --jobs 3 --api-only
python tests/test_qa_manager_windows.py
```

The first two commands run the browser and API checks respectively. The third tests the launcher. Each invocation creates a temporary Windows job object. The launcher and its descendants, including Managers and browsers, share a cap of 25% of total CPU time and run at Above Normal priority. Two concurrent invocations each have their own budget. The installed application and other processes keep their existing settings.

The launcher passes arguments through to `qa-manager.mjs` and returns its exit code. Reports, timeouts and pass criteria stay the same. To rerun a case under the same limit, replace `npm run qa:parallel --` in the report command with `python tests/qa-manager-windows.py`. If Windows prevents job creation, configuration or assignment, the launcher reports the error and stops. You can run `npm run qa:parallel -- --jobs 1` separately in that environment.

## Local Windows candidates

For a local switch that consumes only the verified `distribution` directory, pass `-DistributionOnly` and a fresh empty output directory to `scripts/build-windows-release.ps1`. This preserves manifest, bootstrap and web compatibility checks while skipping the component split, portable archive and installer. Follow the [build guide](../skills/rabiroute-build/SKILL.md) for public release artifacts.
