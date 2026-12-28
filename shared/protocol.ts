export type FilterMode = 'clear' | 'face' | 'full' | 'pixelate';

export type IceServerConfig = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export type ClientMessage =
  | { type: 'enter_code'; code: string }
  | { type: 'regenerate' }
  | { type: 'ecdh_public'; publicKey: string }
  | { type: 'confirm' }
  | { type: 'decline' }
  | { type: 'signal'; payload: SignalPayload }
  | { type: 'hangup' };

export type IceCandidateInit = {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

export type SignalPayload =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: IceCandidateInit | null };

export type ServerMessage =
  | { type: 'assigned'; code: string; expiresAt: number; ttlMs: number; sessionId: string }
  | { type: 'waiting'; partnerCode: string }
  | { type: 'matched'; handshakeId: string; role: 'offerer' | 'answerer' }
  | { type: 'partner_ecdh'; publicKey: string }
  | { type: 'partner_confirmed' }
  | { type: 'call_ready' }
  | { type: 'partner_declined' }
  | { type: 'partner_disconnected' }
  | { type: 'expired' }
  | { type: 'signal'; payload: SignalPayload }
  | { type: 'error'; reason: string; retryAfterMs?: number }
  | { type: 'pong' };

export type EnterCodeFailure =
  | 'invalid'
  | 'expired'
  | 'self'
  | 'busy'
  | 'not_found'
  | 'rate_limited'
  | 'no_session';
