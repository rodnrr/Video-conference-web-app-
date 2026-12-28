import { randomBytes, randomInt } from 'node:crypto';
import { CODE_ALPHABET, CODE_LENGTH } from '../shared/codes.js';

export function generateServerCode(): string {
  let out = '';
  while (out.length < CODE_LENGTH) {
    out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]!;
  }
  return out;
}

export function generateServerCodeFromRandomBytes(): string {
  const alphabet = CODE_ALPHABET;
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  let out = '';
  while (out.length < CODE_LENGTH) {
    const value = randomBytes(1)[0]!;
    if (value >= limit) continue;
    out += alphabet[value % alphabet.length];
  }
  return out;
}
