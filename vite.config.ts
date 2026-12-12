import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: path('./src/client'),
  publicDir: path('./public'),
  plugins: [vue()],
  build: {
    outDir: path('./dist/client'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        dashboard: path('./src/client/index.html'),
        settings: path('./src/client/settings/index.html'),
      },
    },
  },
});
