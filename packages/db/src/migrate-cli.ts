import { runMigrations } from './migrate';

try {
  process.loadEnvFile();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error('DATABASE_URL não definida. Defina no .env ou no ambiente (veja "Banco de dados (dev)" no README).');
  process.exit(1);
}

runMigrations(databaseUrl).then(
  () => console.log('Migrations aplicadas.'),
  (err: unknown) => {
    console.error('Falha ao aplicar as migrations:', err);
    process.exitCode = 1;
  },
);
