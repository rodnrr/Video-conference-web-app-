import { outgoingVideoKind } from '../../shared/filterPolicy.js';
import type { FilterMode } from '../../shared/protocol';

type FaceBox = { x: number; y: number; w: number; h: number };

type FaceDetectorLike = {
  detectForVideo: (
    video: HTMLVideoElement,
    timestamp: number,
  ) => { detections: Array<{ boundingBox?: { originX: number; originY: number; width: number; height: number } }> };
  close: () => void;
};

export type DetectorStatus = 'idle' | 'loading' | 'ready' | 'fallback';

export class PrivacyPipeline {
  readonly canvas: HTMLCanvasElement;
  readonly video: HTMLVideoElement;
  filter: FilterMode = 'clear';
  detectorStatus: DetectorStatus = 'idle';
  facingMode: 'user' | 'environment' = 'user';
  cameraDenied = false;
  audioOnly = false;

  private rawStream: MediaStream | null = null;
  private canvasStream: MediaStream | null = null;
  private raf = 0;
  private running = false;
  private detector: FaceDetectorLike | null = null;
  private faces: FaceBox[] = [];
  private lastDetect = 0;
  private blurCanvas = document.createElement('canvas');
  private pixelCanvas = document.createElement('canvas');
  private listeners = new Set<() => void>();

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', 'true');
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    await this.openMedia(this.facingMode);
    this.running = true;
    this.loop();
    void this.initDetector();
  }

  async retryMedia(): Promise<void> {
    await this.openMedia(this.facingMode);
  }

  async setFacingMode(mode: 'user' | 'environment'): Promise<void> {
    this.facingMode = mode;
    await this.openMedia(mode);
  }

  async flipCamera(): Promise<void> {
    await this.setFacingMode(this.facingMode === 'user' ? 'environment' : 'user');
  }

  setFilter(filter: FilterMode): void {
    this.filter = filter;
    this.draw();
    this.emit();
  }

  getAudioTracks(): MediaStreamTrack[] {
    return this.rawStream?.getAudioTracks() ?? [];
  }

  getRawVideoTrack(): MediaStreamTrack | null {
    return this.rawStream?.getVideoTracks()[0] ?? null;
  }

  getOutgoingVideoTrack(): MediaStreamTrack | null {
    if (!this.getRawVideoTrack()) return null;
    if (outgoingVideoKind(this.filter) === 'raw') return this.getRawVideoTrack();
    this.draw();
    return this.ensureCanvasTrack();
  }

  getPreviewStream(): MediaStream {
    const stream = new MediaStream();
    const video = this.ensureCanvasTrack();
    if (video) stream.addTrack(video);
    return stream;
  }

  setMicEnabled(enabled: boolean): void {
    for (const track of this.getAudioTracks()) track.enabled = enabled;
  }

  setCameraEnabled(enabled: boolean): void {
    const track = this.getRawVideoTrack();
    if (track) track.enabled = enabled;
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.rawStream?.getTracks().forEach((t) => t.stop());
    this.canvasStream?.getTracks().forEach((t) => t.stop());
    this.rawStream = null;
    this.canvasStream = null;
    this.detector?.close();
    this.detector = null;
  }

  private async openMedia(facingMode: 'user' | 'environment'): Promise<void> {
    this.rawStream?.getVideoTracks().forEach((t) => t.stop());
    const audioTracks = this.rawStream?.getAudioTracks() ?? [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioTracks.length === 0,
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      const next = new MediaStream([
        ...audioTracks,
        ...stream.getAudioTracks().filter((t) => !audioTracks.includes(t)),
        ...stream.getVideoTracks(),
      ]);
      this.rawStream = next;
      this.video.srcObject = new MediaStream(next.getVideoTracks());
      await this.video.play().catch(() => undefined);
      this.cameraDenied = false;
      this.audioOnly = false;
    } catch {
      try {
        if (audioTracks.length === 0) {
          const audio = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          this.rawStream = audio;
        }
        this.cameraDenied = true;
        this.audioOnly = true;
        this.video.srcObject = null;
      } catch {
        this.cameraDenied = true;
        this.audioOnly = true;
        this.rawStream = new MediaStream();
      }
    }
    this.emit();
  }

  private async initDetector(): Promise<void> {
    this.detectorStatus = 'loading';
    this.emit();
    try {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const detector = await vision.FaceDetector.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: '/models/blaze_face_short_range.tflite',
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.5,
      }).catch(() =>
        vision.FaceDetector.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: '/models/blaze_face_short_range.tflite',
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.5,
        }),
      );
      this.detector = detector as unknown as FaceDetectorLike;
      this.detectorStatus = 'ready';
    } catch {
      this.detector = null;
      this.detectorStatus = 'fallback';
    }
    this.emit();
  }

  private loop = (): void => {
    if (!this.running) return;
    this.draw();
    this.raf = requestAnimationFrame(this.loop);
  };

  private draw(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    const vw = this.video.videoWidth || 1280;
    const vh = this.video.videoHeight || 720;
    if (this.canvas.width !== vw || this.canvas.height !== vh) {
      this.canvas.width = vw;
      this.canvas.height = vh;
    }

    if (!this.video.videoWidth) {
      ctx.fillStyle = '#0b0d12';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.fillStyle = '#93a0b5';
      ctx.font = '28px ui-sans-serif, system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(this.cameraDenied ? 'Camera unavailable — audio only' : 'Starting camera…', vw / 2, vh / 2);
      return;
    }

    if (this.filter === 'face') {
      this.detectFaces();
    }

    if (this.filter === 'clear') {
      ctx.filter = 'none';
      ctx.drawImage(this.video, 0, 0, vw, vh);
      return;
    }

    if (this.filter === 'full') {
      ctx.filter = 'blur(22px)';
      ctx.drawImage(this.video, 0, 0, vw, vh);
      ctx.filter = 'none';
      return;
    }

    if (this.filter === 'pixelate') {
      this.drawPixelate(ctx, vw, vh);
      return;
    }

    ctx.filter = 'none';
    ctx.drawImage(this.video, 0, 0, vw, vh);
    this.drawFaceBlur(ctx, vw, vh);
  }

  private detectFaces(): void {
    const now = performance.now();
    if (!this.detector || now - this.lastDetect < 50) return;
    this.lastDetect = now;
    try {
      const result = this.detector.detectForVideo(this.video, now);
      const next: FaceBox[] = [];
      for (const det of result.detections) {
        const box = det.boundingBox;
        if (!box) continue;
        next.push({
          x: box.originX,
          y: box.originY,
          w: box.width,
          h: box.height,
        });
      }
      this.faces = smoothBoxes(this.faces, next);
      if (this.detectorStatus !== 'ready') {
        this.detectorStatus = 'ready';
        this.emit();
      }
    } catch {
      this.detectorStatus = 'fallback';
      this.detector = null;
      this.emit();
    }
  }

  private drawFaceBlur(ctx: CanvasRenderingContext2D, vw: number, vh: number): void {
    const regions =
      this.detectorStatus === 'ready' && this.faces.length > 0
        ? this.faces.map(expandFace)
        : [centerOval(vw, vh)];

    this.blurCanvas.width = vw;
    this.blurCanvas.height = vh;
    const bctx = this.blurCanvas.getContext('2d');
    if (!bctx) return;
    bctx.filter = 'blur(20px)';
    bctx.drawImage(this.video, 0, 0, vw, vh);
    bctx.filter = 'none';

    for (const face of regions) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(face.x + face.w / 2, face.y + face.h / 2, face.w / 2, face.h / 2, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(this.blurCanvas, 0, 0);
      ctx.restore();
    }
  }

  private drawPixelate(ctx: CanvasRenderingContext2D, vw: number, vh: number): void {
    const scale = 0.045;
    const pw = Math.max(1, Math.round(vw * scale));
    const ph = Math.max(1, Math.round(vh * scale));
    this.pixelCanvas.width = pw;
    this.pixelCanvas.height = ph;
    const pctx = this.pixelCanvas.getContext('2d');
    if (!pctx) return;
    pctx.imageSmoothingEnabled = false;
    pctx.drawImage(this.video, 0, 0, pw, ph);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.pixelCanvas, 0, 0, pw, ph, 0, 0, vw, vh);
    ctx.imageSmoothingEnabled = true;
  }

  private ensureCanvasTrack(): MediaStreamTrack | null {
    if (!this.canvasStream) {
      this.canvasStream = this.canvas.captureStream(30);
    }
    return this.canvasStream.getVideoTracks()[0] ?? null;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function expandFace(face: FaceBox): FaceBox {
  const padX = face.w * 0.28;
  const padY = face.h * 0.38;
  return {
    x: face.x - padX,
    y: face.y - padY,
    w: face.w + padX * 2,
    h: face.h + padY * 2,
  };
}

function centerOval(vw: number, vh: number): FaceBox {
  const w = vw * 0.52;
  const h = vh * 0.7;
  return { x: (vw - w) / 2, y: vh * 0.08, w, h };
}

function smoothBoxes(prev: FaceBox[], next: FaceBox[]): FaceBox[] {
  if (next.length === 0) return [];
  if (prev.length === 0) return next;
  return next.map((box, i) => {
    const old = prev[i];
    if (!old) return box;
    const a = 0.45;
    return {
      x: old.x + (box.x - old.x) * a,
      y: old.y + (box.y - old.y) * a,
      w: old.w + (box.w - old.w) * a,
      h: old.h + (box.h - old.h) * a,
    };
  });
}
