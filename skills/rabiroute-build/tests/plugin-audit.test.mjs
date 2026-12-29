import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compareSnapshots, compareReleaseSnapshots, captureSnapshot, versionPlan, planSnapshots, candidateDiscovery, checkIndependentTarget } from '../scripts/plugin-audit.mjs'
import { pageIssues } from '../scripts/local-html-assets.mjs'

const identity = { applicationGenerationId: 'gen-live', managerInstanceId: 'mgr-live' }
const revision = 'a'.repeat(64)

const checkPage = (html, ...files) => pageIssues(path.resolve('fixture'), path.join('native', 'page.html'),
  html, new Set(files.map(file => path.normalize(file))))

test('local HTML checks actual script and stylesheet files with a relative base', () => {
  const html = '<base href="../assets/"><SCRIPT defer data-x=">" src="paint%20board.js?cache=1#main"></SCRIPT>' +
    "<link href='theme.css' rel='alternate stylesheet'>"
  assert.deepEqual(checkPage(html), [
    { page: 'native/page.html', reason: 'missing-html-asset', resource: 'assets/paint board.js' },
    { page: 'native/page.html', reason: 'missing-html-asset', resource: 'assets/theme.css' },
  ])
  assert.deepEqual(checkPage(html, 'assets/paint board.js', 'assets/theme.css'), [])
})

test('local HTML checks unquoted and module references without inspecting inline text or contacting other origins', () => {
  const html = '<!-- <script src="comment.js"></script> --><script>let html = "<link rel=stylesheet href=fake.css>"</script>' +
    '<div data-src="ignore.js"></div><link rel=canonical href="index.html">' +
    '<script src="https://example.invalid/remote.js"></script><script src="data:,inline"></script>' +
    '<script type=module src=./start.mjs></script><link rel=modulepreload href="./chunk.mjs">'
  assert.deepEqual(checkPage(html, 'native/chunk.mjs'), [
    { page: 'native/page.html', reason: 'missing-html-asset', resource: 'native/start.mjs' },
  ])
})

test('local HTML reports escapes and malformed paths without copying URLs into results', () => {
  for (const source of ['../../outside.js', '%2e%2e/%2e%2e/private', 'file:///absolute.js', 'bad%2Fpath.js']) {
    const issues = checkPage('<script src="' + source + '?secret=redacted"></script>')
    assert.deepEqual(issues, [{ page: 'native/page.html', reason: 'unsafe-html-reference' }])
  }
})

test('release comparison keeps the page and missing file visible on both snapshots', () => {
  const state = snapshot()
  const issue = { instanceId: 'manager:core', page: 'panel.html', reason: 'missing-html-asset', resource: 'main.js' }
  const plan = { changes: [], ambiguous: [], independent: [], different: [], disabled: [],
    unavailable: [issue.instanceId], htmlIssues: [issue], matching: 0 }
  const result = compareSnapshots(state, state, state, undefined, { releasePlans: [plan, plan] })
  assert.equal(result.ok, false)
  assert.equal(result.verified, 1)
  assert.deepEqual(result.releaseCoverage.htmlIssues, [{ ...issue, stage: 'target' }, { ...issue, stage: 'after' }])
})

function snapshot(version = '0.1.2') {
  const hash = (version === '0.1.2' ? 'b' : 'd').repeat(64)
  const core = {
    instanceId: 'manager:core', pluginId: 'io.rabiroute.manager.core', version,
    enabled: true, pinned: true, status: 'active', retiring: false, initializing: false,
    runningVersion: version, runningPackageHash: hash,
    web: [{ id: 'core-ui', version, rev: hash, entrySha256: 'c'.repeat(64) }],
  }
  const disabled = {
    ...core, instanceId: 'manager:extra', pluginId: 'io.rabiroute.manager.extra',
    version: '0.1.1', enabled: false, pinned: false, status: 'disabled',
    runningVersion: null, runningPackageHash: null, web: [],
  }
  return { schemaVersion: 1, ...identity, revision, live: true, requiredReady: true, instances: [core, disabled] }
}

test('verifies a pinned upgrade and a disabled instance across independent Managers', () => {
  const target = { ...snapshot(), applicationGenerationId: 'gen-test', managerInstanceId: 'mgr-test' }
  const after = snapshot()
  after.instances.reverse()
  const result = compareSnapshots(snapshot('0.1.1'), target, after)
  assert.equal(result.ok, true)
  assert.equal(result.total, 2)
  assert.equal(result.verified, 2)
  assert.deepEqual(result.issues, [])
})

for (const [name, change] of [
  ['different bytes at the same version', core => {
    core.runningPackageHash = 'e'.repeat(64)
    core.web[0].rev = core.runningPackageHash
  }],
  ['pinned version left behind', core => Object.assign(core, snapshot('0.1.1').instances[0])],
  ['retirement in progress', core => { core.retiring = true }],
  ['initialization in progress', core => { core.initializing = true }],
  ['missing web module', core => { core.web = [] }],
  ['changed web entry', core => { core.web[0].entrySha256 = 'f'.repeat(64) }],
]) {
  test('flags ' + name + ' without discarding the other instance', () => {
    const after = snapshot()
    change(after.instances[0])
    const result = compareSnapshots(snapshot('0.1.1'), snapshot(), after)
    assert.equal(result.ok, false)
    assert.equal(result.verified, 1)
    assert.ok(result.issues.some(issue => issue.instanceId === 'manager:core' && issue.code))
  })
}

test('detects activation of a disabled instance', () => {
  const after = snapshot()
  Object.assign(after.instances[1], {
    enabled: true, status: 'active', runningVersion: '0.1.1', runningPackageHash: 'd'.repeat(64),
  })
  const result = compareSnapshots(snapshot(), snapshot(), after)
  assert.equal(result.ok, false)
  assert.ok(result.issues.some(issue => issue.instanceId === 'manager:extra'))
})

test('new components require an exact approved ID even when selected by the candidate and the live host', () => {
  const before = snapshot()
  before.instances.pop()
  const target = snapshot(), after = snapshot()
  const unexpected = compareSnapshots(before, target, after)
  assert.equal(unexpected.ok, false)
  assert.deepEqual(unexpected.issues, [{ instanceId: 'manager:extra', code: 'unexpected-addition' }])
  const allowAdd = ['manager:extra']
  assert.equal(compareSnapshots(before, target, after, undefined, { allowAdd }).ok, true)
  assert.equal(compareSnapshots(before, before, before, undefined, { allowAdd }).ok, false)
  assert.equal(compareSnapshots(before, target, after, undefined, { allowAdd: ['manager:other'] }).ok, false)
  after.instances[1].version = '0.1.4'
  assert.equal(compareSnapshots(before, target, after, undefined, { allowAdd }).ok, false)
})

test('disabled plugins keep their policy and manifest permissions without activation', () => {
  const before = snapshot(), target = snapshot(), after = snapshot()
  before.instances[1].permissionsSha256 = 'e'.repeat(64)
  target.instances[1].permissionsSha256 = after.instances[1].permissionsSha256 = 'd'.repeat(64)
  const good = compareSnapshots(before, target, after)
  assert.equal(good.ok, true)
  assert.deepEqual(good.permissionChanges, ['manager:extra'])
  after.instances[1].permissionsSha256 = before.instances[1].permissionsSha256
  assert.ok(compareSnapshots(before, target, after).issues.some(issue => issue.code === 'permissions-mismatch'))
})

test('counts the union and reports missing and unexpected IDs separately', () => {
  const before = snapshot()
  Object.assign(before.instances[1], { instanceId: 'manager:old', pluginId: 'io.rabiroute.manager.old' })
  const after = snapshot()
  Object.assign(after.instances[1], { instanceId: 'manager:new', pluginId: 'io.rabiroute.manager.new' })
  const result = compareSnapshots(before, snapshot(), after)
  assert.equal(result.ok, false)
  assert.equal(result.total, 4)
  assert.equal(result.verified, 1)
  assert.deepEqual(new Set(result.issues.map(issue => issue.instanceId)),
    new Set(['manager:old', 'manager:extra', 'manager:new']))
})

test('rejects duplicate instance IDs', () => {
  const target = snapshot()
  target.instances.push({ ...target.instances[0] })
  assert.throws(() => compareSnapshots(snapshot(), target, snapshot()))
})

for (const [name, invalidate] of [
  ['a target running the wrong version', target => { target.instances[0].runningVersion = '0.1.1' }],
  ['a target missing a declared web module', target => {
    target.instances[0].hasWeb = true
    target.instances[0].web = []
  }],
]) {
  test('rejects ' + name + ' even if the final snapshot matches it', () => {
    const target = snapshot()
    invalidate(target)
    const result = compareSnapshots(snapshot(), target, structuredClone(target))
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(issue => issue.instanceId === 'manager:core'))
  })
}

test('requires a live and ready target even if the final inventory is healthy', () => {
  for (const field of ['live', 'requiredReady']) {
    const target = { ...snapshot(), [field]: false }
    assert.equal(compareSnapshots(snapshot(), target, snapshot()).ok, false)
  }
})

function mockReader({ nextIdentity = identity, updateRevision = revision } = {}) {
  let metaReads = 0
  const { pinned, instanceId, pluginId, enabled, ...runtime } = snapshot().instances[0]
  return async path => {
    switch (path) {
      case '/meta':
        return {
          ...(metaReads++ === 0 ? identity : nextIdentity),
          health: { live: true, state: 'healthy', requiredReady: true },
          pluginGeneration: { sequence: 2 },
        }
      case '/api/plugins/instances':
        return { ...identity, revision, instances: [
          { ...runtime, instanceId, pluginId, enabled, web: [], config: { token: 'private-config' } },
        ] }
      case '/api/updates/status':
        return { revision: updateRevision, rows: [{ id: instanceId, pluginId, enabled, pinned, path: 'private-path' }] }
      case '/api/plugins/modules':
        return { modules: [] }
      default:
        assert.fail('Unexpected read ' + path)
    }
  }
}

test('captures pinned state and strips private fields', async () => {
  const result = await captureSnapshot(identity, mockReader())
  assert.equal(result.instances.length, 1)
  assert.equal(result.instances[0].instanceId, 'manager:core')
  assert.equal(result.instances[0].pinned, true)
  assert.equal(result.instances[0].runningPackageHash, 'b'.repeat(64))
  assert.doesNotMatch(JSON.stringify(result), /private-config|private-path/)
})

test('rejects a Manager generation change during capture', async () => {
  const nextIdentity = { applicationGenerationId: 'gen-next', managerInstanceId: 'mgr-next' }
  await assert.rejects(captureSnapshot(identity, mockReader({ nextIdentity })))
})

test('checks the device across captures and allows a new Manager on the same machine', async () => {
  async function capture(guid, final = guid) {
    const original = mockReader()
    let first = true
    return captureSnapshot(identity, async path => {
      const data = await original(path)
      if (path === '/meta') {
        data.rabiGuid = first ? guid : final
        first = false
      }
      return data
    })
  }
  const before = await capture('private-device-a'), target = await capture('isolated-device')
  const after = { ...await capture('private-device-a'), managerInstanceId: 'new-manager' }
  assert.ok(!JSON.stringify(before).includes('private-device-a'))
  assert.equal(compareSnapshots(before, target, after).deviceVerified, true)
  assert.throws(() => compareSnapshots(before, target, target), /same device/)
  assert.equal(compareSnapshots({ ...before, deviceSha256: undefined }, target, after).deviceVerified, false)
  await assert.rejects(capture('a', 'b'), /Discard/)
})

test('an omitted update row for a broken disabled manifest does not erase healthy results', async () => {
  const original = mockReader()
  const state = await captureSnapshot(identity, async path => {
    const data = await original(path)
    if (data.instances) data.instances.push(snapshot().instances[1])
    return data
  })
  assert.equal(state.instances[1].pinned, null)
  const result = compareSnapshots(state, state, state)
  assert.equal(result.ok, false)
  assert.equal(result.verified, 1)
  assert.ok(result.issues.some(row => row.instanceId === 'manager:extra' && row.code === 'unknown-policy'))
})

test('capture rejects contradictory update settings in the same revision', async () => {
  const original = mockReader()
  await assert.rejects(captureSnapshot(identity, async path => {
    const data = await original(path)
    if (data.rows) data.rows[0].current = '0.1.1'
    return data
  }), /inconsistent update policy/)
})

for (const [code, fields] of [
  ['initialization-failed', { initialization: { state: 'failed' } }],
  ['missing-capabilities', { missingCapabilities: ['private-name'] }],
  ['removed-instance', { installed: false }],
]) {
  test('reports ' + code + ' despite active status', async () => {
    const original = mockReader()
    const captured = await captureSnapshot(identity, async path => {
      const data = await original(path)
      if (data.instances) Object.assign(data.instances[0], fields)
      return data
    })
    assert.ok(!JSON.stringify(captured).includes('private-name'))
    const result = compareSnapshots(captured, captured, captured)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(issue => issue.code === code))
  })
}

test('rejects inconsistent instance and update revisions', async () => {
  await assert.rejects(captureSnapshot(identity, mockReader({ updateRevision: 'f'.repeat(64) })))
})

test('two matching live snapshots cannot hide a stale pin in the candidate', () => {
  const profile = { schemaVersion: 2, instances: [
    { id: 'manager:core', package: 'io.rabiroute.manager.core', version: '0.1.3' },
  ] }
  const state = snapshot()
  const plan = versionPlan(state, profile)
  assert.equal(plan.total, 2)
  assert.equal(plan.changes[0].wanted, '0.1.3')
  assert.equal(plan.changes[0].pinned, true)
  assert.equal(plan.independent[0].enabled, false)
  const result = compareSnapshots(state, state, state, profile)
  assert.equal(result.ok, false)
  assert.ok(result.issues.some(issue => issue.code === 'target-profile-mismatch'))
})

test('custom instance names match only an unambiguous package version', () => {
  const state = snapshot()
  const entry = { id: 'manager:other-name', package: state.instances[0].pluginId, version: '0.1.7' }
  const profile = { schemaVersion: 2, instances: [entry] }
  assert.equal(versionPlan(state, profile).changes.length, 1)
  profile.instances.push({ ...entry, id: 'manager:second', version: '0.1.4' })
  assert.equal(versionPlan(state, profile).ambiguous.length, 1)
  profile.instances.push({ ...entry, id: 'manager:core', package: 'io.rabiroute.manager.replacement' })
  assert.equal(versionPlan(state, profile).ambiguous.length, 1)
})

test('capture hashes one shared entry for both owners and counts a missing entry as unverified', async () => {
  let reads = 0
  const baselineRead = mockReader()
  const read = async route => {
    if (route.startsWith('/api/plugins/modules/')) {
      reads++
      if (reads > 1) throw new Error('offline')
      return new TextEncoder().encode('entry')
    }
    const data = await baselineRead(route)
    if (data.instances) data.instances.push({ ...data.instances[0], instanceId: 'manager:second' })
    if (data.rows) data.rows.push({ ...data.rows[0], id: 'manager:second' })
    if (data.modules) data.modules.push({
      id: 'core-ui', pluginId: 'io.rabiroute.manager.core', version: '0.1.2',
      rev: 'b'.repeat(64), entryPath: 'web/client.mjs',
      instances: [{ instanceId: 'manager:core' }, { instanceId: 'manager:second' }],
    })
    return data
  }
  const captured = await captureSnapshot(identity, read)
  assert.equal(reads, 1)
  assert.ok(compareSnapshots(captured, captured, captured).ok)
  const broken = await captureSnapshot(identity, read)
  assert.equal(compareSnapshots(captured, captured, broken).verified, 0)
})

test('an HTTP timeout or a module resource issue marks that entry without logging the error body', async () => {
  for (const resourceIssue of [true, false]) {
    const original = mockReader()
    const captured = await captureSnapshot(identity, async path => {
      if (path.startsWith('/api/plugins/modules/')) {
        if (!resourceIssue) throw new DOMException('private-timeout', 'TimeoutError')
        return new TextEncoder().encode('entry')
      }
      const data = await original(path)
      if (data.modules) data.modules.push({
        id: 'core-ui', pluginId: 'io.rabiroute.manager.core', version: '0.1.2',
        rev: 'b'.repeat(64), entryPath: 'web/client.mjs', instances: [{ instanceId: 'manager:core' }],
        resourceIssue: resourceIssue ? 'private-file' : undefined,
      })
      return data
    })
    assert.doesNotMatch(JSON.stringify(captured), /private-/)
    const code = resourceIssue ? 'web-resource-issue' : 'unverified-web-entry'
    assert.ok(compareSnapshots(captured, captured, captured).issues.some(row => row.code === code))
  }
})

test('partial READY data cannot fall through to the installed Host', () => {
  const ready = { ...identity, managerBaseUrl: 'test-manager' }
  assert.deepEqual(candidateDiscovery(ready, 1500), { timeoutMs: 1500, explicit: 'test-manager', env: {} })
  for (const value of [null, {}, identity, { ...ready, applicationGenerationId: '' }])
    assert.throws(() => candidateDiscovery(value))
  assert.deepEqual(candidateDiscovery(undefined, 400), { timeoutMs: 400 })
})

test('a second capture of either live Manager is not independent candidate evidence', () => {
  const before = snapshot(), target = { ...snapshot(), managerInstanceId: 'mgr-test' }
  const after = { ...snapshot(), managerInstanceId: 'mgr-after' }
  assert.doesNotThrow(() => checkIndependentTarget(before, target, after))
  for (const duplicate of [before, after]) assert.throws(() => checkIndependentTarget(before, duplicate, after))
})

async function packageFixture(t, state) {
  const root = await mkdtemp(path.join(tmpdir(), 'plugin-audit-'))
  const profile = { schemaVersion: 2, instances: state.instances.map(row =>
    ({ id: row.instanceId, package: row.pluginId, version: row.version })) }
  const created = []
  t.after(async () => {
    for (const file of created) {
      await unlink(file)
      await rmdir(path.dirname(file))
      await rmdir(path.dirname(path.dirname(file)))
    }
    await rmdir(root)
  })
  for (const row of state.instances.slice(0, 2)) {
    const folder = path.join(root, row.pluginId, row.version)
    await mkdir(folder, { recursive: true })
    const file = path.join(folder, 'rabi.plugin.json')
    await writeFile(file, JSON.stringify({ id: row.pluginId, version: row.version }), { flag: 'wx' })
    created.push(file)
  }
  return { root, profile }
}

test('release hashes detect a stale managed override on both candidate and live host', async t => {
  const state = snapshot(), target = snapshot(), after = snapshot()
  const { root, profile } = await packageFixture(t, state)
  let reads = 0
  const hash = () => { reads++; return 'e'.repeat(64) }
  const wrong = await compareReleaseSnapshots(state, target, after, profile, root, hash)
  assert.equal(reads, 2)
  assert.equal(wrong.ok, false)
  assert.equal(wrong.verified, 1)
  assert.deepEqual(wrong.releaseCoverage.disabled, ['manager:extra'])
  assert.deepEqual(wrong.issues.map(row => row.code), ['target-release-hash-mismatch', 'release-hash-mismatch'])
  const good = await compareReleaseSnapshots(state, target, after, profile, root, () => 'b'.repeat(64))
  assert.equal(good.ok, true)
  assert.equal(good.releaseCoverage.matching, 1)
  const missing = await compareReleaseSnapshots(state, target, after, profile, root,
    () => { throw new Error('unreadable') })
  assert.equal(missing.ok, false)
  assert.equal(missing.verified, 0)
  assert.ok(missing.issues.some(row => row.instanceId === 'manager:extra' && row.code === 'release-package-unavailable'))
  await assert.rejects(compareReleaseSnapshots(state, target, after, undefined, root, hash), /--profile/)
})

test('uses the package owner once per version and identifies same-version overrides, missing and disabled packages', async t => {
  const state = snapshot()
  const p = state.instances[0]
  state.instances.push({ ...p, instanceId: 'manager:other', pinned: false, runningPackageHash: 'e'.repeat(64) })
  const { root, profile } = await packageFixture(t, state)
  let reads = 0
  const hash = () => { reads++; return 'b'.repeat(64) }
  const [plan, other] = await planSnapshots([state, { ...state, managerInstanceId: 'second' }], profile, root, hash)
  assert.equal(other.managerInstanceId, 'second')
  assert.equal(other.matching, plan.matching)
  assert.equal(reads, 2)
  assert.equal(plan.matching, 1)
  assert.deepEqual(plan.different.map(row => row.instanceId), ['manager:other'])
  assert.deepEqual(plan.disabled.map(row => row.instanceId), ['manager:extra'])
  profile.instances[0].version = '0.1.4'
  const [missing] = await planSnapshots([state], profile, root, hash)
  assert.deepEqual(missing.unavailable, ['manager:core'])
  assert.equal(missing.changes[0].wanted, '0.1.4')
  profile.instances[0].version = '../escape'
  await assert.rejects(planSnapshots([state], profile, root, hash), /Invalid package identity/)
})

test('checks permissions as a set and distinguishes an upgrade from an unexpected widening', async () => {
  async function capture(permissions) {
    const original = mockReader()
    return captureSnapshot(identity, async path => {
      const value = await original(path)
      if (value.instances) value.instances[0].manifest = { permissions }
      return value
    })
  }
  const before = await capture(['test.view'])
  const target = await capture(['test.view', 'test.list'])
  const good = await capture(['test.list', 'test.view', 'test.view'])
  assert.ok(!JSON.stringify(good).includes('test.view'))
  const report = compareSnapshots(before, target, good)
  assert.deepEqual(report.permissionChanges, ['manager:core'])
  assert.deepEqual(report.permissionsUnknown, [])
  assert.equal(report.ok, true)
  const wrong = await capture(['test.view', 'test.list', 'test.edit'])
  assert.ok(compareSnapshots(before, target, wrong).issues.some(row => row.code === 'permissions-mismatch'))
  assert.deepEqual(compareSnapshots(before, target, await capture(undefined)).permissionsUnknown, ['manager:core'])
})
