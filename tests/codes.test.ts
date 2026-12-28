import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  generateCode,
  isValidCode,
  normalizeCode,
} from '../shared/codes';
import { RateLimiter } from '../server/rateLimit';
import { SessionManager } from '../server/sessionManager';

describe('code generation', () => {
  it('uses the unambiguous alphabet and length 5', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect(isValidCode(code)).toBe(true);
      expect(code).not.toMatch(/[01OIL]/);
      for (const ch of code) expect(CODE_ALPHABET.includes(ch)).toBe(true);
    }
  });

  it('normalizes user input and rejects ambiguous characters', () => {
    expect(normalizeCode('a7k2p')).toBe('A7K2P');
    expect(normalizeCode('O0I1L')).toBe('');
    expect(isValidCode('A7K2P')).toBe(true);
    expect(isValidCode('A7K2')).toBe(false);
    expect(isValidCode('OOOOO')).toBe(false);
  });
});

describe('code expiry', () => {
  it('expires codes after the TTL and allows regeneration', () => {
    let now = 1_000_000;
    const manager = new SessionManager({
      ttlMs: 5_000,
      rateLimiter: new RateLimiter({ maxAttempts: 20, maxFailures: 20, windowMs: 60_000 }, () => now),
      now: () => now,
    });
    const session = manager.createSession('1.1.1.1')!;
    expect(manager.findByCode(session.code)?.id).toBe(session.id);

    now += 5_001;
    const swept = manager.sweep();
    expect(swept.expiredIds).toContain(session.id);
    expect(manager.findByCode(session.code)).toBeUndefined();

    const next = manager.regenerate(session.id);
    expect(next?.code).toHaveLength(5);
    expect(manager.findByCode(next!.code)?.id).toBe(session.id);
  });
});
