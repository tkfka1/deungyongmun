import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.DYM_API_PORT ?? '4748';
const target = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 4747,
    proxy: { '^/api/': { target, changeOrigin: false }, '^/fonts/': target, '/login': { target, changeOrigin: false } },
  },
});
