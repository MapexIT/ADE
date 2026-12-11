import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
    testTimeout: 20_000,
    // Hooks dispose hosts with live fake-agent sessions; ending their process trees can take over 20 s on Windows CI.
    hookTimeout: 60_000,
    pool: 'forks',
  },
});
