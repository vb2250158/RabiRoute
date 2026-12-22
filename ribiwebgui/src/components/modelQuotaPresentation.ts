type QuotaWindow = { remainingPercent: number; durationMinutes: number | null; resetsAt: string | null };
export type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };
type QuotaCredit = { remaining: number; resetsAt: string | null; expiresAt?: string; unit?: "cny" | "characters" };
export type QuotaAccount = {
  number: number;
  id?: string;
  username?: string | null;
  buckets: QuotaBucket[];
  credits?: QuotaCredit[];
  unavailable?: boolean;
  stale?: boolean;
  authorizationRequired?: boolean;
};

// Different windows reset independently. A zero in any window is significant,
// and a previous reading must never count towards the live totals.
export function accountStatus(account: QuotaAccount) {
  if (account.authorizationRequired) return "auth";
  if (account.unavailable) return "failed";
  const windows = account.buckets.flatMap(bucket => bucket.windows);
  if (!windows.length && !account.credits?.length) return "unknown";
  if (account.stale) return "stale";
  if (windows.some(window => window.remainingPercent <= 0) ||
      (!windows.length && account.credits?.every(credit => credit.remaining <= 0))) return "empty";
  return "remaining";
}

export type AccountStatus = ReturnType<typeof accountStatus>;

export function groupQuotaAccounts(accounts: readonly QuotaAccount[]) {
  const groups: Record<AccountStatus, QuotaAccount[]> = {
    remaining: [], empty: [], stale: [], auth: [], failed: [], unknown: [],
  };
  for (const account of accounts) groups[accountStatus(account)].push(account);
  return groups;
}
