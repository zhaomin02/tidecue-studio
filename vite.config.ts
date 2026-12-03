import { defineConfig } from 'vite';

const nonFrontendDirectories = '**/{.build,.venv,output,release,src-tauri,原型}';

export default defineConfig({
  base: './',
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: [nonFrontendDirectories, `${nonFrontendDirectories}/**`] },
  },
  build: { rollupOptions: { input: { desk: 'index.html', stage: 'stage.html' } } },
});
