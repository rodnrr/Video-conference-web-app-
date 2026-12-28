import { isValidCode, normalizeCode } from '../shared/codes.js';
import type { EnterCodeFailure } from '../shared/protocol.js';
import { generateServerCode } from './codes.js';
import { RateLimiter } from './rateLimit.js';

export type Session = {
  id: string;
  code: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  enteredPartnerCode: string | null;
  handshakeId: string | null;
};

export type Handshake = {
  id: string;
  a: string;
  b: string;
  offererId: string;
  confirmed: Set<string>;
  publicKeys: Map<string, string>;
  started: boolean;
};

export type SessionManagerOptions = {
  ttlMs: number;
  rateLimiter: RateLimiter;
  maxSessions?: number;
  now?: () => number;
  randomId?: () => string;
  randomCode?: () => string;
};

export type EnterResult =
  | { ok: true; status: 'waiting'; partnerCode: string }
  | { ok: true; status: 'matched'; handshake: Handshake }
  | { ok: false; reason: EnterCodeFailure; retryAfterMs?: number };

export type HandshakeSnapshot = {
  id: string;
  a: string;
  b: string;
  offererId: string;
  confirmed: string[];
  publicKeys: Array<[string, string]>;
  started: boolean;
};

export type SessionManagerSnapshot = {
  sessions: Session[];
  codes: Array<[string, string]>;
  handshakes: HandshakeSnapshot[];
};

export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly codes = new Map<string, string>();
  private readonly handshakes = new Map<string, Handshake>();
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly randomCode: () => string;

  constructor(private readonly options: SessionManagerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.randomId = options.randomId ?? (() => crypto.randomUUID());
    this.randomCode = options.randomCode ?? (() => generateServerCode());
  }

  createSession(ip: string): Session | null {
    this.sweep();
    const maxSessions = this.options.maxSessions ?? 2000;
    if (this.sessions.size >= maxSessions) return null;
    const session: Session = {
      id: this.randomId(),
      code: this.allocateCode(),
      ip,
      createdAt: this.now(),
      expiresAt: this.now() + this.options.ttlMs,
      enteredPartnerCode: null,
      handshakeId: null,
    };
    this.sessions.set(session.id, session);
    this.codes.set(session.code, session.id);
    return session;
  }

  regenerate(sessionId: string): Session | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    this.destroyHandshakeFor(sessionId);
    this.codes.delete(session.code);
    session.code = this.allocateCode();
    session.createdAt = this.now();
    session.expiresAt = this.now() + this.options.ttlMs;
    session.enteredPartnerCode = null;
    session.handshakeId = null;
    this.codes.set(session.code, session.id);
    return session;
  }

  enterCode(sessionId: string, rawCode: string, ip: string): EnterResult {
    this.sweep();
    const limit = this.options.rateLimiter.check(ip);
    if (!limit.allowed) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: limit.retryAfterMs };
    }
    this.options.rateLimiter.recordAttempt(ip);

    const session = this.sessions.get(sessionId);
    if (!session) return { ok: false, reason: 'no_session' };
    if (this.isExpired(session) && !session.handshakeId) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'expired' };
    }
    if (session.handshakeId) return { ok: false, reason: 'busy' };

    const code = normalizeCode(rawCode);
    if (!isValidCode(code)) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'invalid' };
    }
    if (code === session.code) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'self' };
    }

    const partnerId = this.codes.get(code);
    const partner = partnerId ? this.sessions.get(partnerId) : undefined;
    if (!partner) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'not_found' };
    }
    if (this.isExpired(partner) && !partner.handshakeId) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'expired' };
    }
    if (partner.handshakeId) {
      this.options.rateLimiter.recordFailure(ip);
      return { ok: false, reason: 'busy' };
    }

    session.enteredPartnerCode = code;

    if (partner.enteredPartnerCode === session.code) {
      const handshake = this.createHandshake(session, partner);
      return { ok: true, status: 'matched', handshake };
    }

    return { ok: true, status: 'waiting', partnerCode: code };
  }

  setPublicKey(sessionId: string, publicKey: string): { partnerId: string; handshake: Handshake } | null {
    const handshake = this.handshakeFor(sessionId);
    if (!handshake || handshake.started) return null;
    handshake.publicKeys.set(sessionId, publicKey);
    return { partnerId: this.partnerId(handshake, sessionId), handshake };
  }

  confirm(sessionId: string): { handshake: Handshake; bothConfirmed: boolean; partnerId: string } | null {
    const handshake = this.handshakeFor(sessionId);
    if (!handshake) return null;
    handshake.confirmed.add(sessionId);
    const bothConfirmed = handshake.confirmed.size === 2;
    if (bothConfirmed) handshake.started = true;
    return {
      handshake,
      bothConfirmed,
      partnerId: this.partnerId(handshake, sessionId),
    };
  }

  decline(sessionId: string): { partnerId: string } | null {
    const handshake = this.handshakeFor(sessionId);
    if (!handshake) return null;
    const partnerId = this.partnerId(handshake, sessionId);
    this.destroyHandshake(handshake.id);
    return { partnerId };
  }

  disconnect(sessionId: string): { partnerId: string | null } {
    const session = this.sessions.get(sessionId);
    if (!session) return { partnerId: null };
    const handshake = session.handshakeId ? this.handshakes.get(session.handshakeId) : undefined;
    const partnerId = handshake ? this.partnerId(handshake, sessionId) : null;
    if (handshake) this.destroyHandshake(handshake.id);
    this.codes.delete(session.code);
    this.sessions.delete(sessionId);
    return { partnerId };
  }

  hangup(sessionId: string): { partnerId: string | null } {
    return this.disconnect(sessionId);
  }

  sweep(): { expiredIds: string[]; brokenHandshakes: Array<{ handshakeId: string; members: [string, string] }> } {
    const expiredIds: string[] = [];
    const brokenHandshakes: Array<{ handshakeId: string; members: [string, string] }> = [];
    for (const session of this.sessions.values()) {
      if (session.handshakeId) continue;
      if (this.isExpired(session)) expiredIds.push(session.id);
    }
    for (const id of expiredIds) {
      const session = this.sessions.get(id);
      if (!session) continue;
      this.codes.delete(session.code);
      session.code = '';
      session.enteredPartnerCode = null;
    }
    return { expiredIds, brokenHandshakes };
  }

  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  getHandshake(id: string): Handshake | undefined {
    return this.handshakes.get(id);
  }

  findByCode(code: string): Session | undefined {
    const id = this.codes.get(normalizeCode(code));
    return id ? this.sessions.get(id) : undefined;
  }

  stats(): { sessions: number; handshakes: number; liveCodes: number } {
    return {
      sessions: this.sessions.size,
      handshakes: this.handshakes.size,
      liveCodes: [...this.codes.keys()].filter(Boolean).length,
    };
  }

  clear(): void {
    this.sessions.clear();
    this.codes.clear();
    this.handshakes.clear();
  }

  snapshot(): SessionManagerSnapshot {
    return {
      sessions: [...this.sessions.values()].map((session) => ({ ...session })),
      codes: [...this.codes.entries()],
      handshakes: [...this.handshakes.values()].map((handshake) => ({
        id: handshake.id,
        a: handshake.a,
        b: handshake.b,
        offererId: handshake.offererId,
        confirmed: [...handshake.confirmed],
        publicKeys: [...handshake.publicKeys.entries()],
        started: handshake.started,
      })),
    };
  }

  restore(snapshot: SessionManagerSnapshot): void {
    this.clear();
    for (const session of snapshot.sessions) {
      this.sessions.set(session.id, { ...session });
    }
    for (const [code, id] of snapshot.codes) {
      this.codes.set(code, id);
    }
    for (const handshake of snapshot.handshakes) {
      this.handshakes.set(handshake.id, {
        id: handshake.id,
        a: handshake.a,
        b: handshake.b,
        offererId: handshake.offererId,
        confirmed: new Set(handshake.confirmed),
        publicKeys: new Map(handshake.publicKeys),
        started: handshake.started,
      });
    }
  }

  private createHandshake(a: Session, b: Session): Handshake {
    const handshake: Handshake = {
      id: this.randomId(),
      a: a.id,
      b: b.id,
      offererId: a.id < b.id ? a.id : b.id,
      confirmed: new Set(),
      publicKeys: new Map(),
      started: false,
    };
    a.handshakeId = handshake.id;
    b.handshakeId = handshake.id;
    this.handshakes.set(handshake.id, handshake);
    return handshake;
  }

  private handshakeFor(sessionId: string): Handshake | undefined {
    const session = this.sessions.get(sessionId);
    if (!session?.handshakeId) return undefined;
    return this.handshakes.get(session.handshakeId);
  }

  private partnerId(handshake: Handshake, sessionId: string): string {
    return handshake.a === sessionId ? handshake.b : handshake.a;
  }

  private destroyHandshakeFor(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session?.handshakeId) this.destroyHandshake(session.handshakeId);
  }

  private destroyHandshake(handshakeId: string): void {
    const handshake = this.handshakes.get(handshakeId);
    if (!handshake) return;
    for (const id of [handshake.a, handshake.b]) {
      const session = this.sessions.get(id);
      if (session) {
        session.handshakeId = null;
        session.enteredPartnerCode = null;
      }
    }
    this.handshakes.delete(handshakeId);
  }

  private isExpired(session: Session): boolean {
    return this.now() >= session.expiresAt || session.code === '';
  }

  private allocateCode(): string {
    for (let i = 0; i < 64; i++) {
      const code = this.randomCode();
      if (!this.codes.has(code)) return code;
    }
    throw new Error('Unable to allocate a unique session code');
  }
}
