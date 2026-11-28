import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // Relative paths, so the built app works from any folder (e.g. GitHub Pages)
  base: './',
  // "npm run lan" serves over https with a self-made certificate: browsers only allow the
  // camera and microphone on https, except on localhost
  plugins: [react(), ...(mode === 'lan' ? [basicSsl()] : [])],
  test: { environment: 'node' },
}));
