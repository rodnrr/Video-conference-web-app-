import { FrameCryptor, wipeBuffer, type FrameKeys } from '../../shared/frames';

export type E2eeMode = 'e2ee' | 'dtls';

export function supportsScriptTransform(): boolean {
  return typeof RTCRtpScriptTransform !== 'undefined' && 'transform' in RTCRtpSender.prototype;
}

export function supportsEncodedStreams(): boolean {
  return typeof RTCRtpSender !== 'undefined' && 'createEncodedStreams' in RTCRtpSender.prototype;
}

export function detectE2eeSupport(): boolean {
  return supportsScriptTransform() || supportsEncodedStreams();
}

export function needsEncodedInsertableStreams(): boolean {
  return supportsEncodedStreams();
}

export class E2eeSession {
  readonly mode: E2eeMode;
  private worker: Worker | null = null;
  private keys: FrameKeys;
  private cryptor: FrameCryptor | null = null;
  private cryptorReady: Promise<void> | null = null;

  constructor(keys: FrameKeys) {
    this.keys = {
      sendKeyRaw: keys.sendKeyRaw.slice(0),
      recvKeyRaw: keys.recvKeyRaw.slice(0),
    };
    this.mode = detectE2eeSupport() ? 'e2ee' : 'dtls';
    if (supportsScriptTransform() && !supportsEncodedStreams()) {
      this.worker = new Worker(new URL('../workers/e2ee.worker.ts', import.meta.url), { type: 'module' });
      this.worker.postMessage(
        { type: 'keys', sendKey: this.keys.sendKeyRaw, recvKey: this.keys.recvKeyRaw },
        [this.keys.sendKeyRaw.slice(0), this.keys.recvKeyRaw.slice(0)],
      );
    } else if (this.mode === 'e2ee') {
      this.cryptor = new FrameCryptor();
      this.cryptorReady = this.cryptor.setKeys(this.keys);
    }
  }

  attachSender(sender: RTCRtpSender): void {
    if (this.mode !== 'e2ee') return;
    try {
      if (supportsEncodedStreams()) {
        this.attachEncodedStreams(sender, 'encrypt');
        return;
      }
      if (this.worker && supportsScriptTransform()) {
        sender.transform = new RTCRtpScriptTransform(this.worker, { operation: 'encrypt' });
      }
    } catch {
      if (this.worker && supportsScriptTransform()) {
        sender.transform = new RTCRtpScriptTransform(this.worker, { operation: 'encrypt' });
      }
    }
  }

  attachReceiver(receiver: RTCRtpReceiver): void {
    if (this.mode !== 'e2ee') return;
    try {
      if (supportsEncodedStreams()) {
        this.attachEncodedStreams(receiver, 'decrypt');
        return;
      }
      if (this.worker && supportsScriptTransform()) {
        receiver.transform = new RTCRtpScriptTransform(this.worker, { operation: 'decrypt' });
      }
    } catch {
      if (this.worker && supportsScriptTransform()) {
        receiver.transform = new RTCRtpScriptTransform(this.worker, { operation: 'decrypt' });
      }
    }
  }

  close(): void {
    this.worker?.postMessage({ type: 'wipe' });
    this.worker?.terminate();
    this.worker = null;
    this.cryptor?.wipe();
    this.cryptor = null;
    wipeBuffer(this.keys.sendKeyRaw);
    wipeBuffer(this.keys.recvKeyRaw);
  }

  private attachEncodedStreams(
    endpoint: RTCRtpSender | RTCRtpReceiver,
    operation: 'encrypt' | 'decrypt',
  ): void {
    if (!endpoint.createEncodedStreams || !this.cryptor) return;
    const streams = endpoint.createEncodedStreams();
    const cryptor = this.cryptor;
    const ready = this.cryptorReady ?? Promise.resolve();
    const transform = new TransformStream({
      async transform(frame: { data: ArrayBuffer }, controller) {
        await ready;
        try {
          if (operation === 'encrypt') {
            frame.data = await cryptor.encrypt(frame.data);
            controller.enqueue(frame);
          } else {
            const plain = await cryptor.decrypt(frame.data);
            if (!plain) return;
            frame.data = plain;
            controller.enqueue(frame);
          }
        } catch {
          /* drop */
        }
      },
    });
    streams.readable.pipeThrough(transform).pipeTo(streams.writable).catch(() => {
      /* closed */
    });
  }
}
