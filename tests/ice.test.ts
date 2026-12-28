import { describe, expect, it } from 'vitest';
import { buildIceServers, parseIceServers } from '../shared/ice';

describe('ICE server config', () => {
  it('always includes public STUN servers', async () => {
    const servers = await buildIceServers({});
    expect(servers.some((server) => String(server.urls).includes('stun.cloudflare.com'))).toBe(true);
    expect(servers.some((server) => String(server.urls).includes('stun.l.google.com'))).toBe(true);
  });

  it('adds static TURN credentials when configured', async () => {
    const servers = await buildIceServers({
      TURN_URLS: 'turn:turn.example.com:3478,turns:turn.example.com:5349',
      TURN_USERNAME: 'veil',
      TURN_CREDENTIAL: 'secret',
    });
    expect(servers).toContainEqual({
      urls: ['turn:turn.example.com:3478', 'turns:turn.example.com:5349'],
      username: 'veil',
      credential: 'secret',
    });
  });

  it('mints short-lived Cloudflare TURN credentials', async () => {
    const servers = await buildIceServers(
      { TURN_KEY_ID: 'key-id', TURN_KEY_API_TOKEN: 'key-secret' },
      async (input, init) => {
        expect(String(input)).toContain('/v1/turn/keys/key-id/credentials/generate-ice-servers');
        expect(init?.method).toBe('POST');
        return new Response(
          JSON.stringify({
            iceServers: [
              { urls: ['stun:stun.cloudflare.com:3478'] },
              {
                urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
                username: 'short-lived-user',
                credential: 'short-lived-pass',
              },
            ],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    expect(servers).toContainEqual({
      urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
      username: 'short-lived-user',
      credential: 'short-lived-pass',
    });
  });

  it('ignores a malformed TURN response', () => {
    expect(parseIceServers({ iceServers: [{ urls: 12 }] })).toEqual([]);
  });
});
