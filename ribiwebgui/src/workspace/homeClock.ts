const periods = [
  { end: 5, greeting: "夜深了" },
  { end: 11, greeting: "早上好" },
  { end: 14, greeting: "中午好" },
  { end: 18, greeting: "下午好" },
  { end: 24, greeting: "晚上好" }
] as const;

export function homePeriod(now: Date) {
  return periods.find(period => now.getHours() < period.end)!;
}

// Midnight also changes the date and today's session timestamps.
export function nextHomeChange(now: Date) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), homePeriod(now).end);
  return end.getTime() - now.getTime();
}
