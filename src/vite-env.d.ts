/// <reference types="vite/client" />

interface RTCRtpSender {
  transform?: RTCRtpScriptTransform | null;
  createEncodedStreams?: () => {
    readable: ReadableStream;
    writable: WritableStream;
  };
}

interface RTCRtpReceiver {
  transform?: RTCRtpScriptTransform | null;
  createEncodedStreams?: () => {
    readable: ReadableStream;
    writable: WritableStream;
  };
}

declare class RTCRtpScriptTransform {
  constructor(worker: Worker, options?: unknown, transfer?: Transferable[]);
}
