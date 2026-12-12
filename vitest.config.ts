import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts, whose `root` points at the client.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
