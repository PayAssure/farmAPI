import { test } from 'node:test';
import { strict as assert } from 'node:assert';

function split(acres: number) {
  const shares = [3100 * acres, 200 * acres, 100 * acres, 50 * acres, 50 * acres];
  return { total: 3500 * acres, shares, sum: shares.reduce((sum, amount) => sum + amount, 0) };
}

test('three acre farm split adds exactly to total', () => {
  const result = split(3);
  assert.deepEqual(result.shares, [9300, 600, 300, 150, 150]);
  assert.equal(result.sum, result.total);
});

test('single acre farm split adds exactly to total', () => {
  const result = split(1);
  assert.deepEqual(result.shares, [3100, 200, 100, 50, 50]);
  assert.equal(result.sum, result.total);
});
