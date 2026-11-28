import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Keep a copy of the app on the device, so it can be installed and opened offline.
// Skipped while developing, where a kept copy would hide fresh changes.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('sw.js');
      const registration = await navigator.serviceWorker.ready;
      const loaded = performance.getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((url) => url.startsWith(location.origin));
      // The face engine and model are only fetched when captioning starts; keep them now,
      // so the first start also works without a connection
      const faceFiles = ['mediapipe/vision_wasm_internal.js', 'mediapipe/vision_wasm_internal.wasm',
        'models/face_landmarker.task'].map((path) => new URL(path, document.baseURI).href);
      registration.active?.postMessage({ type: 'cache', urls: [location.href, ...loaded, ...faceFiles] });
    } catch {
      // The app works without it, just not offline
    }
  });
}
