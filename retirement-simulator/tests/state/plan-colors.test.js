import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_DEFAULTS, SCENARIO_COLORS } from '../../src/model/defaults.js';
import { LS_KEY, loadInitial, makeScenario, withPlanColors } from '../../src/state/scenarioStore.js';
import { fmt만원, fmt월만원, fmt축 } from '../../src/utils/formatting.js';

const load = colors => loadInitial({ getItem: key => key === LS_KEY ? JSON.stringify({ activeId: '1', scenarios: colors.map((color, n) => ({ id: String(n), name: `계획 ${n}`, color, input: KR_DEFAULTS })) }) : null }).scenarios.map(s => s.color);

test('saved plans in the old colours are read in the new ones', () => {
  assert.deepEqual(load(['#3b82f6', '#0ea5e9', '#f59e0b', '#8b5cf6']), SCENARIO_COLORS);
  assert.deepEqual(load(SCENARIO_COLORS), SCENARIO_COLORS);
});
test('no two of up to four plans share a colour', () => {
  assert.deepEqual(load(['#3b82f6', '#3b82f6', undefined, '#8b5cf6']).length, new Set(load(['#3b82f6', '#3b82f6', undefined, '#8b5cf6'])).size);
  // A plan added after the second of three was removed takes the free colour, not the third again.
  const [a, , c] = SCENARIO_COLORS, kept = [{ color: a }, { color: c }];
  assert.equal(makeScenario('새 계획', KR_DEFAULTS, kept).color, SCENARIO_COLORS[1]);
  assert.deepEqual(withPlanColors([...kept, { color: null }]).map(s => s.color), [a, c, SCENARIO_COLORS[1]]);
});
test('amounts use one style: 억원 from one 억, 만원 below', () => {
  assert.deepEqual([25000, 30000, 9999.6, 9999, 350.4, 0, -0.2, -31000].map(fmt만원), ['2.5억원', '3억원', '1억원', '9,999만원', '350만원', '0만원', '0만원', '-3.1억원']);
  assert.equal(fmt만원(null), '—'); assert.equal(fmt월만원(97.2), '월 97만원');
  assert.deepEqual([0, 5000, 20000].map(fmt축), ['0', '5,000만', '2억']);
});
