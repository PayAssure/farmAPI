import { constants, publicEncrypt } from 'crypto';
import type { KeyObject } from 'crypto';

export function encryptInitiatorPassword(password: string, publicKey: KeyObject): string {
  return publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(password, 'utf8'),
  ).toString('base64');
}
