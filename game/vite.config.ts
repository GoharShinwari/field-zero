import { defineConfig } from 'vite';

export default defineConfig({
  base: '/field-zero/',
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          rendering: ['three'],
          physics: ['@dimforge/rapier3d-compat'],
        },
      },
    },
  },
});
