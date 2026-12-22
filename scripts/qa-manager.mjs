import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeQaReport } from "./lib/qa-manager-report.mjs";
import { startQaManager } from "./lib/qa-manager-instance.mjs";
import { checkScenario, loadDesktop, scenarios, selectProfile, verifyIdentity } from "./lib/qa-manager-scenarios.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const usage = "npm run qa:parallel -- [--jobs 2] [--repeat 3] [--case nodes|skills|draft] [--api-only] [--full-profile] [--output DIR]";

export function parseOptions(argv) {
  const options = { jobs: 2, repeat: 1, cases: [], browser: true, full: false };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    const value = () => {
      if (!argv[++i] || argv[i].startsWith("--")) throw new Error("Missing value for " + name);
      return argv[i];
    };
    switch (name) {
      case "--help": return { help: true };
      case "--api-only": options.browser = false; break;
      case "--full-profile": options.full = true; break;
      case "--output": options.output = path.resolve(value()); break;
      case "--case": {
        const key = value();
        if (!Object.hasOwn(scenarios, key) || options.cases.includes(key)) throw new Error("Unknown or duplicate case " + key);
        options.cases.push(key);
        break;
      }
      case "--repeat":
      case "--jobs": {
        const count = Number(value());
        if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid count for " + name);
        if (name === "--repeat") options.repeat = count;
        else options.jobs = count;
        break;
      }
      default: throw new Error("Unknown argument " + name + "\n" + usage);
    }
  }
  if (!options.cases.length) options.cases = Object.keys(scenarios);
  return options;
}

// Reproduce the load, including case order and the aggregate Windows CPU cap.
// Choose a fresh destination each time and never put private output paths in a command.
export function qaCommand(options, cases = options.cases) {
  const cpu = options.windowsCpuPercent;
  const parts = cpu ? ["python tests/qa-manager-windows.py", "--cpu-percent", cpu] : ["npm run qa:parallel --"];
  if (cases.length > 1) parts.push("--jobs", Math.min(options.jobs, cases.length));
  for (const name of cases) parts.push("--case", name);
  if (options.repeat > 1) parts.push("--repeat", options.repeat);
  if (options.full) parts.push("--full-profile");
  if (options.browser === false) parts.push("--api-only");
  return parts.join(" ");
}

export async function runQueue(cases, jobs, execute, signal, options = {}) {
  let cursor = 0;
  const rows = [];
  const worker = async () => {
    while (cursor < cases.length) {
      const i = cursor++, name = cases[i];
      const start = Date.now();
      const row = { name, passed: false, startedAt: new Date(start).toISOString() };
      rows[i] = row;
      try {
        signal?.throwIfAborted();
        await execute(name, row);
        signal?.throwIfAborted();
        row.passed = true;
      } catch (error) {
        row.error = String(error?.message ?? error).slice(0, 800);
      } finally {
        row.rerun ??= qaCommand(options, [name]);
        row.elapsedMs = Date.now() - start;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, cases.length) }, worker));
  return rows;
}

export async function buildIdentity(repoRoot = root) {
  const sha = createHash("sha256");
  for (const name of ["dist/manager.js", "dist/manager/controlPlaneRoutes.js", "dist/manager/bundledApiValidators.cjs",
    "dist/manager/apiOperationContract.js", "dist/manager/apiSchemaCompiler.js", "dist/manager/agentCallHistory.js",
    "dist/manager/agentCallHistoryQuery.js", "dist/manager/agentCallHistorySearch.js", "dist/manager/agentCallHistoryWriter.js",
    "dist/automatic-code/catalog.json",
    "dist/plugins/profiles/desktop.json", "dist/plugins/build-evidence.json", "dist/web-patches/latest.json"]) {
    sha.update(name).update("\0").update(createHash("sha256").update(await readFile(path.join(repoRoot, name))).digest());
  }
  return sha.digest("hex");
}

export async function buildUnchanged(input, repoRoot = root) {
  try {
    return input === await buildIdentity(repoRoot);
  } catch (error) {
    // Another build can clear dist during QA. Keep the completed scenario evidence.
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

export async function runScenario({ options, desktop, output, signal, start = startQaManager, check = checkScenario, verify = verifyIdentity }, name, row) {
  row.rerun = qaCommand(options, [name]);
  const scenario = scenarios[name];
  const profile = options.full ? undefined : selectProfile(desktop, scenario.instances);
  const roleId = "Qa" + name + randomUUID().slice(0, 8);
  const artifacts = path.join(output, name);
  await mkdir(artifacts);
  const parent = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(parent, "rabiroute-qa-" + name + "-"));
  const begin = performance.now();
  const repeat = options.repeat ?? 1;
  if (repeat > 1) row.rounds = [];
  let timeout;
  let manager, unconfirmed = false;
  try {
    row.stage = "start";
    manager = await start({ repoRoot: root, directory, profile, roleId, signal, startupTimeoutMs: 120_000 });
    row.pid = manager.pid;
    row.port = Number(new URL(manager.baseUrl).port);
    row.identity = manager.identity;
    row.readyMs = Math.round(performance.now() - begin);
    for (let round = 1; round <= repeat; round++) {
      signal.throwIfAborted();
      timeout = AbortSignal.timeout(options.full ? 600_000 : 180_000);
      const scope = AbortSignal.any([signal, timeout]);
      const started = performance.now();
      const detail = repeat === 1 ? row : { round, directory: "round-" + round };
      if (repeat > 1) row.rounds.push(detail);
      row.stage = "business";
      detail.readiness = [];
      detail.checks = await check(manager, roleId, scenario, profile ?? desktop, scope, detail.readiness);
      if (round === 1) row.businessMs = Math.round(performance.now() - begin);
      if (options.browser) {
        row.stage = "browser";
        const dir = repeat === 1 ? artifacts : path.join(artifacts, detail.directory);
        if (repeat > 1) await mkdir(dir);
        const { exercisePage } = await import("./lib/qa-manager-browser.mjs");
        detail.browser = await exercisePage({ manager, roleId, scenario, artifacts: dir, signal: scope });
      }
      row.stage = "identity";
      await verify(manager, scope);
      if (repeat > 1) detail.elapsedMs = Math.round(performance.now() - started);
    }
    row.stage = "shutdown";
  } catch (error) {
    unconfirmed = error?.code === "QA_EXIT_UNCONFIRMED";
    if (unconfirmed) row.retained = directory;
    row.cause = String(error?.message ?? error).slice(0, 800);
    if (timeout?.aborted) throw new Error("QA deadline exceeded during " + row.stage);
    throw error;
  } finally {
    // The launcher awaits startup cleanup. Never delete a root still in use by an unconfirmed child.
    try {
      if (manager) row.exit = await manager.stop();
    } catch (error) {
      row.retained = directory;
      throw error;
    }
    if (!unconfirmed) {
      if (path.dirname(directory) !== parent || await realpath(directory) !== directory) throw new Error("QA directory changed");
      await rm(directory, { recursive: true, maxRetries: 3 });
    }
  }
  row.stage = "done";
}

export async function main(argv) {
  const options = parseOptions(argv);
  if (options.help) { console.log(usage); return; }
  const cpu = process.env.RABIROUTE_QA_WINDOWS_CPU_PERCENT;
  if (process.platform === "win32" && /^(?:[1-9][0-9]?|100)$/.test(cpu ?? "")) options.windowsCpuPercent = Number(cpu);
  const started = Date.now();
  const input = await buildIdentity();
  const desktop = await loadDesktop(root);
  const parent = options.output ?? path.join(root, "data", "acceptance");
  await mkdir(parent, { recursive: true });
  const output = await mkdtemp(path.join(parent, "qa-" + started + "-"));
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("QA interrupted"));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  console.log("QA evidence " + output);
  try {
    const signal = controller.signal;
    const rows = await runQueue(options.cases, options.jobs,
      (name, row) => runScenario({ options, desktop, output, signal }, name, row), signal, options);
    const unchanged = await buildUnchanged(input);
    const identities = rows.map(row => row.identity?.managerInstanceId);
    const distinct = identities.every(Boolean) && new Set(identities).size === rows.length;
    const passed = unchanged && distinct && !signal.aborted && rows.every(row => row.passed);
    const report = { schemaVersion: 1, rerun: qaCommand(options), windowsCpuPercent: options.windowsCpuPercent,
      input, unchanged, distinct, passed, jobs: Math.min(rows.length, options.jobs),
      profile: options.full ? "desktop" : "focused", browser: options.browser, repeat: options.repeat, elapsedMs: Date.now() - started, rows };
    await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    await writeQaReport(output, report);
    console.log("QA report " + path.join(output, "index.html"));
    for (const row of rows) console.log(row.name, row.passed ? "PASS" : "FAIL", row.stage, row.elapsedMs + "ms", [...new Set([row.cause, row.error].filter(Boolean))].join(" / "));
    if (!passed) process.exitCode = 1;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
