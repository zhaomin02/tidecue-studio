import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { port: 1420, strictPort: true },
  build: { rollupOptions: { input: { desk: 'index.html', stage: 'stage.html' } } },
});
