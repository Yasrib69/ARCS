import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative paths, so the built app works from any folder (e.g. GitHub Pages)
  base: './',
  plugins: [react()],
  test: { environment: 'node' },
});
