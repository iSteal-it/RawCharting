import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyBehavior, holdBand } from '../frontend/src/journalBehavior.ts';

const trade = (id, open_time, close_time, status = 'win') => ({ id, open_time, close_time, status });
const day = time => String(Math.floor(time / 100));

test('daily cards use opening order and only results known before entry', () => {
  const a = trade('a', 1, 60);
  const b = trade('b', 5, 20, 'loss');
  const c = trade('c', 21, 45);
  const d = trade('d', 45, 70);
  const e = trade('e', 80, 90);
  const f = trade('f', 100, 110);
  const missing = trade('g', null, null);
  const rows = dailyBehavior([missing, f, e, d, c, b, a], day);
  assert.deepEqual(rows.get(b), { sequence: 'Trade 2', previous: 'No prior close' });
  assert.equal(rows.get(c).previous, 'After loss');
  assert.equal(rows.get(d).previous, 'After loss');
  assert.deepEqual(rows.get(e), { sequence: 'Trade 5+', previous: 'After win' });
  assert.deepEqual(rows.get(f), { sequence: 'Trade 1', previous: 'No prior close' });
  assert.equal(rows.has(missing), false);
});

test('holding time bands include lower boundaries and preserve missing data', () => {
  assert.equal(holdBand(null), '');
  assert.equal(holdBand(299999), 'Under 5m');
  assert.equal(holdBand(300000), '5–<15m');
  assert.equal(holdBand(86400000), '1 day+');
});
