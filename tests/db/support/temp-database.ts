import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

export interface TempDatabase {
  url: string;
  drop: () => Promise<void>;
}

// Cada arquivo de teste ganha um banco próprio, criado a partir do DATABASE_URL e apagado no fim.
export async function createTempDatabase(): Promise<TempDatabase> {
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) {
    throw new Error(
      'npm run test:db exige DATABASE_URL apontando para um Postgres de teste (veja "Banco de dados (dev)" no README).',
    );
  }

  const name = `licita_test_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`);
  } catch (err) {
    await admin.end();
    throw err;
  }

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;

  return {
    url: url.toString(),
    drop: async () => {
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    },
  };
}
