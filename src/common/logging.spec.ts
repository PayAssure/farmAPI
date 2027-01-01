import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { maskPhoneNumber, serializeRedacted } from './logging';

test('redacts B2C credentials from serialized logs', () => {
  const serialized = serializeRedacted({
    InitiatorName: 'b2c-user',
    SecurityCredential: 'sensitive-credential',
    Result: { Amount: 100, AccessToken: 'sensitive-token' },
  });

  assert.equal(serialized.includes('sensitive-credential'), false);
  assert.equal(serialized.includes('sensitive-token'), false);
  assert.match(serialized, /"SecurityCredential":"\[REDACTED\]"/);
  assert.match(serialized, /"AccessToken":"\[REDACTED\]"/);
});

test('masks payout numbers while retaining only the final three characters', () => {
  assert.equal(maskPhoneNumber('254712345678'), '*********678');
  assert.equal(maskPhoneNumber('123'), '[REDACTED]');
});
