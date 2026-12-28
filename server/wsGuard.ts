export type WsGuardConfig = {
  maxConnectionsPerIp: number;
  maxMessagesPerWindow: number;
  messageWindowMs: number;
};

export class WsGuard {
  private readonly connections = new Map<string, number>();
  private readonly messages = new Map<string, number[]>();

  constructor(
    private readonly config: WsGuardConfig,
    private readonly now: () => number = () => Date.now(),
  ) {}

  tryAcquire(ip: string): boolean {
    const current = this.connections.get(ip) ?? 0;
    if (current >= this.config.maxConnectionsPerIp) return false;
    this.connections.set(ip, current + 1);
    return true;
  }

  release(ip: string): void {
    const current = this.connections.get(ip) ?? 0;
    if (current <= 1) this.connections.delete(ip);
    else this.connections.set(ip, current - 1);
  }

  allowMessage(socketId: string): boolean {
    const cutoff = this.now() - this.config.messageWindowMs;
    const stamps = (this.messages.get(socketId) ?? []).filter((t) => t > cutoff);
    if (stamps.length >= this.config.maxMessagesPerWindow) {
      this.messages.set(socketId, stamps);
      return false;
    }
    stamps.push(this.now());
    this.messages.set(socketId, stamps);
    return true;
  }

  forget(socketId: string): void {
    this.messages.delete(socketId);
  }

  connectionCount(ip: string): number {
    return this.connections.get(ip) ?? 0;
  }

  snapshotMessages(): Array<[string, number[]]> {
    const cutoff = this.now() - this.config.messageWindowMs;
    for (const [id, stamps] of this.messages) {
      const live = stamps.filter((t) => t > cutoff);
      if (live.length === 0) this.messages.delete(id);
      else this.messages.set(id, live);
    }
    return [...this.messages.entries()].map(([id, stamps]) => [id, [...stamps]]);
  }

  restoreMessages(snapshot: Array<[string, number[]]>): void {
    this.messages.clear();
    for (const [id, stamps] of snapshot) {
      this.messages.set(id, [...stamps]);
    }
  }

  rebuildConnections(ips: string[]): void {
    this.connections.clear();
    for (const ip of ips) {
      this.connections.set(ip, (this.connections.get(ip) ?? 0) + 1);
    }
  }
}
