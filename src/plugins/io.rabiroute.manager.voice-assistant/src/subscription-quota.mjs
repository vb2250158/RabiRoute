export async function readSubscriptionQuotas(accounts, readQuota, signal, lifecycleSignal, { snapshots, provider, preview, accountIdentity } = {}) {
  const request = AbortSignal.any([AbortSignal.timeout(12000), signal, lifecycleSignal].filter(Boolean));
  request.throwIfAborted();
  if (snapshots) await snapshots.retain(provider, accounts.map(account => [provider, account.id]));
  const results = await Promise.allSettled(accounts.map(async account => {
    const read = async () => ({ buckets: await readQuota(account, request) });
    return snapshots ? snapshots.resolve([provider, account.id], account.id, read, { preview, signal }) : read();
  }));
  signal?.throwIfAborted();
  lifecycleSignal?.throwIfAborted();
  return { accounts: results.map((result, index) => ({
    ...(result.status === 'fulfilled' ? result.value : { buckets: [], unavailable: true }),
    number: index + 1,
    ...accountIdentity?.(accounts[index]),
  })) };
}

export function quotaResetTime(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
