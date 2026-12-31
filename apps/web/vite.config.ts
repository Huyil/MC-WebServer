import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: process.env.VITE_BASE || './',
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT || 5173),
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://127.0.0.1:3081',
      '/health': 'http://127.0.0.1:3081',
      '/assets': 'http://127.0.0.1:3081',
      '/ws': { target: 'ws://127.0.0.1:3081', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
  },
});
