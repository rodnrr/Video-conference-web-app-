import type { ClientMessage, ServerMessage } from '../../shared/protocol';

export class SignalingClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<(msg: ServerMessage) => void>();
  private openListeners = new Set<() => void>();
  private closeListeners = new Set<() => void>();

  connect(): void {
    this.disconnect();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${proto}://${location.host}/ws`);
    this.socket = socket;
    socket.addEventListener('open', () => {
      for (const listener of this.openListeners) listener();
    });
    socket.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerMessage;
        for (const listener of this.listeners) listener(msg);
      } catch {
        /* ignore malformed frames */
      }
    });
    socket.addEventListener('close', () => {
      for (const listener of this.closeListeners) listener();
    });
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  onMessage(listener: (msg: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onOpen(listener: () => void): () => void {
    this.openListeners.add(listener);
    return () => this.openListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  disconnect(): void {
    this.socket?.close();
    this.socket = null;
  }
}
