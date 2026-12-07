const minute = 60_000;
const hour = 60 * minute;

const two = (value: number) => String(value).padStart(2, "0");
const localClock = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const localDate = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;

export function fullWorkbenchHistoryTime(createdAt: string) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return `${localDate(date)} ${localClock(date)}:${two(date.getSeconds())}`;
}

export function formatWorkbenchHistoryTime(createdAt: string, now = new Date()) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "未知时间";
  const age = now.getTime() - date.getTime();
  if (age >= 0 && age < 6 * hour) {
    if (age < minute) return "刚刚";
    if (age < hour) return `${Math.floor(age / minute)} 分钟前`;
    return `${Math.floor(age / hour)} 小时前`;
  }
  const day = localDate(date);
  const clock = localClock(date);
  if (day === localDate(now)) return `今天 ${clock}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === localDate(yesterday)) return `昨天 ${clock}`;
  return `${day} ${clock}`;
}
