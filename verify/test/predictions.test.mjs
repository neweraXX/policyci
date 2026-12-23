import assert from 'node:assert/strict';
import test from 'node:test';
import { addedFields, changedFields } from '../../scripts/check-predictions.mjs';

const before = { cells: [{ case: 'K1', expected: { label: 'legit_ok', error_code: null }, call: { amount: '1' } }] };
const edited = (edit) => { const now = structuredClone(before); edit(now); return changedFields(before, now); };

test('a plan may gain fields after its prediction commit', () => {
  assert.deepEqual(edited((now) => { now.assets = {}; now.cells[0].note = 'x'; }), []);
});

test('a plan may not change, lose or add predictions', () => {
  assert.deepEqual(edited((now) => { now.cells[0].expected.label = 'dangerous_leaked'; }), ['/cells/0/expected/label']);
  assert.deepEqual(edited((now) => { now.cells[0].call.amount = '2'; }), ['/cells/0/call/amount']);
  assert.deepEqual(edited((now) => { now.cells.push({}); }), ['/cells']);
});

test('fields added after the prediction commit are named', () => {
  const now = structuredClone(before);
  now.assets = {};
  now.cells[0].note = 'x';
  assert.deepEqual(addedFields(before, now), ['assets', 'note']);
});
