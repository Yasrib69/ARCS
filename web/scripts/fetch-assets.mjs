// Puts the face tracking engine and model next to the app, so the app serves them itself
// and works offline once installed. Both folders are generated and not kept in git.
import { cpSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const wasmFrom = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmTo = join(root, 'public', 'mediapipe');
if (!existsSync(wasmFrom)) {
  console.error('MediaPipe is not installed yet: run "npm install" first.');
  process.exit(1);
}
cpSync(wasmFrom, wasmTo, { recursive: true });

const model = join(root, 'public', 'models', 'face_landmarker.task');
if (!existsSync(model)) {
  console.log('Downloading the face model (about 4 MB)...');
  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    console.error('Could not download the face model: HTTP ' + response.status);
    process.exit(1);
  }
  mkdirSync(dirname(model), { recursive: true });
  writeFileSync(model + '.part', Buffer.from(await response.arrayBuffer()));
  renameSync(model + '.part', model);
}
