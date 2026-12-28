import { DurableObject } from 'cloudflare:workers';
import { DEFAULT_CODE_TTL_MS } from '../shared/codes';
import type { ClientMessage, ServerMessage, SignalPayload } from '../shared/protocol';
import { RateLimiter, type RateLimitBucket } from '../server/rateLimit';
import { SessionManager, type Session, type SessionManagerSnapshot } from '../server/sessionManager';
import { WsGuard } from '../server/wsGuard';
import type { Env } from './env';

type SocketAttachment = {
  sessionId: string;
  ip: string;
};

type LobbySnapshot = {
  sessions: SessionManagerSnapshot;
  rateLimit: Array<[string, RateLimitBucket]>;
  messages: Array<[string, number[]]>;
};

export class VeilLobby extends DurableObject<Env> {
  private readonly ttlMs: number;
  private readonly maxPayloadBytes: number;
  private readonly rateLimiter: RateLimiter;
  private readonly sessions: SessionManager;
  private readonly guard: WsGuard;
  private ready: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ttlMs = Number(env.CODE_TTL_MS ?? DEFAULT_CODE_TTL_MS);
    this.maxPayloadBytes = Number(env.WS_MAX_PAYLOAD ?? 32_768);
    this.rateLimiter = new RateLimiter({
      maxAttempts: Number(env.RATE_LIMIT_MAX ?? 12),
      maxFailures: Number(env.RATE_LIMIT_FAILURES ?? 8),
      windowMs: Number(env.RATE_LIMIT_WINDOW_MS ?? 60_000),
    });
    this.sessions = new SessionManager({
      ttlMs: this.ttlMs,
      rateLimiter: this.rateLimiter,
      maxSessions: Number(env.MAX_SESSIONS ?? 2000),
    });
    this.guard = new WsGuard({
      maxConnectionsPerIp: Number(env.WS_MAX_CONNECTIONS_PER_IP ?? 8),
      maxMessagesPerWindow: Number(env.WS_MAX_MESSAGES ?? 40),
      messageWindowMs: Number(env.WS_MESSAGE_WINDOW_MS ?? 1000),
    });
    this.ready = this.ctx.blockConcurrencyWhile(() => this.restore());
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const ip = request.headers.get('CF-Connecting-IP') ?? request.headers.get('X-Veil-Client-IP') ?? 'unknown';
    if (!this.guard.tryAcquire(ip)) {
      return new Response('connection_limit', { status: 429 });
    }

    const session = this.sessions.createSession(ip);
    if (!session) {
      this.guard.release(ip);
      return new Response('server_busy', { status: 503 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ sessionId: session.id, ip } satisfies SocketAttachment);
    this.send(server, assignedMessage(session, this.ttlMs));
    await this.persist();
    await this.scheduleSweep();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    const attachment = this.attachment(ws);
    if (!attachment) {
      ws.close(1011, 'missing_session');
      return;
    }

    const payloadBytes =
      typeof message === 'string' ? new TextEncoder().encode(message).byteLength : message.byteLength;
    if (payloadBytes > this.maxPayloadBytes) {
      ws.close(1009, 'payload_too_large');
      return;
    }
    const raw = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (!this.guard.allowMessage(attachment.sessionId)) {
      this.send(ws, { type: 'error', reason: 'rate_limited' });
      ws.close(1008, 'message_rate');
      await this.persist();
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      this.send(ws, { type: 'error', reason: 'invalid_json' });
      await this.persist();
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      this.send(ws, { type: 'error', reason: 'unknown_type' });
      await this.persist();
      return;
    }

    this.handleMessage(attachment.sessionId, ws, attachment.ip, msg);
    await this.persist();
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.ready;
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      ws.close(code, reason);
    } else {
      ws.close();
    }
    await this.teardown(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.ready;
    ws.close(1011, 'socket_error');
    await this.teardown(ws);
  }

  async alarm(): Promise<void> {
    await this.ready;
    const { expiredIds } = this.sessions.sweep();
    for (const id of expiredIds) {
      const socket = this.socketFor(id);
      if (socket) this.send(socket, { type: 'expired' });
    }
    await this.persist();
    if (this.sessions.stats().sessions > 0) {
      await this.scheduleSweep();
    }
  }

  private async restore(): Promise<void> {
    const snapshot = await this.ctx.storage.get<LobbySnapshot>('lobby');
    if (snapshot) {
      this.sessions.restore(snapshot.sessions);
      this.rateLimiter.restore(snapshot.rateLimit);
      this.guard.restoreMessages(snapshot.messages);
    }
    const ips: string[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.attachment(ws);
      if (attachment) ips.push(attachment.ip);
    }
    this.guard.rebuildConnections(ips);
  }

  private async persist(): Promise<void> {
    const snapshot: LobbySnapshot = {
      sessions: this.sessions.snapshot(),
      rateLimit: this.rateLimiter.snapshot(),
      messages: this.guard.snapshotMessages(),
    };
    await this.ctx.storage.put('lobby', snapshot);
  }

  private async scheduleSweep(): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    }
  }

  private handleMessage(sessionId: string, socket: WebSocket, ip: string, msg: ClientMessage): void {
    switch (msg.type) {
      case 'enter_code': {
        const result = this.sessions.enterCode(sessionId, msg.code, ip);
        if (!result.ok) {
          this.send(socket, {
            type: 'error',
            reason: result.reason,
            retryAfterMs: result.retryAfterMs,
          });
          return;
        }
        if (result.status === 'waiting') {
          this.send(socket, { type: 'waiting', partnerCode: result.partnerCode });
          return;
        }
        this.notifyMatched(result.handshake.a, result.handshake.b, result.handshake.offererId, result.handshake.id);
        return;
      }
      case 'regenerate': {
        const current = this.sessions.getSession(sessionId);
        if (current?.handshakeId) {
          const declined = this.sessions.decline(sessionId);
          if (declined) {
            const partner = this.socketFor(declined.partnerId);
            if (partner) this.send(partner, { type: 'partner_declined' });
          }
        }
        const next = this.sessions.regenerate(sessionId);
        if (next) this.send(socket, assignedMessage(next, this.ttlMs));
        return;
      }
      case 'ecdh_public': {
        if (typeof msg.publicKey !== 'string' || msg.publicKey.length < 16 || msg.publicKey.length > 256) {
          this.send(socket, { type: 'error', reason: 'invalid_key' });
          return;
        }
        const relay = this.sessions.setPublicKey(sessionId, msg.publicKey);
        if (!relay) return;
        const partner = this.socketFor(relay.partnerId);
        if (partner) this.send(partner, { type: 'partner_ecdh', publicKey: msg.publicKey });
        const theirs = relay.handshake.publicKeys.get(relay.partnerId);
        if (theirs) this.send(socket, { type: 'partner_ecdh', publicKey: theirs });
        return;
      }
      case 'confirm': {
        const result = this.sessions.confirm(sessionId);
        if (!result) return;
        const partner = this.socketFor(result.partnerId);
        if (partner) this.send(partner, { type: 'partner_confirmed' });
        if (result.bothConfirmed) {
          this.send(socket, { type: 'call_ready' });
          if (partner) this.send(partner, { type: 'call_ready' });
        }
        return;
      }
      case 'decline': {
        const result = this.sessions.decline(sessionId);
        if (!result) return;
        const partner = this.socketFor(result.partnerId);
        if (partner) this.send(partner, { type: 'partner_declined' });
        this.send(socket, { type: 'partner_declined' });
        return;
      }
      case 'signal': {
        if (!isSignalPayload(msg.payload)) return;
        const session = this.sessions.getSession(sessionId);
        if (!session?.handshakeId) return;
        const handshake = this.sessions.getHandshake(session.handshakeId);
        if (!handshake?.started) return;
        const partnerId = handshake.a === sessionId ? handshake.b : handshake.a;
        const partner = this.socketFor(partnerId);
        if (partner) this.send(partner, { type: 'signal', payload: msg.payload });
        return;
      }
      case 'hangup': {
        const current = this.sessions.getSession(sessionId);
        if (current?.handshakeId) {
          const declined = this.sessions.decline(sessionId);
          if (declined) {
            const partnerSock = this.socketFor(declined.partnerId);
            if (partnerSock) this.send(partnerSock, { type: 'partner_disconnected' });
            const partnerNext = this.sessions.regenerate(declined.partnerId);
            if (partnerSock && partnerNext) this.send(partnerSock, assignedMessage(partnerNext, this.ttlMs));
          }
        }
        const next = this.sessions.regenerate(sessionId);
        if (next) this.send(socket, assignedMessage(next, this.ttlMs));
        return;
      }
      default:
        this.send(socket, { type: 'error', reason: 'unknown_type' });
    }
  }

  private async teardown(ws: WebSocket): Promise<void> {
    const attachment = this.attachment(ws);
    if (!attachment) return;
    ws.serializeAttachment(null);
    this.guard.release(attachment.ip);
    this.guard.forget(attachment.sessionId);
    const { partnerId } = this.sessions.disconnect(attachment.sessionId);
    if (partnerId) {
      const partner = this.socketFor(partnerId);
      if (partner) {
        this.send(partner, { type: 'partner_disconnected' });
        const partnerNext = this.sessions.regenerate(partnerId);
        if (partnerNext) this.send(partner, assignedMessage(partnerNext, this.ttlMs));
      }
    }
    await this.persist();
  }

  private notifyMatched(a: string, b: string, offererId: string, handshakeId: string): void {
    for (const id of [a, b]) {
      const socket = this.socketFor(id);
      if (!socket) continue;
      this.send(socket, {
        type: 'matched',
        handshakeId,
        role: offererId === id ? 'offerer' : 'answerer',
      });
    }
  }

  private socketFor(sessionId: string): WebSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => this.attachment(ws)?.sessionId === sessionId);
  }

  private attachment(ws: WebSocket): SocketAttachment | null {
    const value = ws.deserializeAttachment() as SocketAttachment | null;
    if (!value || typeof value.sessionId !== 'string' || typeof value.ip !== 'string') return null;
    return value;
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      /* socket already closed */
    }
  }
}

function assignedMessage(session: Session, ttlMs: number): ServerMessage {
  return {
    type: 'assigned',
    code: session.code,
    expiresAt: session.expiresAt,
    ttlMs,
    sessionId: session.id,
  };
}

function isSignalPayload(payload: SignalPayload | undefined): payload is SignalPayload {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.kind === 'offer' || payload.kind === 'answer') {
    return typeof payload.sdp === 'string' && payload.sdp.length > 0 && payload.sdp.length < 24_000;
  }
  if (payload.kind === 'ice') return true;
  return false;
}
