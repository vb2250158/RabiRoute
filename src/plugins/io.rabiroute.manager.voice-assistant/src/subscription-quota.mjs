export async function readSubscriptionQuotas(accounts, readQuota, signal, lifecycleSignal) {
  const request = AbortSignal.any([AbortSignal.timeout(12000), signal, lifecycleSignal].filter(Boolean));
  request.throwIfAborted();
  const results = await Promise.allSettled(accounts.map(async account => readQuota(account, request)));
  signal?.throwIfAborted();
  lifecycleSignal?.throwIfAborted();
  return { accounts: results.map((result, index) => result.status === 'fulfilled'
    ? { number: index + 1, buckets: result.value }
    : { number: index + 1, buckets: [], unavailable: true }) };
}

export function quotaResetTime(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
