const MAGIC_0 = 0x56;
const MAGIC_1 = 0x32;
const IV_LEN = 12;
const HEADER_LEN = 2 + IV_LEN;
const TAG_LEN = 16;
const MAX_COUNTER = 0xffff_ffff_ffff_ffffn;

export type FrameKeys = {
  sendKeyRaw: ArrayBuffer;
  recvKeyRaw: ArrayBuffer;
};

export class FrameCryptor {
  private sendKey: CryptoKey | null = null;
  private recvKey: CryptoKey | null = null;
  private sendCounter = 0n;
  private readonly seenRecvIvs = new Set<string>();
  private readonly seenOrder: string[] = [];

  async setKeys(keys: FrameKeys): Promise<void> {
    this.sendKey = await importAes(keys.sendKeyRaw);
    this.recvKey = await importAes(keys.recvKeyRaw);
    this.sendCounter = 0n;
    this.seenRecvIvs.clear();
    this.seenOrder.length = 0;
  }

  async encrypt(plain: ArrayBuffer): Promise<ArrayBuffer> {
    if (!this.sendKey) throw new Error('missing_send_key');
    if (this.sendCounter >= MAX_COUNTER) throw new Error('iv_exhausted');
    this.sendCounter += 1n;
    const iv = counterIv(this.sendCounter);
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, this.sendKey, plain);
    const out = new Uint8Array(HEADER_LEN + cipher.byteLength);
    out[0] = MAGIC_0;
    out[1] = MAGIC_1;
    out.set(iv, 2);
    out.set(new Uint8Array(cipher), HEADER_LEN);
    return out.buffer;
  }

  async decrypt(data: ArrayBuffer): Promise<ArrayBuffer | null> {
    if (!this.recvKey) return null;
    const bytes = new Uint8Array(data);
    if (bytes.length < HEADER_LEN + TAG_LEN) return null;
    if (bytes[0] !== MAGIC_0 || bytes[1] !== MAGIC_1) return null;
    const iv = bytes.slice(2, HEADER_LEN);
    const ivId = ivToId(iv);
    if (this.seenRecvIvs.has(ivId)) return null;
    const cipher = bytes.slice(HEADER_LEN);
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, this.recvKey, cipher);
      this.rememberIv(ivId);
      return plain;
    } catch {
      return null;
    }
  }

  wipe(): void {
    this.sendKey = null;
    this.recvKey = null;
    this.sendCounter = 0n;
    this.seenRecvIvs.clear();
    this.seenOrder.length = 0;
  }

  private rememberIv(id: string): void {
    this.seenRecvIvs.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > 4096) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenRecvIvs.delete(oldest);
    }
  }
}

export function counterIv(counter: bigint): Uint8Array {
  const iv = new Uint8Array(IV_LEN);
  const view = new DataView(iv.buffer);
  view.setUint32(0, 0);
  view.setBigUint64(4, counter);
  return iv;
}

export function wipeBuffer(buf: ArrayBuffer | null | undefined): void {
  if (!buf) return;
  new Uint8Array(buf).fill(0);
}

async function importAes(raw: ArrayBuffer): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function ivToId(iv: Uint8Array): string {
  return Array.from(iv, (b) => b.toString(16).padStart(2, '0')).join('');
}
