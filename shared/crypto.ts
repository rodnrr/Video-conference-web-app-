export const SAS_EMOJIS = [
  '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼',
  '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔',
  '🐧', '🐦', '🐤', '🦄', '🐝', '🦋', '🐢', '🐙',
  '🦑', '🦀', '🐡', '🐬', '🐳', '🦈', '🐊', '🐅',
  '🌵', '🌲', '🌴', '🍀', '🍁', '🍄', '🌙', '⭐',
  '🌈', '🔥', '💧', '🍎', '🍋', '🍇', '🍓', '🍒',
  '⚽', '🎲', '🎯', '🎸', '🎹', '🎺', '🚀', '✈️',
  '⚓', '🎁', '💎', '🔑', '🔔', '📌', '🧭', '🧿',
] as const;

export type SasDisplay = {
  emojis: [string, string, string];
  hex: string;
};

export type DerivedSession = {
  sas: SasDisplay;
  sendKeyRaw: ArrayBuffer;
  recvKeyRaw: ArrayBuffer;
};

const textEncoder = new TextEncoder();

export async function generateEcdhKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
}

export function wipeSecret(buf: ArrayBuffer | null | undefined): void {
  if (!buf) return;
  new Uint8Array(buf).fill(0);
}

export async function exportPublicKey(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key);
  return bufferToBase64(raw);
}

export async function importPublicKey(b64: string): Promise<CryptoKey> {
  const raw = base64ToBuffer(b64);
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
}

export async function deriveSharedSecret(
  privateKey: CryptoKey,
  peerPublic: CryptoKey,
): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits({ name: 'ECDH', public: peerPublic }, privateKey, 256);
}

export async function deriveSession(
  sharedSecret: ArrayBuffer,
  localPublicB64: string,
  remotePublicB64: string,
): Promise<DerivedSession> {
  const [first, second] = [localPublicB64, remotePublicB64].sort();
  const salt = await sha256(concatBuffers(base64ToBuffer(first!), base64ToBuffer(second!)));

  const sasBits = await hkdf(sharedSecret, salt, 'veil-sas-v1', 16);
  const lowToHigh = await hkdf(sharedSecret, salt, 'veil-e2ee-v2:low-to-high', 32);
  const highToLow = await hkdf(sharedSecret, salt, 'veil-e2ee-v2:high-to-low', 32);
  const localIsLow = localPublicB64 <= remotePublicB64;

  return {
    sas: sasFromBytes(new Uint8Array(sasBits)),
    sendKeyRaw: localIsLow ? lowToHigh : highToLow,
    recvKeyRaw: localIsLow ? highToLow : lowToHigh,
  };
}

export function sasFromBytes(bytes: Uint8Array): SasDisplay {
  const emojis: [string, string, string] = [
    SAS_EMOJIS[bytes[0]! % SAS_EMOJIS.length]!,
    SAS_EMOJIS[bytes[1]! % SAS_EMOJIS.length]!,
    SAS_EMOJIS[bytes[2]! % SAS_EMOJIS.length]!,
  ];
  const hex = Array.from(bytes.slice(3, 6))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return { emojis, hex };
}

export async function importAesGcmKey(raw: ArrayBuffer): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function hkdf(
  ikm: ArrayBuffer,
  salt: ArrayBuffer,
  info: string,
  length: number,
): Promise<ArrayBuffer> {
  const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: textEncoder.encode(info),
    },
    baseKey,
    length * 8,
  );
}

async function sha256(data: ArrayBuffer): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', data);
}

function concatBuffers(a: ArrayBuffer, b: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(new Uint8Array(a), 0);
  out.set(new Uint8Array(b), a.byteLength);
  return out.buffer;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(triple >> 18) & 63];
    out += B64[(triple >> 12) & 63];
    out += b === undefined ? '=' : B64[(triple >> 6) & 63];
    out += c === undefined ? '=' : B64[triple & 63];
  }
  return out;
}

export function base64ToBuffer(b64: string): ArrayBuffer {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64.indexOf(clean[i]!) << 18) |
      (B64.indexOf(clean[i + 1]!) << 12) |
      ((clean[i + 2] ? B64.indexOf(clean[i + 2]!) : 0) << 6) |
      (clean[i + 3] ? B64.indexOf(clean[i + 3]!) : 0);
    bytes.push((n >> 16) & 255);
    if (clean[i + 2]) bytes.push((n >> 8) & 255);
    if (clean[i + 3]) bytes.push(n & 255);
  }
  return new Uint8Array(bytes).buffer;
}
