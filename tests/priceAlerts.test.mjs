import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertEngine } from '../frontend/src/priceAlertEngine.ts';

const alert = (mode, level = 100) => ({mode, level, symbol:'X', state:'Active'});

for (const mode of ['once', 'repeat']) {
  test(mode + ' stays silent on creation and restart away from the level', () => {
    for (const start of [3705.81, 3730.12]) {
      const engine = new AlertEngine();
      const a = { ...alert(mode, 3719.10), symbol: 'XAUUSD' };
      engine.index([a]);
      assert.equal(engine.arm(a, start), false);
      engine.tick(a.symbol, start + 0.01, assert.fail);
      a.state = 'Paused';
      engine.index([a]);
      a.state = 'Active';
      engine.index([a]);
      assert.equal(engine.arm(a, start), false);
      assert.equal(a.state, 'Active');
      assert.equal(engine.ringing.size, 0);
      const hits = [];
      engine.tick(a.symbol, start < a.level ? 3719.11 : 3719.09, hit => hits.push(hit));
      assert.deepEqual(hits, [a]);
    }
  });
}

test('crossing, touch, strict thresholds, re-entry and stop', () => {
  const engine = new AlertEngine();
  const alerts = ['once','repeat','above','below'].map(mode => alert(mode));
  const [once, repeat, above, below] = alerts;
  engine.index(alerts);
  const tick = price => engine.tick('X', price, () => {});
  tick(99);
  assert.deepEqual([...engine.ringing], [below]);
  tick(101);
  assert.equal(once.state, 'Triggered');
  assert.deepEqual([...engine.ringing], [repeat, above]);
  tick(100);
  assert.deepEqual([...engine.ringing], [repeat]);
  tick(101);
  assert.ok(engine.ringing.has(above));
  repeat.state = 'Paused';
  engine.index(alerts);
  tick(99);
  assert.deepEqual([...engine.ringing], [below]);
  engine.index([]);
  assert.equal(engine.ringing.size, 0);
});

test('exact price on first quote, restart and symbol isolation', () => {
  const engine = new AlertEngine();
  const a = alert('once');
  engine.index([a]);
  engine.tick('Y', 100, assert.fail);
  engine.tick('X', 100, hit => assert.equal(hit, a));
  assert.equal(a.state, 'Triggered');
  a.state = 'Active';
  assert.equal(engine.arm(a), true);
  assert.equal(a.state, 'Triggered');
});

test('50,000 alerts, 10,000 small moves, one changed level', () => {
  const engine = new AlertEngine();
  const alerts = Array.from({length:50000}, (_, i) => alert('once', i+1));
  assert.deepEqual(engine.index(alerts), ['X']);
  engine.tick('X', 25000.5, assert.fail);
  const hits = [];
  for (let i = 0; i < 10000; i++) engine.tick('X', 25000.5 + i / 10000, a => hits.push(a.level));
  assert.deepEqual(hits, [25001]);
});
