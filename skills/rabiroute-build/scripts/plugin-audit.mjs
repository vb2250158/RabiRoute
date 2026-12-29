// Offline comparison and read-only inspection. Never import, select or start a plugin.
import { createHash } from 'node:crypto';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectLocalHtml } from './local-html-assets.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function requireValue(ok, reason) {
  if (!ok) throw new Error(reason);
}
function unique(rows, field) {
  requireValue(Array.isArray(rows), 'Expected a list.');
  const result = new Map();
  for (const row of rows) {
    const key = row?.[field];
    requireValue(typeof key === 'string' && key.trim() && !result.has(key), 'Missing or duplicate ' + field);
    result.set(key, row);
  }
  return result;
}
function sameOwner(expected, observed) {
  for (const field of ['applicationGenerationId', 'managerInstanceId']) {
    requireValue(expected[field] && observed[field] === expected[field], 'Manager identity changed. Discard this sample.');
  }
}
function deviceHash(meta) {
  return typeof meta.rabiGuid === 'string' && meta.rabiGuid.trim() ? sha(meta.rabiGuid.trim()) : null;
}
function installed(data, status) {
  requireValue(digest(data.revision) && status.revision === data.revision, 'Check the plugin revision again.');
  const rows = unique(status.rows, 'id');
  const instances = unique(data.instances, 'instanceId');
  requireValue(instances.size > 0, 'Empty inventory.');
  return [...instances.values()].map(p => {
    const update = rows.get(p.instanceId);
    // The update center omits unreadable manifests and removed instances still retiring.
    // Keep these rows visible without inferring an automatic update policy.
    const omitted = !update && (!p.manifest || p.installed === false);
    requireValue(typeof p.enabled === 'boolean' && (omitted || (typeof update?.pinned === 'boolean'
      && update.enabled === p.enabled && update.pluginId === p.pluginId && (!update.current || update.current === p.version))),
      'Missing or inconsistent update policy.');
    return {
      instanceId: p.instanceId, pluginId: p.pluginId, version: p.version, enabled: p.enabled, pinned: update?.pinned ?? null,
      installed: p.installed !== false, missingCapabilities: Boolean(p.missingCapabilities?.length),
      runningVersion: p.runningVersion ?? null, runningPackageHash: p.runningPackageHash ?? null, status: p.status,
      retiring: Boolean(p.retiringActivations?.length), initializing: p.initialization?.state === 'initializing',
      initializationFailed: p.initialization?.state === 'failed',
      activationId: p.runningActivationId ?? null, hasWeb: Boolean(p.manifest?.entries?.web), web: [],
      permissionsSha256: Array.isArray(p.manifest?.permissions) && p.manifest.permissions.every(key => typeof key === 'string')
        ? sha(JSON.stringify([...new Set(p.manifest.permissions)].sort())) : null
    };
  }).sort((a, b) => a.instanceId.localeCompare(b.instanceId));
}
function modulePath(mod) {
  const parts = mod.entryPath.replace(/^\/+/, '').split('/');
  requireValue(digest(mod.rev) && [mod.id, ...parts].every(v => v && v !== '.' && v !== '..'
    && !/[\\/\0]/.test(v)), 'Invalid Web module path.');
  return '/api/plugins/modules/' + [mod.id, mod.rev, ...parts].map(encodeURIComponent).join('/');
}

export async function captureSnapshot(identity, read, { entries = true } = {}) {
  const meta = await read('/meta');
  sameOwner(identity, meta);
  requireValue(meta.health?.live === true && ['healthy', 'degraded'].includes(meta.health.state), 'Manager not live.');
  const [data, status, catalog] = await Promise.all([
    read('/api/plugins/instances'), read('/api/updates/status'), read('/api/plugins/modules')
  ]);
  sameOwner(identity, data);
  const instances = installed(data, status);
  const byId = unique(instances, 'instanceId');
  const revision = data.revision;
  const modules = [...unique(catalog.modules, 'id').values()];
  // Fetch each shared entry only once. Keep unrelated modules visible after a local read error.
  for (let i = 0; i < modules.length; i += 3) {
    await Promise.all(modules.slice(i, i + 3).map(async mod => {
      const owners = [...unique(mod.instances, 'instanceId').keys()].map(id => byId.get(id));
      if (!owners.length) return;
      requireValue(owners.every(p => p && p.pluginId === mod.pluginId), 'Module has an unknown owner.');
      let entrySha256 = null;
      if (entries) {
        const route = modulePath(mod);
        try {
          const content = await read(route, 'bytes');
          if (content?.byteLength) entrySha256 = sha(content);
        } catch { /* Compare reports this entry as missing. */ }
      }
      for (const owner of owners) owner.web.push({
        id: mod.id, version: mod.version, rev: mod.rev, entrySha256, resourceIssue: Boolean(mod.resourceIssue)
      });
    }));
  }
  const [last, end] = await Promise.all([read('/api/plugins/instances'), read('/meta')]);
  sameOwner(identity, last);
  sameOwner(identity, end);
  requireValue(end.health?.live === true && ['healthy', 'degraded'].includes(end.health.state) &&
    deviceHash(meta) === deviceHash(end) && end.pluginGeneration?.sequence === meta.pluginGeneration?.sequence &&
    JSON.stringify(installed(last, status)) === JSON.stringify(installed(data, status)), 'Activation changed. Discard this sample.');
  return {
    schemaVersion: 1, sampledAt: new Date().toISOString(), applicationGenerationId: identity.applicationGenerationId,
    managerInstanceId: identity.managerInstanceId, deviceSha256: deviceHash(end), revision, hostVersion: end.version, live: true,
    requiredReady: end.health.requiredReady === true, instances
  };
}

function inventory(s) {
  requireValue(s?.schemaVersion === 1 && digest(s.revision) && s.applicationGenerationId && s.managerInstanceId,
    'Use a complete version 1 snapshot.');
  requireValue(s.deviceSha256 == null || digest(s.deviceSha256), 'Invalid device digest.');
  const rows = unique(s.instances, 'instanceId');
  requireValue(rows.size, 'Empty inventory.');
  for (const item of rows.values()) {
    requireValue(item.pluginId && item.version && (item.pinned === null || typeof item.pinned === 'boolean')
      && [item.enabled, item.retiring, item.initializing]
      .every(v => typeof v === 'boolean'), 'Incomplete plugin identity or status.');
    unique(item.web, 'id');
  }
  return rows;
}

function problems(row, add) {
  if (row.pinned === null) add('unknown-policy');
  if (row.installed === false) add('removed-instance');
  if (row.retiring) add('retiring');
  if (row.initializing) add('initializing');
  if (row.initializationFailed) add('initialization-failed');
  if (!row.enabled) {
    if (row.status !== 'disabled' || row.runningVersion || row.runningPackageHash || row.web.length) add('disabled-but-running');
    return;
  }
  if (row.status !== 'active') add('inactive');
  if (row.missingCapabilities) add('missing-capabilities');
  if (row.runningVersion !== row.version) add('version-not-running');
  if (!digest(row.runningPackageHash)) add('no-package-hash');
  if (row.hasWeb && !row.web.length) add('no-web-module');
  for (const mod of row.web) {
    if (mod.resourceIssue) add('web-resource-issue');
    if (mod.rev !== row.runningPackageHash || mod.version !== row.runningVersion) add('stale-web-module');
    if (!digest(mod.entrySha256)) add('unverified-web-entry');
  }
}

// A candidate can look healthy while a pin still chooses a previous package.
// The release profile is an independent version reference, not the target machine's settings.
export function versionPlan(snapshot, profile) {
  const installed = inventory(snapshot);
  const declared = unique(profile.instances, 'id');
  requireValue(profile.schemaVersion === 2 && declared.size, 'Expected a nonempty plugin profile.');
  const byPackage = new Map();
  for (const row of declared.values()) {
    requireValue(typeof row.package === 'string' && typeof row.version === 'string' && row.version, 'Invalid package definition.');
    if (!byPackage.has(row.package)) byPackage.set(row.package, new Set());
    byPackage.get(row.package).add(row.version);
  }
  const changes = [], independent = [], ambiguous = [];
  for (const p of installed.values()) {
    const named = declared.get(p.instanceId);
    const versions = byPackage.get(p.pluginId);
    const row = { instanceId: p.instanceId, version: p.version, enabled: p.enabled, pinned: p.pinned };
    if (named && named.package !== p.pluginId) ambiguous.push(row);
    else if (!versions) independent.push(row);
    else if (!named && versions.size !== 1) ambiguous.push(row);
    else {
      const wanted = named?.version ?? versions.values().next().value;
      if (p.version !== wanted) changes.push({ ...row, wanted });
    }
  }
  const unknownPolicy = [...installed.values()].filter(p => p.pinned === null).map(p => p.instanceId);
  return { total: installed.size, changes, independent, ambiguous, unknownPolicy };
}

export function compareSnapshots(before, target, after, profile, { allowAdd = [], releasePlans } = {}) {
  const plan = releasePlans?.[0] ?? (profile && versionPlan(target, profile));
  const drift = new Set(plan ? [...plan.changes, ...plan.ambiguous].map(row => row.instanceId) : []);
  const [base, want, actual] = [before, target, after].map(inventory);
  const deviceVerified = Boolean(before.deviceSha256 && after.deviceSha256);
  requireValue(!deviceVerified || before.deviceSha256 === after.deviceSha256, 'Before and after must be from the same device.');
  requireValue(Array.isArray(allowAdd) && allowAdd.every(id => typeof id === 'string' && id.trim()), 'Supply an instance ID for each addition.');
  const additions = new Set(allowAdd);
  const ids = new Set([...base.keys(), ...want.keys(), ...actual.keys(), ...additions]);
  const issues = [], permissionChanges = [], permissionsUnknown = [];
  // A healthy candidate and live instance can both resolve the same stale managed package.
  const checks = (releasePlans ?? []).map((report, index) => ({
    prefix: index === 0 ? 'target-' : '',
    different: new Set(report.different.map(p => p.instanceId)), unavailable: new Set(report.unavailable)
  }));
  let verified = 0;
  for (const instanceId of [...ids].sort()) {
    const prev = base.get(instanceId), expected = want.get(instanceId), current = actual.get(instanceId);
    const reasons = new Set();
    if (!prev && !additions.has(instanceId)) reasons.add('unexpected-addition');
    for (const check of checks) {
      if (check.different.has(instanceId)) reasons.add(check.prefix + 'release-hash-mismatch');
      if (check.unavailable.has(instanceId)) reasons.add(check.prefix + 'release-package-unavailable');
    }
    if (drift.has(instanceId)) reasons.add('target-profile-mismatch');
    if (!expected) reasons.add('missing-target');
    if (!current) reasons.add('missing-instance');
    if (expected) problems(expected, reason => reasons.add('target-' + reason));
    if (current) problems(current, reason => reasons.add(reason));
    if (expected && current) {
      for (const field of ['pluginId', 'enabled', 'pinned']) {
        if (current[field] !== expected[field] || (prev && prev[field] !== current[field])) reasons.add(field + '-changed');
      }
      if (!digest(current.permissionsSha256) || !digest(expected.permissionsSha256) || (prev && !digest(prev.permissionsSha256))) permissionsUnknown.push(instanceId);
      if (digest(current.permissionsSha256) && digest(expected.permissionsSha256) && current.permissionsSha256 !== expected.permissionsSha256) reasons.add('permissions-mismatch');
      if (digest(prev?.permissionsSha256) && digest(current.permissionsSha256)
        && prev.permissionsSha256 !== current.permissionsSha256) permissionChanges.push(instanceId);
      if (current.version !== expected.version) reasons.add('version-mismatch');
      if (current.runningPackageHash !== expected.runningPackageHash) reasons.add('package-hash-mismatch');
      const loaded = unique(current.web, 'id');
      if (loaded.size !== expected.web.length ||
          expected.web.some(m => loaded.get(m.id)?.entrySha256 !== m.entrySha256)) reasons.add('web-mismatch');
    }
    for (const code of reasons) issues.push({ instanceId, code });
    if (!reasons.size) verified++;
  }
  const ready = [target, after].every(s => s.live === true && s.requiredReady === true);
  const releaseCoverage = releasePlans ? {
    matching: releasePlans[1].matching,
    htmlIssues: releasePlans.flatMap((report, i) =>
      (report.htmlIssues ?? []).map(issue => ({ ...issue, stage: i === 0 ? 'target' : 'after' }))),
    disabled: releasePlans[1].disabled.map(p => p.instanceId),
    independent: releasePlans[1].independent.map(p => p.instanceId)
  } : null;
  return { ok: ready && !issues.length, ready, deviceVerified, releaseCoverage, total: ids.size, verified, issues, permissionChanges, permissionsUnknown };
}


export function candidateDiscovery(ready, timeoutMs) {
  const options = { timeoutMs };
  if (ready !== undefined) {
    requireValue([ready?.managerBaseUrl, ready?.applicationGenerationId, ready?.managerInstanceId]
      .every(field => typeof field === 'string' && field.trim()),
      'Supply the isolated Manager READY identity.');
    // The owner validates a loopback address against /meta. Never fall back to the installed Host.
    options.explicit = ready.managerBaseUrl;
    options.env = {};
  }
  return options;
}

export function checkIndependentTarget(before, target, after) {
  requireValue([before, after].every(s => s.managerInstanceId !== target.managerInstanceId),
    'Use the accepted isolated Manager snapshot for --target.');
}

const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));

async function inspectPackages(snapshot, profile, root, hashPackage, seen) {
  const plan = versionPlan(snapshot, profile);
  const wanted = new Map(plan.changes.map(row => [row.instanceId, row]));
  const skip = new Set([...plan.ambiguous, ...plan.independent].map(v => v.instanceId));
  const different = [], unavailable = [], disabled = [], htmlIssues = [];
  let matching = 0;
  for (const row of snapshot.instances) {
    if (skip.has(row.instanceId)) continue;
    const change = wanted.get(row.instanceId);
    const parts = [row.pluginId, change?.wanted ?? row.version];
    requireValue(parts.every(v => typeof v === 'string' && /^[a-z0-9][a-z0-9_.+-]*$/i.test(v) && !v.endsWith('.')),
      'Invalid package identity.');
    const folder = path.join(root, ...parts);
    if (!seen.has(folder)) {
      try {
        requireValue(await realpath(folder) === folder, 'Package directory redirected.');
        const file = path.join(folder, 'rabi.plugin.json');
        requireValue(await realpath(file) === file, 'Manifest redirected.');
        const manifest = await json(file);
        requireValue(manifest.id === row.pluginId && manifest.version === parts[1], 'Package identity mismatch.');
        const issues = await inspectLocalHtml(folder);
        if (issues.length) seen.set(folder, { issues });
        else {
          const hash = await hashPackage(folder);
          requireValue(digest(hash), 'Invalid package hash.');
          seen.set(folder, { hash });
        }
      } catch { seen.set(folder, null); }
    }
    const { hash: candidate, issues = [] } = seen.get(folder) ?? {};
    for (const issue of issues) htmlIssues.push({ instanceId: row.instanceId, ...issue });
    if (!candidate) unavailable.push(row.instanceId);
    else if (change) change.candidate = candidate;
    else if (!row.enabled) disabled.push({ instanceId: row.instanceId, candidate });
    else if (row.runningVersion !== row.version || row.runningPackageHash !== candidate)
      different.push({ instanceId: row.instanceId, pinned: row.pinned, candidate, running: row.runningPackageHash });
    else matching++;
  }
  return { ...plan, matching, different, unavailable, disabled, htmlIssues };
}

// Cache only for one invocation against the same immutable release.
export async function planSnapshots(snapshots, profile, directory, hashPackage) {
  requireValue(directory === undefined || (directory && typeof hashPackage === 'function'), 'Missing package directory or compiled hash owner.');
  const root = directory && await realpath(directory);
  const seen = new Map(), reports = [];
  for (const snapshot of snapshots) {
    const plan = root ? await inspectPackages(snapshot, profile, root, hashPackage, seen) : versionPlan(snapshot, profile);
    reports.push({ managerInstanceId: snapshot.managerInstanceId, deviceSha256: snapshot.deviceSha256 ?? null, ...plan });
  }
  return reports;
}

export async function compareReleaseSnapshots(before, target, after, profile, directory, hashPackage, allowAdd) {
  requireValue(profile && directory, 'Supply --profile and --packages together for package verification.');
  const releasePlans = await planSnapshots([target, after], profile, directory, hashPackage);
  return compareSnapshots(before, target, after, profile, { allowAdd, releasePlans });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const capture = command === 'capture', plan = command === 'plan';
  requireValue(capture || plan || command === 'compare',
    'Use capture --out FILE [--ready FILE] [--inventory-only], plan --before FILE [--before FILE ...] --profile FILE [--packages DIR] or compare --before FILE --target FILE --after FILE [--profile FILE [--packages DIR]] [--allow-add ID ...].');
  const string = { type: 'string' };
  const { values } = parseArgs({ args, options: capture
    ? { out: string, ready: string, 'timeout-ms': string, 'inventory-only': { type: 'boolean' } }
    : plan ? { before: { ...string, multiple: true }, profile: string, packages: string }
      : { before: string, target: string, after: string, profile: string, packages: string, 'allow-add': { ...string, multiple: true } } });
  if (!capture) {
    const profile = values.profile ? await json(values.profile) : undefined;
    const packages = values.packages;
    requireValue(packages === undefined || (packages && profile), 'Supply --profile and a package directory when using --packages.');
    const loader = packages && await import(pathToFileURL(path.resolve('dist/plugin-kernel/packageLoader.js')));
    if (plan) {
      requireValue(values.before && profile, 'Supply a snapshot and the release profile.');
      const snapshots = await Promise.all(values.before.map(json));
      const results = await planSnapshots(snapshots, profile, packages, loader?.hashPluginPackage);
      console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
      if (results.some(result => result.htmlIssues?.length)) process.exitCode = 1;
      return;
    }
    const paths = [values.before, values.target, values.after];
    requireValue(paths.every(Boolean) && new Set(paths.map(f => path.resolve(f))).size === 3, 'Supply three separate snapshots.');
    const samples = await Promise.all(paths.map(json));
    checkIndependentTarget(...samples);
    const result = packages
      ? await compareReleaseSnapshots(...samples, profile, packages, loader.hashPluginPackage, values['allow-add'])
      : compareSnapshots(...samples, profile, { allowAdd: values['allow-add'] });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }
  requireValue(values.out, 'Choose a new file outside version control.');
  const { discoverManagerIdentity } = await import(pathToFileURL(path.resolve('scripts/lib/discover-manager-url.mjs')));
  const budget = values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms']);
  requireValue(budget === undefined || (Number.isInteger(budget) && budget > 0 && budget <= 600000), 'Invalid --timeout-ms.');
  const ready = values.ready === undefined ? undefined : await json(values.ready);
  const options = candidateDiscovery(ready, budget);
  const discover = async () => {
    try {
      const owner = await discoverManagerIdentity(options);
      if (ready) sameOwner(ready, owner);
      return owner;
    }
    catch (err) { throw new Error('Manager discovery or READY identity check failed: ' + err.name); }
  };
  const owner = await discover();
  const snapshot = await captureSnapshot(owner, async (route, type) => {
    const response = await fetch(owner.managerBaseUrl + route,
      { redirect: 'error', signal: AbortSignal.timeout(budget ?? 60000) })
      .catch(err => { throw new Error('Manager read failed: ' + route.split('/').slice(0, 4).join('/') + ' ' + err.name); });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('HTTP ' + response.status + ' during read-only audit.');
    }
    if (type === 'bytes') return new Uint8Array(await response.arrayBuffer());
    const body = await response.json();
    return body.data ?? body;
  }, { entries: !values['inventory-only'] });
  sameOwner(owner, await discover());
  await writeFile(values.out, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ instances: snapshot.instances.length, active: snapshot.instances.filter(p => p.status === 'active').length,
    pinned: snapshot.instances.filter(p => p.pinned).length, requiredReady: snapshot.requiredReady }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof SyntaxError ? 'Invalid input JSON.' : error.message);
    process.exitCode = 2;
  });
}
