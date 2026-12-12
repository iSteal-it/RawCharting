import type { JournalEntry } from './api';

export const holdBands = ['Under 5m', '5–<15m', '15–<60m', '1–<4h', '4–<24h', '1 day+', 'Unspecified'];

export function holdBand(ms: number | null): string {
  if (ms === null) return '';
  const minutes = ms / 60000;
  const index = [5, 15, 60, 240, 1440].findIndex(limit => minutes < limit);
  return holdBands[index < 0 ? 5 : index];
}

// Work only with closed trades in the current report. Never use a result
// that wasn't known when the next trade opened.
export function dailyBehavior(closed: JournalEntry[], dayKey: (time: number) => string) {
  const result = new Map<JournalEntry, { sequence: string; previous: string }>();
  const opens = closed.filter(e => (e.open_time ?? 0) > 0)
    .sort((a, b) => a.open_time! - b.open_time! || a.id.localeCompare(b.id));
  const closes = opens.filter(e => e.close_time && e.close_time >= e.open_time!)
    .sort((a, b) => a.close_time! - b.close_time!);
  let cursor = 0;
  let day = '';
  let number = 0;
  for (const entry of opens) {
    const time = entry.open_time!;
    const date = dayKey(time);
    if (date !== day) {
      day = date;
      number = 0;
    }
    number++;
    while (cursor < closes.length && closes[cursor].close_time! < time) cursor++;
    const last = closes[cursor - 1];
    const previous = !last || dayKey(last.close_time!) !== day ? 'No prior close'
      : last.status === 'win' ? 'After win' : last.status === 'loss' ? 'After loss' : 'After breakeven';
    result.set(entry, { sequence: number >= 5 ? 'Trade 5+' : 'Trade ' + number, previous });
  }
  return result;
}
