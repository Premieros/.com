import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// Explicit isolated build; never use a cloud production .env file or the
// production public directory (which includes service workers and integrations).
export default defineConfig({
  base: '/',
  publicDir: false,
  envDir: path.resolve(__dirname, "src/local-hub"),
  envPrefix: "PREMIER_LOCAL_PREVIEW_",
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: {
    outDir: 'branch-hub/local-ui',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: path.resolve(__dirname, 'local-hub-preview.html') },
  },
});
