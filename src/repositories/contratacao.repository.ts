import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { config } from '../config/env';
import type { FilterService } from '../services/filter.service';
import type { AceitacaoPorte, EditalDetalhes, PorteParticipacaoCodigo } from '../types/edital.types';
import { modalidadeLabel } from '../utils/format';

export interface ContratacaoRecord {
  numeroControlePNCP: string;
  modalidade: number;
  modalidadeNome?: string | null;
  orgao?: string | null;
  cnpj?: string | null;
  municipio?: string | null;
  uf?: string | null;
  objeto: string;
  valorEstimado?: number | null;
  dataEncerramento?: string | null;
  palavrasChave: string[];
  linkPncp?: string | null;
  linkOrigem?: string | null;
  enviadoTelegram: boolean;
  detalhesEdital?: EditalDetalhes | null;
}

export interface ContratacaoSalva {
  numeroControlePNCP: string;
  modalidade: number;
  modalidadeNome: string | null;
  orgao: string | null;
  cnpj: string | null;
  municipio: string | null;
  uf: string | null;
  objeto: string;
  valorEstimado: number | null;
  dataEncerramento: string | null;
  palavrasChave: string[];
  linkPncp: string | null;
  linkOrigem: string | null;
  enviadoTelegram: boolean;
  notificadaEm: string;
  porteCodigo: PorteParticipacaoCodigo | null;
  porteRotulo: string | null;
  exclusivoMeEpp: boolean;
  aceitaMei: AceitacaoPorte | null;
  detalhesEdital: EditalDetalhes | null;
  detalhesAtualizadoEm: string | null;
}

export interface ScanHistoryInput {
  iniciadaEm: string;
  concluidaEm: string;
  uf: string;
  modalidades: number[];
  analisadas: number;
  candidatas: number;
  novas: number;
  enviadas: number;
  erros: number;
  duracaoMs: number;
}

export interface ScanHistoryRecord extends ScanHistoryInput {
  id: number;
}

export type ContratacaoSort = 'recentes' | 'encerramento' | 'maior_valor' | 'menor_valor';

export interface ContratacaoPageResult {
  items: ContratacaoSalva[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type PruneStats = {
  contratacoesExpiradas: number;
  contratacoesAntigas: number;
  historicoRemovido: number;
};

export interface SummaryStats {
  totalOportunidades: number;
  totalPregao: number;
  totalDispensa: number;
  totalExclusivaMeEpp: number;
  totalCotaMeEpp: number;
  totalAnalisadasEdital: number;
  novasUltimas24h: number;
  novasUltimos7Dias: number;
  valorTotalAcumulado: number;
  ultimaVarredura: ScanHistoryRecord | null;
  countsByUf: Record<string, number>;
}

interface ContratacaoRow {
  numero_controle_pncp: string;
  modalidade: number;
  modalidade_nome: string | null;
  orgao: string | null;
  cnpj: string | null;
  municipio: string | null;
  uf: string | null;
  objeto: string;
  valor_estimado: number | null;
  data_encerramento: string | null;
  palavras_chave: string | null;
  link_pncp: string | null;
  link_origem: string | null;
  enviado_telegram: number;
  notificada_em: string;
  porte_codigo: string | null;
  porte_rotulo: string | null;
  exclusivo_me_epp: number | null;
  aceita_mei: string | null;
  detalhes_edital: string | null;
  detalhes_atualizado_em: string | null;
}

interface ScanHistoryRow {
  id: number;
  iniciada_em: string;
  concluida_em: string;
  uf: string;
  modalidades: string;
  analisadas: number;
  candidatas: number;
  novas: number;
  enviadas: number;
  erros: number;
  duracao_ms: number;
}

const EXTRA_COLUMNS: ReadonlyArray<{ name: string; definition: string }> = [
  { name: 'modalidade_nome', definition: 'TEXT' },
  { name: 'orgao', definition: 'TEXT' },
  { name: 'cnpj', definition: 'TEXT' },
  { name: 'municipio', definition: 'TEXT' },
  { name: 'uf', definition: 'TEXT' },
  { name: 'valor_estimado', definition: 'REAL' },
  { name: 'data_encerramento', definition: 'TEXT' },
  { name: 'palavras_chave', definition: 'TEXT' },
  { name: 'link_pncp', definition: 'TEXT' },
  { name: 'link_origem', definition: 'TEXT' },
  { name: 'enviado_telegram', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'porte_codigo', definition: 'TEXT' },
  { name: 'porte_rotulo', definition: 'TEXT' },
  { name: 'exclusivo_me_epp', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'aceita_mei', definition: 'TEXT' },
  { name: 'detalhes_edital', definition: 'TEXT' },
  { name: 'detalhes_atualizado_em', definition: 'TEXT' },
];

function parseJsonObject<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function parseJsonArray<T>(raw: string | null, fallback: T[]): T[] {
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean) as unknown as T[];
  }
}

/**
 * Persistência das contratações encontradas e do histórico de varreduras usando node:sqlite.
 */
export class ContratacaoRepository {
  private readonly db: DatabaseSync;
  private readonly existsStmt: StatementSync;
  private readonly upsertStmt: StatementSync;
  private readonly insertHistoryStmt: StatementSync;

  constructor(databasePath: string = config.DATABASE_PATH) {
    const dir = path.dirname(path.resolve(databasePath));
    fs.mkdirSync(dir, { recursive: true });

    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS contratacoes_notificadas (
        numero_controle_pncp TEXT PRIMARY KEY,
        modalidade           INTEGER NOT NULL,
        modalidade_nome      TEXT,
        orgao                TEXT,
        cnpj                 TEXT,
        municipio            TEXT,
        uf                   TEXT,
        objeto               TEXT    NOT NULL,
        valor_estimado       REAL,
        data_encerramento    TEXT,
        palavras_chave       TEXT,
        link_pncp            TEXT,
        link_origem          TEXT,
        enviado_telegram     INTEGER NOT NULL DEFAULT 0,
        notificada_em        TEXT    NOT NULL DEFAULT (datetime('now')),
        porte_codigo         TEXT,
        porte_rotulo         TEXT,
        exclusivo_me_epp     INTEGER NOT NULL DEFAULT 0,
        aceita_mei           TEXT,
        detalhes_edital      TEXT,
        detalhes_atualizado_em TEXT
      );

      CREATE TABLE IF NOT EXISTS historico_varreduras (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        iniciada_em   TEXT    NOT NULL,
        concluida_em  TEXT    NOT NULL,
        uf            TEXT    NOT NULL,
        modalidades   TEXT    NOT NULL,
        analisadas    INTEGER NOT NULL,
        candidatas    INTEGER NOT NULL,
        novas         INTEGER NOT NULL,
        enviadas      INTEGER NOT NULL,
        erros         INTEGER NOT NULL,
        duracao_ms    INTEGER NOT NULL
      );
    `);

    this.migrateColumns();
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_contratacoes_uf ON contratacoes_notificadas(uf);');

    this.existsStmt = this.db.prepare(
      'SELECT 1 FROM contratacoes_notificadas WHERE numero_controle_pncp = ? LIMIT 1',
    );

    this.upsertStmt = this.db.prepare(`
      INSERT INTO contratacoes_notificadas (
        numero_controle_pncp, modalidade, modalidade_nome, orgao, cnpj,
        municipio, uf, objeto, valor_estimado, data_encerramento,
        palavras_chave, link_pncp, link_origem, enviado_telegram,
        porte_codigo, porte_rotulo, exclusivo_me_epp, aceita_mei,
        detalhes_edital, detalhes_atualizado_em
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(numero_controle_pncp) DO UPDATE SET
        modalidade_nome        = COALESCE(excluded.modalidade_nome, contratacoes_notificadas.modalidade_nome),
        orgao                  = COALESCE(excluded.orgao, contratacoes_notificadas.orgao),
        cnpj                   = COALESCE(excluded.cnpj, contratacoes_notificadas.cnpj),
        municipio              = COALESCE(excluded.municipio, contratacoes_notificadas.municipio),
        uf                     = COALESCE(excluded.uf, contratacoes_notificadas.uf),
        valor_estimado         = COALESCE(excluded.valor_estimado, contratacoes_notificadas.valor_estimado),
        data_encerramento      = COALESCE(excluded.data_encerramento, contratacoes_notificadas.data_encerramento),
        palavras_chave         = COALESCE(excluded.palavras_chave, contratacoes_notificadas.palavras_chave),
        link_pncp              = COALESCE(excluded.link_pncp, contratacoes_notificadas.link_pncp),
        link_origem            = COALESCE(excluded.link_origem, contratacoes_notificadas.link_origem),
        enviado_telegram       = MAX(contratacoes_notificadas.enviado_telegram, excluded.enviado_telegram),
        porte_codigo           = COALESCE(excluded.porte_codigo, contratacoes_notificadas.porte_codigo),
        porte_rotulo           = COALESCE(excluded.porte_rotulo, contratacoes_notificadas.porte_rotulo),
        exclusivo_me_epp       = MAX(contratacoes_notificadas.exclusivo_me_epp, excluded.exclusivo_me_epp),
        aceita_mei             = COALESCE(excluded.aceita_mei, contratacoes_notificadas.aceita_mei),
        detalhes_edital        = COALESCE(excluded.detalhes_edital, contratacoes_notificadas.detalhes_edital),
        detalhes_atualizado_em = COALESCE(excluded.detalhes_atualizado_em, contratacoes_notificadas.detalhes_atualizado_em)
    `);

    this.insertHistoryStmt = this.db.prepare(`
      INSERT INTO historico_varreduras (
        iniciada_em, concluida_em, uf, modalidades, analisadas,
        candidatas, novas, enviadas, erros, duracao_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  private migrateColumns(): void {
    const existing = this.db
      .prepare('PRAGMA table_info(contratacoes_notificadas)')
      .all() as unknown as Array<{ name: string }>;
    const existingNames = new Set(existing.map((col) => col.name));

    for (const col of EXTRA_COLUMNS) {
      if (!existingNames.has(col.name)) {
        this.db.exec(`ALTER TABLE contratacoes_notificadas ADD COLUMN ${col.name} ${col.definition}`);
      }
    }
  }

  exists(numeroControlePNCP: string): boolean {
    return this.existsStmt.get(numeroControlePNCP) !== undefined;
  }

  isNotified(numeroControlePNCP: string): boolean {
    return this.exists(numeroControlePNCP);
  }

  saveContratacao(record: ContratacaoRecord): void {
    const detalhes = record.detalhesEdital ?? null;
    this.upsertStmt.run(
      record.numeroControlePNCP,
      record.modalidade,
      record.modalidadeNome ?? null,
      record.orgao ?? null,
      record.cnpj ?? null,
      record.municipio ?? null,
      record.uf ?? null,
      record.objeto,
      record.valorEstimado ?? null,
      record.dataEncerramento ?? null,
      JSON.stringify(record.palavrasChave),
      record.linkPncp ?? null,
      record.linkOrigem ?? null,
      record.enviadoTelegram ? 1 : 0,
      detalhes?.porte.codigo ?? null,
      detalhes?.porte.rotulo ?? null,
      detalhes?.porte.exclusivaMeEpp ? 1 : 0,
      detalhes?.porte.aceitaMei ?? null,
      detalhes ? JSON.stringify(detalhes) : null,
      detalhes?.analisadoEm ?? null,
    );
  }

  updateDetalhesEdital(numeroControlePNCP: string, detalhes: EditalDetalhes): void {
    this.db
      .prepare(
        `UPDATE contratacoes_notificadas
         SET porte_codigo = ?,
             porte_rotulo = ?,
             exclusivo_me_epp = ?,
             aceita_mei = ?,
             detalhes_edital = ?,
             detalhes_atualizado_em = ?
         WHERE numero_controle_pncp = ?`,
      )
      .run(
        detalhes.porte.codigo,
        detalhes.porte.rotulo,
        detalhes.porte.exclusivaMeEpp ? 1 : 0,
        detalhes.porte.aceitaMei,
        JSON.stringify(detalhes),
        detalhes.analisadoEm,
        numeroControlePNCP,
      );
  }

  private mapRow(row: ContratacaoRow): ContratacaoSalva {
    return {
      numeroControlePNCP: row.numero_controle_pncp,
      modalidade: row.modalidade,
      modalidadeNome: row.modalidade_nome,
      orgao: row.orgao,
      cnpj: row.cnpj,
      municipio: row.municipio,
      uf: row.uf,
      objeto: row.objeto,
      valorEstimado: row.valor_estimado,
      dataEncerramento: row.data_encerramento,
      palavrasChave: parseJsonArray<string>(row.palavras_chave, []),
      linkPncp: row.link_pncp,
      linkOrigem: row.link_origem,
      enviadoTelegram: row.enviado_telegram === 1,
      notificadaEm: row.notificada_em,
      porteCodigo: (row.porte_codigo as PorteParticipacaoCodigo | null) ?? null,
      porteRotulo: row.porte_rotulo ?? null,
      exclusivoMeEpp: row.exclusivo_me_epp === 1,
      aceitaMei: (row.aceita_mei as AceitacaoPorte | null) ?? null,
      detalhesEdital: parseJsonObject<EditalDetalhes>(row.detalhes_edital),
      detalhesAtualizadoEm: row.detalhes_atualizado_em ?? null,
    };
  }

  getById(numeroControlePNCP: string): ContratacaoSalva | null {
    const row = this.db
      .prepare('SELECT * FROM contratacoes_notificadas WHERE numero_controle_pncp = ? LIMIT 1')
      .get(numeroControlePNCP) as unknown as ContratacaoRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  listForEnrichment(forceAll = false, limit?: number): ContratacaoSalva[] {
    const where = forceAll ? '' : 'WHERE detalhes_edital IS NULL';
    const orderBy =
      "ORDER BY CASE WHEN data_encerramento IS NULL OR TRIM(data_encerramento) = '' THEN 1 ELSE 0 END ASC, datetime(replace(substr(data_encerramento, 1, 19), 'T', ' ')) ASC, COALESCE(valor_estimado, 0) DESC, rowid DESC";
    const rows =
      limit && limit > 0
        ? (this.db
            .prepare(`SELECT * FROM contratacoes_notificadas ${where} ${orderBy} LIMIT ?`)
            .all(limit) as unknown as ContratacaoRow[])
        : (this.db
            .prepare(`SELECT * FROM contratacoes_notificadas ${where} ${orderBy}`)
            .all() as unknown as ContratacaoRow[]);
    return rows.map((row) => this.mapRow(row));
  }

  markNotified(record: { numeroControlePNCP: string; modalidade: number; objeto: string }): void {
    this.saveContratacao({
      numeroControlePNCP: record.numeroControlePNCP,
      modalidade: record.modalidade,
      objeto: record.objeto,
      palavrasChave: [],
      enviadoTelegram: true,
    });
  }

  saveScanHistory(entry: ScanHistoryInput): void {
    this.insertHistoryStmt.run(
      entry.iniciadaEm,
      entry.concluidaEm,
      entry.uf,
      JSON.stringify(entry.modalidades),
      entry.analisadas,
      entry.candidatas,
      entry.novas,
      entry.enviadas,
      entry.erros,
      entry.duracaoMs,
    );
  }

  pruneStaleData(options?: {
    expiredDays?: number;
    maxAgeDays?: number;
    historyDays?: number;
    historyMaxRows?: number;
  }): PruneStats {
    const expiredDays = Math.max(0, options?.expiredDays ?? config.RETENTION_EXPIRED_DAYS);
    const maxAgeDays = Math.max(1, options?.maxAgeDays ?? config.RETENTION_MAX_AGE_DAYS);
    const historyDays = Math.max(1, options?.historyDays ?? config.RETENTION_HISTORY_DAYS);
    const historyMaxRows = Math.max(5, options?.historyMaxRows ?? config.RETENTION_HISTORY_MAX_ROWS);

    const nowMs = Date.now();
    const toSqlUtc = (ms: number): string =>
      new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

    const expiredCutoff = toSqlUtc(nowMs - expiredDays * 86_400_000);
    const maxAgeCutoff = toSqlUtc(nowMs - maxAgeDays * 86_400_000);
    const historyCutoff = toSqlUtc(nowMs - historyDays * 86_400_000);

    const resExpiradas = this.db
      .prepare(
        `DELETE FROM contratacoes_notificadas
         WHERE data_encerramento IS NOT NULL
           AND TRIM(data_encerramento) != ''
           AND datetime(replace(substr(data_encerramento, 1, 19), 'T', ' ')) < datetime(?)`,
      )
      .run(expiredCutoff);

    const resAntigas = this.db
      .prepare(
        `DELETE FROM contratacoes_notificadas
         WHERE (data_encerramento IS NULL OR TRIM(data_encerramento) = '')
           AND datetime(replace(substr(notificada_em, 1, 19), 'T', ' ')) < datetime(?)`,
      )
      .run(maxAgeCutoff);

    const resHistIdade = this.db
      .prepare(
        `DELETE FROM historico_varreduras
         WHERE datetime(replace(substr(iniciada_em, 1, 19), 'T', ' ')) < datetime(?)`,
      )
      .run(historyCutoff);

    const resHistExcesso = this.db
      .prepare(
        `DELETE FROM historico_varreduras
         WHERE id NOT IN (
           SELECT id FROM historico_varreduras ORDER BY id DESC LIMIT ?
         )`,
      )
      .run(historyMaxRows);

    const contratacoesExpiradas = Number(resExpiradas.changes ?? 0);
    const contratacoesAntigas = Number(resAntigas.changes ?? 0);
    const historicoRemovido =
      Number(resHistIdade.changes ?? 0) + Number(resHistExcesso.changes ?? 0);

    if (contratacoesExpiradas > 0 || contratacoesAntigas > 0 || historicoRemovido > 0) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Ignora caso não seja possível executar checkpoint.
      }
    }

    return {
      contratacoesExpiradas,
      contratacoesAntigas,
      historicoRemovido,
    };
  }

  getCountsByUf(): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT UPPER(TRIM(uf)) AS uf, COUNT(*) AS total
         FROM contratacoes_notificadas
         WHERE uf IS NOT NULL AND TRIM(uf) != ''
         GROUP BY UPPER(TRIM(uf))
         ORDER BY uf ASC`,
      )
      .all() as unknown as Array<{ uf: string; total: number }>;

    const counts: Record<string, number> = {};
    for (const row of rows) {
      if (row.uf) {
        counts[row.uf] = row.total;
      }
    }
    return counts;
  }

  private buildWhereClause(filters?: {
    search?: string;
    modalidade?: number;
    porte?: string;
    uf?: string;
  }): { where: string; args: Array<string | number> } {
    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (filters?.uf && filters.uf.trim()) {
      const ufTokens = filters.uf
        .split(/[,;\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z]{2}$/.test(s));

      if (ufTokens.length === 1) {
        conditions.push("UPPER(COALESCE(uf, '')) = ?");
        args.push(ufTokens[0]);
      } else if (ufTokens.length > 1) {
        const placeholders = ufTokens.map(() => '?').join(', ');
        conditions.push(`UPPER(COALESCE(uf, '')) IN (${placeholders})`);
        args.push(...ufTokens);
      }
    }

    if (filters?.modalidade && Number.isInteger(filters.modalidade)) {
      conditions.push('modalidade = ?');
      args.push(filters.modalidade);
    }

    if (filters?.porte) {
      if (filters.porte === 'exclusiva_me_epp') {
        conditions.push('exclusivo_me_epp = 1');
      } else if (filters.porte === 'exclusiva_mei') {
        conditions.push("porte_codigo = 'EXCLUSIVA_MEI'");
      } else if (filters.porte === 'cota_me_epp') {
        conditions.push("porte_codigo = 'COTA_RESERVADA_ME_EPP'");
      } else if (filters.porte === 'ampla') {
        conditions.push("porte_codigo IN ('AMPLA_CONCORRENCIA', 'AMPLA_COM_PREFERENCIA_ME_EPP')");
      } else if (filters.porte === 'aceita_mei') {
        conditions.push("aceita_mei = 'sim'");
      }
    }

    if (filters?.search && filters.search.trim()) {
      conditions.push(
        '(objeto LIKE ? OR COALESCE(orgao, "") LIKE ? OR COALESCE(municipio, "") LIKE ? OR COALESCE(uf, "") LIKE ? OR COALESCE(palavras_chave, "") LIKE ? OR COALESCE(porte_rotulo, "") LIKE ? OR COALESCE(detalhes_edital, "") LIKE ?)',
      );
      const pattern = `%${filters.search.trim()}%`;
      args.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return { where, args };
  }

  private resolveOrderBy(sort?: ContratacaoSort): string {
    switch (sort) {
      case 'encerramento':
        return "ORDER BY CASE WHEN data_encerramento IS NULL OR TRIM(data_encerramento) = '' THEN 1 ELSE 0 END ASC, datetime(replace(substr(data_encerramento, 1, 19), 'T', ' ')) ASC, rowid DESC";
      case 'maior_valor':
        return 'ORDER BY CASE WHEN valor_estimado IS NULL THEN 1 ELSE 0 END ASC, valor_estimado DESC, datetime(notificada_em) DESC, rowid DESC';
      case 'menor_valor':
        return 'ORDER BY CASE WHEN valor_estimado IS NULL THEN 1 ELSE 0 END ASC, valor_estimado ASC, datetime(notificada_em) DESC, rowid DESC';
      case 'recentes':
      default:
        return 'ORDER BY datetime(notificada_em) DESC, rowid DESC';
    }
  }

  listContratacoes(filters?: {
    search?: string;
    modalidade?: number;
    porte?: string;
    uf?: string;
    sort?: ContratacaoSort;
    limit?: number;
  }): ContratacaoSalva[] {
    const { where, args } = this.buildWhereClause(filters);
    const orderBy = this.resolveOrderBy(filters?.sort);
    const limit = filters?.limit ?? 500;
    const rows = this.db
      .prepare(`SELECT * FROM contratacoes_notificadas ${where} ${orderBy} LIMIT ?`)
      .all(...args, limit) as unknown as ContratacaoRow[];

    return rows.map((row) => this.mapRow(row));
  }

  listContratacoesPaginated(filters?: {
    search?: string;
    modalidade?: number;
    porte?: string;
    uf?: string;
    sort?: ContratacaoSort;
    page?: number;
    pageSize?: number;
  }): ContratacaoPageResult {
    const { where, args } = this.buildWhereClause(filters);
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM contratacoes_notificadas ${where}`)
      .get(...args) as unknown as { total: number };

    const total = Number(countRow?.total ?? 0);
    const pageSize = Math.min(Math.max(Math.trunc(filters?.pageSize ?? 20), 1), 100);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(Math.trunc(filters?.page ?? 1), 1), totalPages);
    const offset = (page - 1) * pageSize;
    const orderBy = this.resolveOrderBy(filters?.sort);

    const rows = this.db
      .prepare(`SELECT * FROM contratacoes_notificadas ${where} ${orderBy} LIMIT ? OFFSET ?`)
      .all(...args, pageSize, offset) as unknown as ContratacaoRow[];

    return {
      items: rows.map((row) => this.mapRow(row)),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  listScanHistory(limit = 20, uf?: string): ScanHistoryRecord[] {
    const normalizedUf = uf && uf.trim() ? uf.trim().toUpperCase() : null;
    const rows = normalizedUf
      ? (this.db
          .prepare('SELECT * FROM historico_varreduras WHERE UPPER(uf) = ? ORDER BY id DESC LIMIT ?')
          .all(normalizedUf, limit) as unknown as ScanHistoryRow[])
      : (this.db
          .prepare('SELECT * FROM historico_varreduras ORDER BY id DESC LIMIT ?')
          .all(limit) as unknown as ScanHistoryRow[]);

    return rows.map((row) => ({
      id: row.id,
      iniciadaEm: row.iniciada_em,
      concluidaEm: row.concluida_em,
      uf: row.uf,
      modalidades: parseJsonArray<number>(row.modalidades, []),
      analisadas: row.analisadas,
      candidatas: row.candidatas,
      novas: row.novas,
      enviadas: row.enviadas,
      erros: row.erros,
      duracaoMs: row.duracao_ms,
    }));
  }

  getSummaryStats(uf?: string): SummaryStats {
    const normalizedUf = uf && uf.trim() ? uf.trim().toUpperCase() : undefined;
    const whereClause = normalizedUf ? "WHERE UPPER(COALESCE(uf, '')) = ?" : '';
    const query = `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN modalidade = 6 THEN 1 ELSE 0 END) AS pregoes,
           SUM(CASE WHEN modalidade = 8 THEN 1 ELSE 0 END) AS dispensas,
           SUM(CASE WHEN exclusivo_me_epp = 1 THEN 1 ELSE 0 END) AS exclusivas_me_epp,
           SUM(CASE WHEN porte_codigo = 'COTA_RESERVADA_ME_EPP' THEN 1 ELSE 0 END) AS cotas_me_epp,
           SUM(CASE WHEN detalhes_edital IS NOT NULL THEN 1 ELSE 0 END) AS analisadas_edital,
           SUM(CASE WHEN datetime(notificada_em) >= datetime('now', '-1 day') THEN 1 ELSE 0 END) AS novas_24h,
           SUM(CASE WHEN datetime(notificada_em) >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS novas_7d,
           COALESCE(SUM(COALESCE(valor_estimado, 0)), 0) AS valor_total
         FROM contratacoes_notificadas ${whereClause}`;

    const stmt = this.db.prepare(query);
    const agg = (normalizedUf ? stmt.get(normalizedUf) : stmt.get()) as unknown as {
      total: number;
      pregoes: number | null;
      dispensas: number | null;
      exclusivas_me_epp: number | null;
      cotas_me_epp: number | null;
      analisadas_edital: number | null;
      novas_24h: number | null;
      novas_7d: number | null;
      valor_total: number | null;
    };

    const history = this.listScanHistory(1, normalizedUf);

    return {
      totalOportunidades: agg.total ?? 0,
      totalPregao: agg.pregoes ?? 0,
      totalDispensa: agg.dispensas ?? 0,
      totalExclusivaMeEpp: agg.exclusivas_me_epp ?? 0,
      totalCotaMeEpp: agg.cotas_me_epp ?? 0,
      totalAnalisadasEdital: agg.analisadas_edital ?? 0,
      novasUltimas24h: agg.novas_24h ?? 0,
      novasUltimos7Dias: agg.novas_7d ?? 0,
      valorTotalAcumulado: agg.valor_total ?? 0,
      ultimaVarredura: history[0] ?? null,
      countsByUf: this.getCountsByUf(),
    };
  }

  reconcileWithFilter(filter: FilterService): { removidas: number; atualizadas: number } {
    const rows = this.db
      .prepare(
        'SELECT numero_controle_pncp, modalidade, modalidade_nome, objeto, palavras_chave FROM contratacoes_notificadas',
      )
      .all() as unknown as Array<{
      numero_controle_pncp: string;
      modalidade: number;
      modalidade_nome: string | null;
      objeto: string;
      palavras_chave: string | null;
    }>;

    const deleteStmt = this.db.prepare(
      'DELETE FROM contratacoes_notificadas WHERE numero_controle_pncp = ?',
    );
    const updateStmt = this.db.prepare(
      'UPDATE contratacoes_notificadas SET modalidade_nome = ?, palavras_chave = ? WHERE numero_controle_pncp = ?',
    );

    let removidas = 0;
    let atualizadas = 0;

    for (const row of rows) {
      const resultado = filter.evaluate({
        numeroControlePNCP: row.numero_controle_pncp,
        anoCompra: 0,
        sequencialCompra: 0,
        objetoCompra: row.objeto,
        orgaoEntidade: {},
        unidadeOrgao: {},
      });

      if (!resultado.aprovado) {
        deleteStmt.run(row.numero_controle_pncp);
        removidas += 1;
        continue;
      }

      const novoNome = modalidadeLabel(row.modalidade, row.modalidade_nome);
      const novasPalavras = JSON.stringify(resultado.palavrasEncontradas);
      if (row.modalidade_nome !== novoNome || row.palavras_chave !== novasPalavras) {
        updateStmt.run(novoNome, novasPalavras, row.numero_controle_pncp);
        atualizadas += 1;
      }
    }

    return { removidas, atualizadas };
  }

  close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignora caso o banco já esteja fechado ou em modo somente leitura.
    }
    this.db.close();
  }
}
