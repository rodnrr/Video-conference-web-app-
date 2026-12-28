export type Env = {
  ASSETS: Fetcher;
  VEIL_LOBBY: DurableObjectNamespace;
  CODE_TTL_MS?: string;
  MAX_SESSIONS?: string;
  RATE_LIMIT_MAX?: string;
  RATE_LIMIT_FAILURES?: string;
  RATE_LIMIT_WINDOW_MS?: string;
  WS_MAX_PAYLOAD?: string;
  WS_MAX_CONNECTIONS_PER_IP?: string;
  WS_MAX_MESSAGES?: string;
  WS_MESSAGE_WINDOW_MS?: string;
  ALLOWED_ORIGINS?: string;
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
};
