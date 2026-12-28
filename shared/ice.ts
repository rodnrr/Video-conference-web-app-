import type { IceServerConfig } from './protocol.js';

export const DEFAULT_STUN_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export type TurnEnv = {
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
};

export function staticTurnServers(env: TurnEnv): IceServerConfig[] {
  const turnUrls = env.TURN_URLS?.split(',').map((value) => value.trim()).filter(Boolean);
  if (!turnUrls || turnUrls.length === 0) return [];
  return [
    {
      urls: turnUrls.length === 1 ? turnUrls[0]! : turnUrls,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    },
  ];
}

export function parseIceServers(value: unknown): IceServerConfig[] {
  if (!value || typeof value !== 'object') return [];
  const iceServers = (value as { iceServers?: unknown }).iceServers;
  if (!Array.isArray(iceServers)) return [];
  const parsed: IceServerConfig[] = [];
  for (const entry of iceServers) {
    if (!entry || typeof entry !== 'object') continue;
    const urls = (entry as { urls?: unknown }).urls;
    const username = (entry as { username?: unknown }).username;
    const credential = (entry as { credential?: unknown }).credential;
    if (typeof urls !== 'string' && !(Array.isArray(urls) && urls.every((item) => typeof item === 'string'))) {
      continue;
    }
    parsed.push({
      urls,
      username: typeof username === 'string' ? username : undefined,
      credential: typeof credential === 'string' ? credential : undefined,
    });
  }
  return parsed;
}

export function mergeIceServers(...groups: IceServerConfig[][]): IceServerConfig[] {
  const merged: IceServerConfig[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const server of group) {
      const key = JSON.stringify([server.urls, server.username ?? '', server.credential ?? '']);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(server);
    }
  }
  return merged;
}

export async function cloudflareTurnServers(
  env: TurnEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<IceServerConfig[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return [];
  const response = await fetchImpl(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl: 3600 }),
    },
  );
  if (!response.ok) return [];
  return parseIceServers(await response.json());
}

export async function buildIceServers(env: TurnEnv, fetchImpl: typeof fetch = fetch): Promise<IceServerConfig[]> {
  let relay: IceServerConfig[] = [];
  try {
    relay = await cloudflareTurnServers(env, fetchImpl);
  } catch {
    relay = [];
  }
  return mergeIceServers(DEFAULT_STUN_SERVERS, staticTurnServers(env), relay);
}
