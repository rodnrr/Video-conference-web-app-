/// <reference lib="webworker" />

import { FrameCryptor, wipeBuffer } from '../../shared/frames';

type TransformEvent = Event & {
  transformer: {
    readable: ReadableStream;
    writable: WritableStream;
    options: { operation: 'encrypt' | 'decrypt' };
  };
};

type EncodedFrame = {
  data: ArrayBuffer;
};

const cryptor = new FrameCryptor();
let ready = Promise.resolve();

self.onmessage = (event: MessageEvent<{ type: string; sendKey?: ArrayBuffer; recvKey?: ArrayBuffer }>) => {
  if (event.data.type === 'keys' && event.data.sendKey && event.data.recvKey) {
    ready = cryptor.setKeys({ sendKeyRaw: event.data.sendKey, recvKeyRaw: event.data.recvKey }).then(() => {
      wipeBuffer(event.data.sendKey);
      wipeBuffer(event.data.recvKey);
    });
  }
  if (event.data.type === 'wipe') {
    cryptor.wipe();
  }
};

(self as unknown as { onrtctransform: ((event: TransformEvent) => void) | null }).onrtctransform = (
  event,
) => {
  const operation = event.transformer.options.operation;
  const transform = new TransformStream<EncodedFrame, EncodedFrame>({
    async transform(frame, controller) {
      try {
        await ready;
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
        // Drop frames that cannot be processed rather than leaking plaintext.
      }
    },
  });

  event.transformer.readable.pipeThrough(transform).pipeTo(event.transformer.writable).catch(() => {
    /* connection closed */
  });
};
