import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../server/rateLimit';
import { SessionManager } from '../server/sessionManager';

function makeManager() {
  return new SessionManager({
    ttlMs: 60_000,
    rateLimiter: new RateLimiter({ maxAttempts: 50, maxFailures: 50, windowMs: 60_000 }),
  });
}

describe('mutual dual-code handshake', () => {
  it('does not pair on a partial match', () => {
    const manager = makeManager();
    const a = manager.createSession('10.0.0.1')!;
    const b = manager.createSession('10.0.0.2')!;

    const partial = manager.enterCode(a.id, b.code, a.ip);
    expect(partial).toEqual({ ok: true, status: 'waiting', partnerCode: b.code });
    expect(manager.getSession(a.id)?.handshakeId).toBeNull();
    expect(manager.getSession(b.id)?.handshakeId).toBeNull();
    expect(manager.stats().handshakes).toBe(0);
  });

  it('pairs only after both participants enter each other’s codes', () => {
    const manager = makeManager();
    const a = manager.createSession('10.0.0.1')!;
    const b = manager.createSession('10.0.0.2')!;

    expect(manager.enterCode(a.id, b.code, a.ip).ok).toBe(true);
    const full = manager.enterCode(b.id, a.code, b.ip);
    expect(full.ok).toBe(true);
    if (!full.ok || full.status !== 'matched') throw new Error('expected match');
    expect(full.handshake.a === a.id || full.handshake.b === a.id).toBe(true);
    expect(manager.getSession(a.id)?.handshakeId).toBe(full.handshake.id);
    expect(manager.getSession(b.id)?.handshakeId).toBe(full.handshake.id);
  });

  it('destroys the pairing when either side declines', () => {
    const manager = makeManager();
    const a = manager.createSession('10.0.0.1')!;
    const b = manager.createSession('10.0.0.2')!;
    manager.enterCode(a.id, b.code, a.ip);
    manager.enterCode(b.id, a.code, b.ip);

    const declined = manager.decline(a.id);
    expect(declined?.partnerId).toBe(b.id);
    expect(manager.stats().handshakes).toBe(0);
    expect(manager.getSession(a.id)?.handshakeId).toBeNull();
    expect(manager.getSession(b.id)?.handshakeId).toBeNull();
    expect(manager.getSession(a.id)?.enteredPartnerCode).toBeNull();
  });

  it('wipes session and pairing state on disconnect', () => {
    const manager = makeManager();
    const a = manager.createSession('10.0.0.1')!;
    const b = manager.createSession('10.0.0.2')!;
    manager.enterCode(a.id, b.code, a.ip);
    manager.enterCode(b.id, a.code, b.ip);

    const result = manager.disconnect(a.id);
    expect(result.partnerId).toBe(b.id);
    expect(manager.getSession(a.id)).toBeUndefined();
    expect(manager.findByCode(a.code)).toBeUndefined();
    expect(manager.stats().handshakes).toBe(0);
    expect(manager.getSession(b.id)?.handshakeId).toBeNull();
  });

  it('requires both confirms before the call can start', () => {
    const manager = makeManager();
    const a = manager.createSession('10.0.0.1')!;
    const b = manager.createSession('10.0.0.2')!;
    manager.enterCode(a.id, b.code, a.ip);
    manager.enterCode(b.id, a.code, b.ip);

    const first = manager.confirm(a.id);
    expect(first?.bothConfirmed).toBe(false);
    const second = manager.confirm(b.id);
    expect(second?.bothConfirmed).toBe(true);
    expect(manager.getHandshake(first!.handshake.id)?.started).toBe(true);
  });
});

describe('rate limiting', () => {
  it('blocks further code attempts after too many failures', () => {
    let now = 0;
    const limiter = new RateLimiter({ maxAttempts: 20, maxFailures: 3, windowMs: 10_000 }, () => now);
    const manager = new SessionManager({
      ttlMs: 60_000,
      rateLimiter: limiter,
      now: () => now,
    });
    const a = manager.createSession('9.9.9.9')!;

    expect(manager.enterCode(a.id, 'AAAAA', a.ip).ok).toBe(false);
    expect(manager.enterCode(a.id, 'BBBBB', a.ip).ok).toBe(false);
    expect(manager.enterCode(a.id, 'CCCCC', a.ip).ok).toBe(false);

    const blocked = manager.enterCode(a.id, 'DDDDD', a.ip);
    expect(blocked.ok).toBe(false);
    if (blocked.ok) throw new Error('expected failure');
    expect(blocked.reason).toBe('rate_limited');
    expect(blocked.retryAfterMs).toBeGreaterThan(0);

    now += 10_001;
    const after = manager.enterCode(a.id, 'EEEEE', a.ip);
    expect(after.ok).toBe(false);
    if (after.ok) throw new Error('expected failure');
    expect(after.reason).toBe('not_found');
  });
});
