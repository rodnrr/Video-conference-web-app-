import { isAllowedOrigin, parseAllowedOrigins, securityHeaders } from '../shared/httpSecurity';
import { buildIceServers } from '../shared/ice';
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
      const iceServers = await buildIceServers(env);
      return withSecurityHeaders(
        new Response(JSON.stringify({ iceServers }), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        }),
      );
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
