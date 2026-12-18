import { defineConfig } from 'vitest/config';

// Multi-page static site: each HTML file is its own entry point.
// Paths are relative to the project root (where you run `npm run dev`).
export default defineConfig({
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: 'index.html',
        test: 'test.html',
        collect: 'collect.html',
        train: 'train.html',
        eval: 'eval.html',
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
