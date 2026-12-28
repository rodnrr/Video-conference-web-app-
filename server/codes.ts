import { CODE_ALPHABET, CODE_LENGTH } from '../shared/codes.js';

export function generateServerCode(): string {
  return generateServerCodeFromRandomBytes();
}

export function generateServerCodeFromRandomBytes(): string {
  const alphabet = CODE_ALPHABET;
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  let out = '';
  while (out.length < CODE_LENGTH) {
    const bytes = new Uint8Array(1);
    crypto.getRandomValues(bytes);
    const value = bytes[0]!;
    if (value >= limit) continue;
    out += alphabet[value % alphabet.length];
  }
  return out;
}
