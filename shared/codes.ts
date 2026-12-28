export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 5;
export const DEFAULT_CODE_TTL_MS = 5 * 60 * 1000;

const AMBIGUOUS = /[01OIL]/i;

export function normalizeCode(input: string): string {
  return input
    .toUpperCase()
    .split('')
    .filter((ch) => CODE_ALPHABET.includes(ch))
    .join('')
    .slice(0, CODE_LENGTH);
}

export function isValidCode(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  if (AMBIGUOUS.test(code)) return false;
  for (const ch of code) {
    if (!CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function generateCode(random: () => number = defaultRandom): string {
  const alphabet = CODE_ALPHABET;
  const max = alphabet.length;
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  let out = '';
  while (out.length < CODE_LENGTH) {
    const n = random();
    if (n >= limit) continue;
    out += alphabet[n % max];
  }
  return out;
}

function defaultRandom(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]!;
}

export function generateCodeFromBytes(bytes: Uint8Array): string {
  const alphabet = CODE_ALPHABET;
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  let offset = 0;
  let out = '';
  while (out.length < CODE_LENGTH) {
    if (offset >= bytes.length) {
      throw new Error('insufficient_entropy');
    }
    const value = bytes[offset]!;
    offset += 1;
    if (value >= limit) continue;
    out += alphabet[value % alphabet.length];
  }
  return out;
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
