import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { workBuddyHttpServices } from './src/workbuddy-http-services.mjs';
import { createOwnedWorkBuddyAuthorization } from './src/workbuddy-owned-auth.mjs';

test('catalog and quota share renewal when the provider rejects an apparently current login', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rabi-workbuddy-reauth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const account = { id: 'sample', accessToken: 'old', refreshToken: 'synthetic', updatedAt: 1, expiresAt: Date.now() + 600000 };
  let renewals = 0;
  const resolveDesktopAuthorization = createOwnedWorkBuddyAuthorization({
    source: async () => account, snapshotFile: join(dir, 'sample.json'),
    protect: value => value, unprotect: value => value, assertWritable: () => true,
    refresh: async value => {
      renewals++;
      return { ...value, accessToken: 'new', updatedAt: Date.now() };
    },
  });
  const services = workBuddyHttpServices({ resolveDesktopAuthorization, fetcher: async (url, { headers }) => {
    if (headers.authorization !== 'Bearer new') return new Response(null, { status: 401 });
    return Response.json({ code: 0, data: url.endsWith('/config') ? { models: [{ id: 'sample' }] }
      : { Response: { Data: { Accounts: [{ CapacityRemain: 45 }] } } } });
  } });
  const [rows, quota] = await Promise.all([services.list(), services.quota()]);
  assert.equal(renewals, 1);
  assert.equal(services.catalogIssue(), undefined);
  assert.equal(rows.length, 1);
  assert.equal(quota.accounts[0].credits[0].remaining, 45);
  assert.equal((await resolveDesktopAuthorization()).accessToken, 'new');
  assert.equal(await resolveDesktopAuthorization({ ...account, id: 'other' }), undefined);
});

test('do not refresh on forbidden access and expose sign-in failures separately from a missing installation', async () => {
  let requests = 0;
  const services = workBuddyHttpServices({
    resolveDesktopAuthorization: async () => { requests++; return { id: 'sample', accessToken: 'token' }; },
    fetcher: async () => new Response(null, { status: 403 }),
  });
  assert.deepEqual(await services.list(), []);
  assert.equal(requests, 1);
  assert.equal(services.catalogIssue(), 'signin');
  const absent = workBuddyHttpServices({});
  assert.deepEqual(await absent.list(), []);
  assert.equal(absent.catalogIssue(), undefined);
});
