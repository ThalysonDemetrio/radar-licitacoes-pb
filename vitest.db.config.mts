import { defineConfig } from 'vitest/config';

// Mesmo comportamento do `npm run db:migrate`: o DATABASE_URL pode vir do .env.
try {
  process.loadEnvFile();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}

// Testes de integração com Postgres (npm run test:db). Exigem DATABASE_URL (ambiente ou .env); o `npm test` não os inclui.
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
