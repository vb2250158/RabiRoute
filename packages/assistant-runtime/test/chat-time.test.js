import assert from 'node:assert/strict';
import test from 'node:test';
import { qqMessageTime, transcriptTimeline } from '../src/chat-time.js';

test('transcripts show chat time at the start, across midnight, and after a five-minute gap', () => {
  const now = new Date(2026, 11, 12, 12);
  const rows = [
    { text: 'after the pause', time: new Date(2026, 11, 12, 0, 9) },
    { text: 'spoken just before midnight', time: new Date(2026, 11, 11, 23, 59) },
    { text: 'same group', time: new Date(2026, 11, 12, 0, 4) },
    { text: 'spoken just after midnight', time: new Date(2026, 11, 12, 0, 1) },
    { text: 'older date', time: new Date(2025, 10, 7, 18, 30) },
  ];
  const expected = [rows[4], rows[1], rows[3], rows[2], rows[0]];
  const timeline = transcriptTimeline(rows, row => row.time.getTime() / 1000, now);
  assert.deepEqual(timeline.map(row => row.entry), expected);
  assert.deepEqual(timeline.map(row => row.divider?.label), expected.map((row, index) => (
    index === 3 ? undefined : qqMessageTime(row.time.getTime() / 1000, now)
  )));
  assert.match(timeline[0].divider.label, /2025/);
  assert.match(timeline[1].divider.label, /^昨天 /);
  assert.equal(timeline[2].divider.dateTime, rows[3].time.toISOString());
});

test('an undated transcript stays readable without showing an epoch or invalid time', () => {
  const rows = [{ text: 'known', time: 1760000000 }, { text: 'unknown', time: 0 }];
  const timeline = transcriptTimeline(rows, row => row.time);
  assert.equal(timeline[0].entry.text, 'unknown');
  assert.equal(timeline[0].divider, undefined);
  assert.ok(timeline[1].divider);
});
