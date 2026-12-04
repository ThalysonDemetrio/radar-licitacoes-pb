import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Os testes de banco exigem Postgres e rodam só no `npm run test:db`.
    exclude: [...configDefaults.exclude, 'tests/db/**'],
    environment: 'node',
    // O dotenv não sobrescreve variáveis já definidas: os testes ficam determinísticos mesmo com um .env local.
    env: {
      TZ: 'America/Recife',
      LOG_LEVEL: 'error',
    },
  },
});
