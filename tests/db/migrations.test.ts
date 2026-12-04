import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../packages/db/src/migrate';
import { createTempDatabase, type TempDatabase } from './support/temp-database';

describe('migrations do @licita/db', () => {
  let database: TempDatabase;
  let sql: postgres.Sql;

  beforeAll(async () => {
    database = await createTempDatabase();
    await runMigrations(database.url);
    sql = postgres(database.url, { max: 1 });
  });

  afterAll(async () => {
    await sql?.end();
    await database?.drop();
  });

  it('instala as extensões unaccent e pg_trgm', async () => {
    const rows = await sql<{ extname: string }[]>`
      SELECT extname FROM pg_extension WHERE extname IN ('unaccent', 'pg_trgm') ORDER BY extname`;
    expect(rows.map((r) => r.extname)).toEqual(['pg_trgm', 'unaccent']);
  });

  it('immutable_unaccent remove acentos', async () => {
    const [row] = await sql<{ valor: string }[]>`SELECT public.immutable_unaccent('Manutenção Elétrica') AS valor`;
    expect(row?.valor).toBe('Manutencao Eletrica');
  });

  it('immutable_unaccent é IMMUTABLE', async () => {
    const [row] = await sql<{ provolatile: string }[]>`
      SELECT provolatile FROM pg_proc WHERE oid = 'public.immutable_unaccent(text)'::regprocedure`;
    expect(row?.provolatile).toBe('i');
  });

  it('reaplicar as migrations não muda nada', async () => {
    const contar = async () => {
      const [row] = await sql<{ total: number }[]>`SELECT count(*)::int AS total FROM drizzle.__drizzle_migrations`;
      return row?.total;
    };
    const antes = await contar();

    await runMigrations(database.url);

    expect(antes).toBeGreaterThan(0);
    expect(await contar()).toBe(antes);
  });
});
