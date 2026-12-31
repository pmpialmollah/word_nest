import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const ttsProxy = {
  '/api/tts': {
    target: 'http://127.0.0.1:8000',
    changeOrigin: true
  }
};

export default defineConfig({
  server: { proxy: ttsProxy },
  preview: { proxy: ttsProxy },
  build: {
    rollupOptions: {
      input: {
        home: resolve(__dirname, 'home.html'),
        index: resolve(__dirname, 'index.html'),
        notes: resolve(__dirname, 'notes.html'),
        settings: resolve(__dirname, 'settings.html')
      }
    }
  }
});
