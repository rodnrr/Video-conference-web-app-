import type { IceServerConfig } from '../shared/protocol';
import { isAllowedOrigin, parseAllowedOrigins, securityHeaders } from '../shared/httpSecurity';
import type { Env } from './env';
import { VeilLobby } from './lobby';

export { VeilLobby };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return withSecurityHeaders(Response.json({ ok: true }));
    }

    if (url.pathname === '/api/ice') {
      return withSecurityHeaders(Response.json({ iceServers: buildIceServers(env) }));
    }

    if (url.pathname === '/ws') {
      const origin = request.headers.get('Origin') ?? undefined;
      const host = request.headers.get('Host') ?? url.host;
      const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
      if (!isAllowedOrigin(origin, host, allowed)) {
        return withSecurityHeaders(new Response('Forbidden', { status: 403 }));
      }
      const lobby = env.VEIL_LOBBY.getByName('lobby');
      return lobby.fetch(request);
    }

    const asset = await env.ASSETS.fetch(request);
    return withSecurityHeaders(asset);
  },
};

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(securityHeaders({ isProd: true }))) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function buildIceServers(env: Env): IceServerConfig[] {
  const servers: IceServerConfig[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const turnUrls = env.TURN_URLS?.split(',').map((value) => value.trim()).filter(Boolean);
  if (turnUrls && turnUrls.length > 0) {
    servers.push({
      urls: turnUrls.length === 1 ? turnUrls[0]! : turnUrls,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
  }
  return servers;
}
