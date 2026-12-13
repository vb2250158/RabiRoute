export function qqConversationTime(time: number, now?: Date, locale?: string): string;
export function qqTimeBreak(time: number, previous?: number): boolean;
export function qqMessageTime(time: number, now?: Date, locale?: string): string;
export function transcriptTimeline<T>(entries: readonly T[], timeOf: (entry: T) => number, now?: Date, locale?: string): {
  entry: T;
  divider?: { label: string; dateTime: string };
}[];
