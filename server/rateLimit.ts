export type RateLimitConfig = {
  maxAttempts: number;
  maxFailures: number;
  windowMs: number;
};

type Bucket = {
  attempts: number[];
  failures: number[];
};

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly config: RateLimitConfig,
    private readonly now: () => number = () => Date.now(),
  ) {}

  check(key: string): { allowed: true } | { allowed: false; retryAfterMs: number } {
    const bucket = this.prune(key);
    if (bucket.attempts.length >= this.config.maxAttempts) {
      return { allowed: false, retryAfterMs: this.retryAfter(bucket.attempts) };
    }
    if (bucket.failures.length >= this.config.maxFailures) {
      return { allowed: false, retryAfterMs: this.retryAfter(bucket.failures) };
    }
    return { allowed: true };
  }

  recordAttempt(key: string): void {
    const bucket = this.prune(key);
    bucket.attempts.push(this.now());
  }

  recordFailure(key: string): void {
    const bucket = this.prune(key);
    bucket.failures.push(this.now());
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private prune(key: string): Bucket {
    const cutoff = this.now() - this.config.windowMs;
    const existing = this.buckets.get(key) ?? { attempts: [], failures: [] };
    existing.attempts = existing.attempts.filter((t) => t > cutoff);
    existing.failures = existing.failures.filter((t) => t > cutoff);
    this.buckets.set(key, existing);
    return existing;
  }

  private retryAfter(stamps: number[]): number {
    if (stamps.length === 0) return this.config.windowMs;
    const oldest = Math.min(...stamps);
    return Math.max(0, oldest + this.config.windowMs - this.now());
  }
}
