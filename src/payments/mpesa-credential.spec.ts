import { constants, generateKeyPairSync, privateDecrypt } from 'crypto';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { encryptInitiatorPassword } from './mpesa-credential';

test('encrypts the B2C initiator password as base64 RSA PKCS#1 v1.5 ciphertext', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const password = 'initiator-password';

  const encrypted = encryptInitiatorPassword(password, publicKey);
  const decrypted = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(encrypted, 'base64'),
  ).toString('utf8');

  assert.equal(decrypted, password);
});
