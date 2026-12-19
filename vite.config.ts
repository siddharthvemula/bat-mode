import { defineConfig } from 'vitest/config';

// Multi-page static site: each HTML file is its own entry point.
// Paths are relative to the project root (where you run `npm run dev`).
export default defineConfig({
  // Fixed port: the desktop helper only accepts requests from exactly http://localhost:5173.
  server: { port: 5173, strictPort: true },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: 'index.html',
        try: 'try.html',
        mac: 'mac.html',
        how: 'how.html',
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
