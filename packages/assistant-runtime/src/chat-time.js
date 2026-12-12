const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Calendar dates, rather than elapsed hours, keep yesterday correct across DST. */
export function qqConversationTime(time, now = new Date(), locale = 'zh-CN') {
  if (!time) return '';
  const date = new Date(time * 1000);
  if (sameDay(date, now)) return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day');
  return date.toLocaleDateString(locale, { ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}), month: 'numeric', day: 'numeric' });
}

export function qqTimeBreak(time, previous) {
  const date = new Date(time * 1000);
  if (Number.isNaN(date.getTime())) return false;
  return previous === undefined || !sameDay(date, new Date(previous * 1000)) || time - previous >= 300;
}

export function qqMessageTime(time, now = new Date(), locale = 'zh-CN') {
  const date = new Date(time * 1000);
  const clock = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return sameDay(date, now) ? clock : `${qqConversationTime(time, now, locale)} ${clock}`;
}

/** Entries arrive newest first. Normalize to seconds and display them in chat order. */
export function transcriptTimeline(entries, timeOf, now = new Date(), locale = 'zh-CN') {
  const rows = entries.slice().reverse().map(entry => ({ entry, time: timeOf(entry) }));
  rows.sort((a, b) => (a.time || 0) - (b.time || 0));
  let previous;
  return rows.map(({ entry, time }) => {
    let divider;
    if (time > 0 && Number.isFinite(new Date(time * 1000).getTime())) {
      if (qqTimeBreak(time, previous)) {
        divider = { label: qqMessageTime(time, now, locale), dateTime: new Date(time * 1000).toISOString() };
      }
      previous = time;
    }
    return { entry, divider };
  });
}
