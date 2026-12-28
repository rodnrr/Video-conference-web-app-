import type { IncomingMessage } from 'node:http';

export {
  isAllowedOrigin,
  parseAllowedOrigins,
  securityHeaders,
  type SecurityHeaderOptions,
} from '../shared/httpSecurity.js';

export function clientIp(
  req: IncomingMessage,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0]!.trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function shouldTrustProxy(): boolean {
  if (process.env.TRUST_PROXY === '1') return true;
  if (process.env.TRUST_PROXY === '0') return false;
  return process.env.NODE_ENV === 'production';
}
