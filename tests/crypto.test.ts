import { describe, expect, it } from 'vitest';
import {
  deriveSession,
  deriveSharedSecret,
  exportPublicKey,
  generateEcdhKeyPair,
  importPublicKey,
} from '../shared/crypto';
import { FrameCryptor, counterIv } from '../shared/frames';

describe('ECDH + SAS derivation', () => {
  it('lets both peers derive the same SAS and matching directional keys', async () => {
    const alice = await generateEcdhKeyPair();
    const bob = await generateEcdhKeyPair();
    const alicePub = await exportPublicKey(alice.publicKey);
    const bobPub = await exportPublicKey(bob.publicKey);

    const aliceSecret = await deriveSharedSecret(alice.privateKey, await importPublicKey(bobPub));
    const bobSecret = await deriveSharedSecret(bob.privateKey, await importPublicKey(alicePub));
    expect(Buffer.from(aliceSecret).equals(Buffer.from(bobSecret))).toBe(true);

    const aliceSession = await deriveSession(aliceSecret, alicePub, bobPub);
    const bobSession = await deriveSession(bobSecret, bobPub, alicePub);

    expect(aliceSession.sas).toEqual(bobSession.sas);
    expect(aliceSession.sas.emojis).toHaveLength(3);
    expect(aliceSession.sas.hex).toMatch(/^[0-9A-F]{6}$/);
    expect(Buffer.from(aliceSession.sendKeyRaw).equals(Buffer.from(bobSession.recvKeyRaw))).toBe(true);
    expect(Buffer.from(aliceSession.recvKeyRaw).equals(Buffer.from(bobSession.sendKeyRaw))).toBe(true);
    expect(Buffer.from(aliceSession.sendKeyRaw).equals(Buffer.from(aliceSession.recvKeyRaw))).toBe(false);
  });

  it('produces a different SAS if a man-in-the-middle substitutes a key', async () => {
    const alice = await generateEcdhKeyPair();
    const bob = await generateEcdhKeyPair();
    const mallory = await generateEcdhKeyPair();

    const alicePub = await exportPublicKey(alice.publicKey);
    const bobPub = await exportPublicKey(bob.publicKey);
    const malloryPub = await exportPublicKey(mallory.publicKey);

    const honestSecret = await deriveSharedSecret(alice.privateKey, await importPublicKey(bobPub));
    const honest = await deriveSession(honestSecret, alicePub, bobPub);

    const mitmSecret = await deriveSharedSecret(alice.privateKey, await importPublicKey(malloryPub));
    const mitm = await deriveSession(mitmSecret, alicePub, malloryPub);

    expect(mitm.sas).not.toEqual(honest.sas);
  });
});

describe('AES-GCM frame encryption', () => {
  it('uses unique counter IVs and rejects tampered or replayed frames', async () => {
    const alice = await generateEcdhKeyPair();
    const bob = await generateEcdhKeyPair();
    const alicePub = await exportPublicKey(alice.publicKey);
    const bobPub = await exportPublicKey(bob.publicKey);
    const secret = await deriveSharedSecret(alice.privateKey, await importPublicKey(bobPub));
    const aliceSession = await deriveSession(secret, alicePub, bobPub);
    const bobSession = await deriveSession(
      await deriveSharedSecret(bob.privateKey, await importPublicKey(alicePub)),
      bobPub,
      alicePub,
    );

    const sender = new FrameCryptor();
    const receiver = new FrameCryptor();
    await sender.setKeys({ sendKeyRaw: aliceSession.sendKeyRaw, recvKeyRaw: aliceSession.recvKeyRaw });
    await receiver.setKeys({ sendKeyRaw: bobSession.sendKeyRaw, recvKeyRaw: bobSession.recvKeyRaw });

    const first = await sender.encrypt(new TextEncoder().encode('frame-one').buffer);
    const second = await sender.encrypt(new TextEncoder().encode('frame-two').buffer);
    const iv1 = new Uint8Array(first).slice(2, 14);
    const iv2 = new Uint8Array(second).slice(2, 14);
    expect(Buffer.from(iv1).equals(Buffer.from(iv2))).toBe(false);
    expect(Buffer.from(iv1).equals(Buffer.from(counterIv(1n)))).toBe(true);
    expect(Buffer.from(iv2).equals(Buffer.from(counterIv(2n)))).toBe(true);

    const plain = await receiver.decrypt(first);
    expect(plain && new TextDecoder().decode(plain)).toBe('frame-one');

    const replay = await receiver.decrypt(first);
    expect(replay).toBeNull();

    const tampered = new Uint8Array(second);
    tampered[tampered.length - 1] ^= 0xff;
    expect(await receiver.decrypt(tampered.buffer)).toBeNull();
  });
});
