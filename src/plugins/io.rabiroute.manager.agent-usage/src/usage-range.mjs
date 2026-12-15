export const DAY_MS = 86400000;
export const MAX_USAGE_DAYS = 90;
export const RECENT_USAGE_MS = 3 * DAY_MS;

export function usageRefreshInterval(range, now) {
  return range.end > now - RECENT_USAGE_MS ? 60000 : 6 * 3600000;
}

export function dayStart(value, fmt) {
  const nominal = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 10) !== value) return NaN;
  let low = nominal - 2 * DAY_MS;
  let high = nominal + 2 * DAY_MS;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (dayKey(fmt, middle) < value) low = middle;
    else high = middle;
  }
  return high;
}

export function dayFormatter(timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", calendar: "iso8601", numberingSystem: "latn"
  });
}

export function dayKey(formatter, time) {
  return formatter.format(time);
}

export function parseUsageRange({ from, to, timeZone } = {}) {
  if (![from, to].every(value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))) return null;
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 80) return null;
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (!(days >= 1 && days <= MAX_USAGE_DAYS)) return null;
  try {
    const formatter = dayFormatter(timeZone);
    const start = dayStart(from, formatter);
    const end = dayStart(new Date(Date.parse(to) + DAY_MS).toISOString().slice(0, 10), formatter);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start ||
        new Date(Date.parse(to)).toISOString().slice(0, 10) !== to) return null;
    return { from, to, timeZone: formatter.resolvedOptions().timeZone, start, end };
  } catch {
    return null;
  }
}
