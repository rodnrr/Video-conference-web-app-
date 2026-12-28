export type RateLimitConfig = {
  maxAttempts: number;
  maxFailures: number;
  windowMs: number;
};

export type RateLimitBucket = {
  attempts: number[];
  failures: number[];
};

type Bucket = RateLimitBucket;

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

  snapshot(): Array<[string, RateLimitBucket]> {
    this.pruneAll();
    return [...this.buckets.entries()].map(([key, bucket]) => [
      key,
      { attempts: [...bucket.attempts], failures: [...bucket.failures] },
    ]);
  }

  restore(snapshot: Array<[string, RateLimitBucket]>): void {
    this.buckets.clear();
    for (const [key, bucket] of snapshot) {
      this.buckets.set(key, { attempts: [...bucket.attempts], failures: [...bucket.failures] });
    }
    this.pruneAll();
  }

  private prune(key: string): Bucket {
    const existing = this.buckets.get(key) ?? { attempts: [], failures: [] };
    this.pruneBucket(existing);
    this.buckets.set(key, existing);
    return existing;
  }

  private pruneAll(): void {
    for (const [key, bucket] of this.buckets) {
      this.pruneBucket(bucket);
      if (bucket.attempts.length === 0 && bucket.failures.length === 0) {
        this.buckets.delete(key);
      }
    }
  }

  private pruneBucket(bucket: Bucket): void {
    const cutoff = this.now() - this.config.windowMs;
    bucket.attempts = bucket.attempts.filter((t) => t > cutoff);
    bucket.failures = bucket.failures.filter((t) => t > cutoff);
  }

  private retryAfter(stamps: number[]): number {
    if (stamps.length === 0) return this.config.windowMs;
    const oldest = Math.min(...stamps);
    return Math.max(0, oldest + this.config.windowMs - this.now());
  }
}
