import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePredictionPlan } from '../../scripts/check-predictions.mjs';

const before = { cells: [{ case: 'K1', expected: { label: 'legit_ok' } }] };

test('prediction comparison permits a call added after the snapshot', () => {
  const current = { cells: [{ case: 'K1', call: { fn: 'transfer' }, expected: { label: 'legit_ok' } }] };
  assert.equal(comparePredictionPlan(before, current), true);
});

test('prediction comparison does not permit a changed label', () => {
  const current = { cells: [{ case: 'K1', call: { fn: 'transfer' }, expected: { label: 'dangerous_leaked' } }] };
  assert.equal(comparePredictionPlan(before, current), false);
});
