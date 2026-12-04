import { defineConfig } from 'vitest/config';

// Testes de integração com Postgres (npm run test:db). Exigem DATABASE_URL; o `npm test` não os inclui.
export default defineConfig({
  test: {
    include: ['tests/db/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      TZ: 'America/Recife',
      LOG_LEVEL: 'error',
    },
  },
});
