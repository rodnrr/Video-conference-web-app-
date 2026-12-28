import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createVeilServer, type VeilServer } from '../server/app';

const servers: VeilServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    await server?.close();
  }
});

async function start(options: Parameters<typeof createVeilServer>[0] = {}) {
  const server = await createVeilServer({
    port: 0,
    host: '127.0.0.1',
    isProd: true,
    attachFrontend: false,
    trustProxy: false,
    ...options,
  });
  servers.push(server);
  await server.listen();
  return server;
}

function originFor(server: VeilServer): string {
  return `http://127.0.0.1:${server.port()}`;
}

function connect(server: VeilServer, origin = originFor(server), extra: Record<string, unknown> = {}) {
  return new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`, {
      headers: { Origin: origin },
      ...extra,
    });
    const inbox: string[] = [];
    socket.on('message', (raw) => {
      inbox.push(String(raw));
    });
    (socket as WebSocket & { inbox: string[] }).inbox = inbox;
    socket.once('open', () => resolve(socket));
    socket.once('unexpected-response', (_req, res) => {
      reject(new Error(`status ${res.statusCode}`));
    });
    socket.once('error', reject);
  });
}

async function nextMessage(socket: WebSocket): Promise<string> {
  const inbox = (socket as WebSocket & { inbox: string[] }).inbox;
  if (inbox.length > 0) return inbox.shift()!;
  return new Promise((resolve) => {
    socket.once('message', (raw) => resolve(String(raw)));
  });
}

function waitForClose(socket: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    socket.once('close', () => resolve());
  });
}

describe('websocket signaling', () => {
  it('accepts same-origin sockets and assigns a code', async () => {
    const server = await start();
    const socket = await connect(server);
    const assigned = JSON.parse(await nextMessage(socket)) as { type: string; code: string };
    expect(assigned.type).toBe('assigned');
    expect(assigned.code).toHaveLength(5);
    socket.close();
  });

  it('rejects cross-site websocket origins', async () => {
    const server = await start();
    await expect(connect(server, 'https://evil.example')).rejects.toThrow(/403/);
  });

  it('enforces maxPayload by closing oversized frames', async () => {
    const server = await start({ maxPayloadBytes: 64 });
    const socket = await connect(server);
    await nextMessage(socket);
    socket.send('x'.repeat(128));
    await waitForClose(socket);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });

  it('limits concurrent connections from one IP', async () => {
    process.env.WS_MAX_CONNECTIONS_PER_IP = '2';
    const server = await start();
    const a = await connect(server);
    const b = await connect(server);
    const c = await connect(server);
    await waitForClose(c);
    expect(c.readyState).toBe(WebSocket.CLOSED);
    a.close();
    b.close();
    delete process.env.WS_MAX_CONNECTIONS_PER_IP;
  });

  it('terminates sockets that miss heartbeat pongs', async () => {
    const server = await start({ heartbeatMs: 80 });
    const socket = await connect(server, originFor(server), { autoPong: false });
    await waitForClose(socket);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });

  it('serves security headers on HTTP responses', async () => {
    const server = await start();
    const res = await fetch(`http://127.0.0.1:${server.port()}/health`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('camera=(self)');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
  });
});
