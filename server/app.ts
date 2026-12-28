import { createServer, type Server as HttpServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { DEFAULT_CODE_TTL_MS } from '../shared/codes.js';
import type { ClientMessage, IceServerConfig, ServerMessage, SignalPayload } from '../shared/protocol.js';
import { RateLimiter } from './rateLimit.js';
import {
  clientIp,
  isAllowedOrigin,
  parseAllowedOrigins,
  securityHeaders,
  shouldTrustProxy,
} from './security.js';
import { SessionManager, type Handshake, type Session } from './sessionManager.js';
import { WsGuard } from './wsGuard.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export type VeilServerOptions = {
  port?: number;
  host?: string;
  isProd?: boolean;
  ttlMs?: number;
  maxSessions?: number;
  maxPayloadBytes?: number;
  heartbeatMs?: number;
  allowedOrigins?: string[];
  trustProxy?: boolean;
  attachFrontend?: boolean;
};

export type VeilServer = {
  app: Express;
  httpServer: HttpServer;
  sessions: SessionManager;
  listen: () => Promise<number>;
  close: () => Promise<void>;
  port: () => number;
};

type TrackedSocket = WebSocket & { isAlive?: boolean; veilIp?: string; veilId?: string };

export async function createVeilServer(options: VeilServerOptions = {}): Promise<VeilServer> {
  const isProd = options.isProd ?? process.env.NODE_ENV === 'production';
  const ttlMs = options.ttlMs ?? Number(process.env.CODE_TTL_MS ?? DEFAULT_CODE_TTL_MS);
  const maxSessions = options.maxSessions ?? Number(process.env.MAX_SESSIONS ?? 2000);
  const maxPayloadBytes = options.maxPayloadBytes ?? Number(process.env.WS_MAX_PAYLOAD ?? 32_768);
  const heartbeatMs = options.heartbeatMs ?? Number(process.env.WS_HEARTBEAT_MS ?? 25_000);
  const allowedOrigins = options.allowedOrigins ?? parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const trustProxy = options.trustProxy ?? shouldTrustProxy();
  const attachFrontend = options.attachFrontend ?? true;

  const rateLimiter = new RateLimiter({
    maxAttempts: Number(process.env.RATE_LIMIT_MAX ?? 12),
    maxFailures: Number(process.env.RATE_LIMIT_FAILURES ?? 8),
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
  });
  const sessions = new SessionManager({ ttlMs, rateLimiter, maxSessions });
  const sockets = new Map<string, TrackedSocket>();
  const guard = new WsGuard({
    maxConnectionsPerIp: Number(process.env.WS_MAX_CONNECTIONS_PER_IP ?? 8),
    maxMessagesPerWindow: Number(process.env.WS_MAX_MESSAGES ?? 40),
    messageWindowMs: Number(process.env.WS_MESSAGE_WINDOW_MS ?? 1000),
  });

  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    const headers = securityHeaders({ isProd });
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/ice', (_req, res) => {
    res.json({ iceServers: buildIceServers() });
  });

  const httpServer = createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: maxPayloadBytes,
    verifyClient: (info, done) => {
      const origin = headerValue(info.origin ?? info.req.headers.origin);
      const host = headerValue(info.req.headers.host);
      if (!isAllowedOrigin(origin, host, allowedOrigins)) {
        done(false, 403, 'Forbidden');
        return;
      }
      done(true);
    },
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const socket = client as TrackedSocket;
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  const sweeper = setInterval(() => {
    const { expiredIds } = sessions.sweep();
    for (const id of expiredIds) {
      const socket = sockets.get(id);
      if (socket) send(socket, { type: 'expired' });
    }
  }, 1000);
  sweeper.unref();

  wss.on('connection', (rawSocket, req) => {
    const socket = rawSocket as TrackedSocket;
    const ip = clientIp(req, trustProxy);

    if (!guard.tryAcquire(ip)) {
      socket.close(1008, 'connection_limit');
      return;
    }

    const session = sessions.createSession(ip);
    if (!session) {
      guard.release(ip);
      socket.close(1013, 'server_busy');
      return;
    }

    socket.isAlive = true;
    socket.veilIp = ip;
    socket.veilId = session.id;
    sockets.set(session.id, socket);
    send(socket, assignedMessage(session, ttlMs));

    let tornDown = false;
    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (raw) => {
      if (!guard.allowMessage(session.id)) {
        send(socket, { type: 'error', reason: 'rate_limited' });
        socket.close(1008, 'message_rate');
        return;
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        send(socket, { type: 'error', reason: 'invalid_json' });
        return;
      }
      if (!isClientMessage(msg)) {
        send(socket, { type: 'error', reason: 'unknown_type' });
        return;
      }
      handleMessage(session.id, socket, ip, msg);
    });

    const teardown = () => {
      if (tornDown) return;
      tornDown = true;
      guard.release(ip);
      guard.forget(session.id);
      sockets.delete(session.id);
      const { partnerId } = sessions.disconnect(session.id);
      if (partnerId) {
        const partner = sockets.get(partnerId);
        if (partner) {
          send(partner, { type: 'partner_disconnected' });
          const partnerNext = sessions.regenerate(partnerId);
          if (partnerNext) send(partner, assignedMessage(partnerNext, ttlMs));
        }
      }
    };

    socket.on('close', teardown);
    socket.on('error', () => {
      socket.close();
    });
  });

  function handleMessage(sessionId: string, socket: TrackedSocket, ip: string, msg: ClientMessage): void {
    switch (msg.type) {
      case 'enter_code': {
        const result = sessions.enterCode(sessionId, msg.code, ip);
        if (!result.ok) {
          send(socket, {
            type: 'error',
            reason: result.reason,
            retryAfterMs: result.retryAfterMs,
          });
          return;
        }
        if (result.status === 'waiting') {
          send(socket, { type: 'waiting', partnerCode: result.partnerCode });
          return;
        }
        notifyMatched(result.handshake);
        return;
      }
      case 'regenerate': {
        const current = sessions.getSession(sessionId);
        if (current?.handshakeId) {
          const declined = sessions.decline(sessionId);
          if (declined) {
            const partner = sockets.get(declined.partnerId);
            if (partner) send(partner, { type: 'partner_declined' });
          }
        }
        const next = sessions.regenerate(sessionId);
        if (next) send(socket, assignedMessage(next, ttlMs));
        return;
      }
      case 'ecdh_public': {
        if (typeof msg.publicKey !== 'string' || msg.publicKey.length < 16 || msg.publicKey.length > 256) {
          send(socket, { type: 'error', reason: 'invalid_key' });
          return;
        }
        const relay = sessions.setPublicKey(sessionId, msg.publicKey);
        if (!relay) return;
        const partner = sockets.get(relay.partnerId);
        if (partner) send(partner, { type: 'partner_ecdh', publicKey: msg.publicKey });
        const theirs = relay.handshake.publicKeys.get(relay.partnerId);
        if (theirs) send(socket, { type: 'partner_ecdh', publicKey: theirs });
        return;
      }
      case 'confirm': {
        const result = sessions.confirm(sessionId);
        if (!result) return;
        const partner = sockets.get(result.partnerId);
        if (partner) send(partner, { type: 'partner_confirmed' });
        if (result.bothConfirmed) {
          send(socket, { type: 'call_ready' });
          if (partner) send(partner, { type: 'call_ready' });
        }
        return;
      }
      case 'decline': {
        const result = sessions.decline(sessionId);
        if (!result) return;
        const partner = sockets.get(result.partnerId);
        if (partner) send(partner, { type: 'partner_declined' });
        send(socket, { type: 'partner_declined' });
        return;
      }
      case 'signal': {
        if (!isSignalPayload(msg.payload)) return;
        const session = sessions.getSession(sessionId);
        if (!session?.handshakeId) return;
        const handshake = sessions.getHandshake(session.handshakeId);
        if (!handshake?.started) return;
        const partnerId = handshake.a === sessionId ? handshake.b : handshake.a;
        const partner = sockets.get(partnerId);
        if (partner) send(partner, { type: 'signal', payload: msg.payload });
        return;
      }
      case 'hangup': {
        const current = sessions.getSession(sessionId);
        if (current?.handshakeId) {
          const declined = sessions.decline(sessionId);
          if (declined) {
            const partnerSock = sockets.get(declined.partnerId);
            if (partnerSock) send(partnerSock, { type: 'partner_disconnected' });
            const partnerNext = sessions.regenerate(declined.partnerId);
            if (partnerSock && partnerNext) send(partnerSock, assignedMessage(partnerNext, ttlMs));
          }
        }
        const next = sessions.regenerate(sessionId);
        if (next) send(socket, assignedMessage(next, ttlMs));
        return;
      }
      default:
        send(socket, { type: 'error', reason: 'unknown_type' });
    }
  }

  function notifyMatched(handshake: Handshake): void {
    for (const id of [handshake.a, handshake.b]) {
      const socket = sockets.get(id);
      if (!socket) continue;
      send(socket, {
        type: 'matched',
        handshakeId: handshake.id,
        role: handshake.offererId === id ? 'offerer' : 'answerer',
      });
    }
  }

  if (attachFrontend) {
    await attachFrontendMiddleware(app, isProd);
  }

  return {
    app,
    httpServer,
    sessions,
    port: () => {
      const address = httpServer.address();
      return typeof address === 'object' && address ? address.port : 0;
    },
    listen: () =>
      new Promise((resolve, reject) => {
        const port = options.port ?? Number(process.env.PORT ?? 8787);
        const host = options.host ?? '0.0.0.0';
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => resolve(port === 0 ? currentPort(httpServer) : port));
      }),
    close: async () => {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      for (const socket of sockets.values()) {
        socket.close(1001, 'server_shutdown');
      }
      sockets.clear();
      sessions.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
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

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function isClientMessage(msg: ClientMessage): boolean {
  return Boolean(msg && typeof msg === 'object' && typeof msg.type === 'string');
}

function isSignalPayload(payload: SignalPayload | undefined): payload is SignalPayload {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.kind === 'offer' || payload.kind === 'answer') {
    return typeof payload.sdp === 'string' && payload.sdp.length > 0 && payload.sdp.length < 24_000;
  }
  if (payload.kind === 'ice') return true;
  return false;
}

function buildIceServers(): IceServerConfig[] {
  const servers: IceServerConfig[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const turnUrls = process.env.TURN_URLS?.split(',').map((s) => s.trim()).filter(Boolean);
  if (turnUrls && turnUrls.length > 0) {
    servers.push({
      urls: turnUrls.length === 1 ? turnUrls[0]! : turnUrls,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }
  return servers;
}

function currentPort(server: HttpServer): number {
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

async function attachFrontendMiddleware(app: Express, isProd: boolean): Promise<void> {
  if (isProd) {
    const dist = join(root, 'dist');
    app.use(express.static(dist));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/ws') || req.path === '/health') {
        next();
        return;
      }
      res.sendFile(join(dist, 'index.html'));
    });
    return;
  }

  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    root,
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}
