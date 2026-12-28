import { describe, expect, it } from 'vitest';
import { generateCodeFromBytes, isValidCode } from '../shared/codes';
import { generateServerCode, generateServerCodeFromRandomBytes } from '../server/codes';
import { isAllowedOrigin, parseAllowedOrigins, securityHeaders } from '../server/security';
import { RateLimiter } from '../server/rateLimit';
import { SessionManager } from '../server/sessionManager';
import { WsGuard } from '../server/wsGuard';
import { outgoingVideoKind } from '../shared/filterPolicy';

describe('security headers', () => {
  it('sets the required production headers', () => {
    const headers = securityHeaders({ isProd: true });
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(headers['Content-Security-Policy']).toContain("connect-src 'self' ws: wss:");
    expect(headers['Strict-Transport-Security']).toContain('max-age=');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Permissions-Policy']).toContain('camera=(self)');
    expect(headers['Permissions-Policy']).toContain('microphone=(self)');
    expect(headers['Permissions-Policy']).toContain('geolocation=()');
  });
});

describe('origin validation', () => {
  it('defaults to same-origin and honors ALLOWED_ORIGINS', () => {
    expect(isAllowedOrigin('https://veil.example', 'veil.example', [])).toBe(true);
    expect(isAllowedOrigin('https://evil.example', 'veil.example', [])).toBe(false);
    expect(isAllowedOrigin(undefined, 'veil.example', [])).toBe(false);
    expect(parseAllowedOrigins('https://a.example, https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
    expect(isAllowedOrigin('https://a.example', 'veil.example', ['https://a.example'])).toBe(true);
  });
});

describe('CSPRNG codes and session caps', () => {
  it('generates unbiased server codes from CSPRNG sources', () => {
    for (let i = 0; i < 50; i++) {
      expect(isValidCode(generateServerCode())).toBe(true);
      expect(isValidCode(generateServerCodeFromRandomBytes())).toBe(true);
    }
    const bytes = Uint8Array.from([250, 1, 2, 3, 4, 5]);
    expect(isValidCode(generateCodeFromBytes(bytes))).toBe(true);
  });

  it('refuses new sessions after the global cap', () => {
    const manager = new SessionManager({
      ttlMs: 60_000,
      maxSessions: 2,
      rateLimiter: new RateLimiter({ maxAttempts: 20, maxFailures: 20, windowMs: 60_000 }),
    });
    expect(manager.createSession('1.1.1.1')).not.toBeNull();
    expect(manager.createSession('1.1.1.2')).not.toBeNull();
    expect(manager.createSession('1.1.1.3')).toBeNull();
    manager.clear();
    expect(manager.stats().sessions).toBe(0);
  });
});

describe('rate limiter snapshots', () => {
  it('drops expired buckets before persistence', () => {
    let now = 0;
    const limiter = new RateLimiter({ maxAttempts: 5, maxFailures: 5, windowMs: 1000 }, () => now);
    limiter.recordAttempt('1.1.1.1');
    limiter.recordFailure('1.1.1.1');
    now = 1001;
    expect(limiter.snapshot()).toEqual([]);
  });
});

describe('websocket guards', () => {
  it('limits concurrent connections per IP and message bursts', () => {
    let now = 0;
    const guard = new WsGuard(
      { maxConnectionsPerIp: 2, maxMessagesPerWindow: 3, messageWindowMs: 1000 },
      () => now,
    );
    expect(guard.tryAcquire('9.9.9.9')).toBe(true);
    expect(guard.tryAcquire('9.9.9.9')).toBe(true);
    expect(guard.tryAcquire('9.9.9.9')).toBe(false);
    guard.release('9.9.9.9');
    expect(guard.tryAcquire('9.9.9.9')).toBe(true);

    expect(guard.allowMessage('sock')).toBe(true);
    expect(guard.allowMessage('sock')).toBe(true);
    expect(guard.allowMessage('sock')).toBe(true);
    expect(guard.allowMessage('sock')).toBe(false);
    now = 1001;
    expect(guard.allowMessage('sock')).toBe(true);
  });
});

describe('privacy filter output selection', () => {
  it('never selects the raw camera track when a privacy filter is active', () => {
    expect(outgoingVideoKind('clear')).toBe('raw');
    expect(outgoingVideoKind('face')).toBe('canvas');
    expect(outgoingVideoKind('full')).toBe('canvas');
    expect(outgoingVideoKind('pixelate')).toBe('canvas');
  });
});
