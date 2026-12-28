import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDest = join(root, 'public/mediapipe/wasm');
const modelDest = join(root, 'public/models/blaze_face_short_range.tflite');
const modelUrl =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

mkdirSync(join(root, 'public/models'), { recursive: true });
mkdirSync(wasmDest, { recursive: true });

if (existsSync(wasmSrc)) {
  cpSync(wasmSrc, wasmDest, { recursive: true });
  console.log('Copied MediaPipe WASM to public/mediapipe/wasm');
} else {
  console.warn('MediaPipe WASM not found yet; run npm install first.');
}

if (!existsSync(modelDest)) {
  try {
    const res = await fetch(modelUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(modelDest, buf);
    console.log(`Downloaded face detector model (${buf.length} bytes)`);
  } catch (err) {
    console.warn('Could not download face detector model; face blur will use the center-oval fallback.', err);
  }
} else {
  console.log('Face detector model already present');
}
