import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // O dotenv não sobrescreve variáveis já definidas: os testes ficam determinísticos mesmo com um .env local.
    env: {
      TZ: 'America/Recife',
      LOG_LEVEL: 'error',
    },
  },
});
