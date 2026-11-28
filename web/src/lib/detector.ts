// Face detection with MediaPipe's Face Landmarker, running inside the browser.
// The video never leaves the device: the engine and model are files served with the app.
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { Detection } from './faceTracker';

export interface Detector {
  /** Find the faces in the current video frame. `timeMs` must grow with every call. */
  detect(video: HTMLVideoElement, timeMs: number): Detection[];
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export async function createDetector(maxFaces = 4): Promise<Detector> {
  const at = (path: string) => new URL(path, document.baseURI).href;
  const files = await FilesetResolver.forVisionTasks(at('mediapipe'));
  const create = (delegate: 'GPU' | 'CPU') =>
    FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: at('models/face_landmarker.task'), delegate },
      runningMode: 'VIDEO',
      numFaces: maxFaces,
      outputFaceBlendshapes: true,
    });
  // The graphics chip is much faster; devices without a usable one fall back to the processor
  const landmarker = await create('GPU').catch(() => create('CPU'));

  return {
    detect(video, timeMs) {
      const result = landmarker.detectForVideo(video, timeMs);
      return result.faceLandmarks.map((points, i) => {
        let left = 1, top = 1, right = 0, bottom = 0;
        for (const p of points) {
          left = Math.min(left, p.x); right = Math.max(right, p.x);
          top = Math.min(top, p.y); bottom = Math.max(bottom, p.y);
        }
        left = clamp(left); top = clamp(top); right = clamp(right); bottom = clamp(bottom);
        const jaw = result.faceBlendshapes?.[i]?.categories.find((c) => c.categoryName === 'jawOpen');
        return { x: left, y: top, width: right - left, height: bottom - top, mouthOpen: jaw?.score ?? 0 };
      });
    },
  };
}
