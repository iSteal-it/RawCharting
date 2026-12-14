import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultLayout, moveTool, restoreLayout, swapPanels } from '../frontend/src/panelLayout.ts';

const defaults = defaultLayout(['lines', 'text']);

test('existing layouts gain the drawings-only bin once and can hide it afterward', () => {
  const old = structuredClone(defaults);
  delete old.hasDrawingsOnlyBin;
  moveTool(old, 'clear-drawings-only-btn', null);
  const restored = restoreLayout(defaults, old);
  assert.equal(restored.items.left.at(-1), 'clear-drawings-only-btn');
  assert.ok(restored.items.top.includes('clear-drawings-btn'));
  assert.deepEqual(restoreLayout(defaults, restored), restored);
  moveTool(restored, 'clear-drawings-only-btn', null);
  assert.deepEqual(restoreLayout(defaults, restored), restored);
});

test('the default workspace reserves 76 vertical pixels and puts app panels on the right', () => {
  assert.equal(defaults.size.top + defaults.size.bottom, 76);
  assert.equal(defaults.drawer, 'right');
  assert.equal(defaults.items.right[0], 'rail-watchlist-btn');
  assert.ok(defaults.items.left.includes('lines'));
});

test('move, reorder and hide tools without duplicating them or mutating defaults', () => {
  const state = restoreLayout(defaults, {});
  moveTool(state, 'lines', 'bottom', 'tz-picker-btn');
  moveTool(state, 'lines', 'bottom', 'tz-quick-group');
  moveTool(state, 'text', null);
  assert.equal(state.items.bottom[0], 'lines');
  assert.equal(Object.values(state.items).flat().filter(x => x === 'lines').length, 1);
  assert.ok(!state.items.left.includes('text'));
  assert.ok(defaults.items.left.includes('text'));
  assert.deepEqual(restoreLayout(defaults, JSON.parse(JSON.stringify(state))), state);
});

test('panel swaps preserve sizes and docking through reload', () => {
  const state = structuredClone(defaults);
  state.size.right = 60;
  state.drawerWidth = 310;
  swapPanels(state, 'bottom', 'right');
  assert.equal(state.drawer, 'bottom');
  assert.equal(state.size.bottom, 60);
  assert.equal(state.items.bottom[0], 'rail-watchlist-btn');
  assert.deepEqual(restoreLayout(defaults, state), state);
});

test('ignore removed tools, duplicate tools and invalid sizes', () => {
  const state = structuredClone(defaults);
  state.items.left.push('lines', 'removed');
  state.size.top = 0;
  assert.deepEqual(restoreLayout(defaults, state), defaults);
});
