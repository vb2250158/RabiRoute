/** Freeze time at keyword detection. Finalization or network delays must not move the reference window. */
export function wakeContext(ambient, saved, before, limit, firstUtterance) {
  if (!Number.isInteger(limit) || limit <= 0 || limit > 32 || !Number.isSafeInteger(before)) return undefined;
  const rows = [];
  const normalize = text => text.replace(/[\s，。！？,.!?]/gu, '');
  const current = normalize(firstUtterance.trim());
  for (const item of [...ambient, ...saved]) {
    if (!Number.isSafeInteger(item?.capturedAt)) continue;
    const ageMs = before - item.capturedAt;
    if (!Number.isSafeInteger(ageMs) || ageMs < 0 || ageMs > 90_000 || typeof item?.text !== 'string') continue;
    const text = Array.from(item.text.trim()).slice(0, 256).join('');
    // A foreground recognition and the durable background receipt can describe the same utterance.
    const key = normalize(text);
    if (!key || key === current || rows.some(row => row.key === key && Math.abs(row.ageMs - ageMs) < 2500)) continue;
    rows.push({text, ageMs, key});
  }
  return rows.sort((a, b) => b.ageMs - a.ageMs).slice(-limit).map(({text, ageMs}) => ({text, ageMs}));
}
