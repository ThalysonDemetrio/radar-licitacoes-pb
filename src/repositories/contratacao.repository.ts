import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { config } from '../config/env';
import type { FilterService } from '../services/filter.service';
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

export interface SummaryStats {
  totalOportunidades: number;
  totalPregao: number;
  totalDispensa: number;
  valorTotalAcumulado: number;
  ultimaVarredura: ScanHistoryRecord | null;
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
];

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
        notificada_em        TEXT    NOT NULL DEFAULT (datetime('now'))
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

    this.existsStmt = this.db.prepare(
      'SELECT 1 FROM contratacoes_notificadas WHERE numero_controle_pncp = ? LIMIT 1',
    );

    this.upsertStmt = this.db.prepare(`
      INSERT INTO contratacoes_notificadas (
        numero_controle_pncp, modalidade, modalidade_nome, orgao, cnpj,
        municipio, uf, objeto, valor_estimado, data_encerramento,
        palavras_chave, link_pncp, link_origem, enviado_telegram
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(numero_controle_pncp) DO UPDATE SET
        modalidade_nome   = COALESCE(excluded.modalidade_nome, contratacoes_notificadas.modalidade_nome),
        orgao             = COALESCE(excluded.orgao, contratacoes_notificadas.orgao),
        cnpj              = COALESCE(excluded.cnpj, contratacoes_notificadas.cnpj),
        municipio         = COALESCE(excluded.municipio, contratacoes_notificadas.municipio),
        uf                = COALESCE(excluded.uf, contratacoes_notificadas.uf),
        valor_estimado    = COALESCE(excluded.valor_estimado, contratacoes_notificadas.valor_estimado),
        data_encerramento = COALESCE(excluded.data_encerramento, contratacoes_notificadas.data_encerramento),
        palavras_chave    = COALESCE(excluded.palavras_chave, contratacoes_notificadas.palavras_chave),
        link_pncp         = COALESCE(excluded.link_pncp, contratacoes_notificadas.link_pncp),
        link_origem       = COALESCE(excluded.link_origem, contratacoes_notificadas.link_origem),
        enviado_telegram  = MAX(contratacoes_notificadas.enviado_telegram, excluded.enviado_telegram)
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
    );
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

  listContratacoes(filters?: {
    search?: string;
    modalidade?: number;
    limit?: number;
  }): ContratacaoSalva[] {
    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (filters?.modalidade && Number.isInteger(filters.modalidade)) {
      conditions.push('modalidade = ?');
      args.push(filters.modalidade);
    }

    if (filters?.search && filters.search.trim()) {
      conditions.push(
        '(objeto LIKE ? OR COALESCE(orgao, "") LIKE ? OR COALESCE(municipio, "") LIKE ? OR COALESCE(palavras_chave, "") LIKE ?)',
      );
      const pattern = `%${filters.search.trim()}%`;
      args.push(pattern, pattern, pattern, pattern);
    }

    const limit = filters?.limit ?? 500;
    args.push(limit);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM contratacoes_notificadas ${where} ORDER BY datetime(notificada_em) DESC, rowid DESC LIMIT ?`,
      )
      .all(...args) as unknown as ContratacaoRow[];

    return rows.map((row) => ({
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
    }));
  }

  listScanHistory(limit = 20): ScanHistoryRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM historico_varreduras ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as ScanHistoryRow[];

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

  getSummaryStats(): SummaryStats {
    const agg = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN modalidade = 6 THEN 1 ELSE 0 END) AS pregoes,
           SUM(CASE WHEN modalidade = 8 THEN 1 ELSE 0 END) AS dispensas,
           COALESCE(SUM(COALESCE(valor_estimado, 0)), 0) AS valor_total
         FROM contratacoes_notificadas`,
      )
      .get() as unknown as {
      total: number;
      pregoes: number | null;
      dispensas: number | null;
      valor_total: number | null;
    };

    const history = this.listScanHistory(1);

    return {
      totalOportunidades: agg.total ?? 0,
      totalPregao: agg.pregoes ?? 0,
      totalDispensa: agg.dispensas ?? 0,
      valorTotalAcumulado: agg.valor_total ?? 0,
      ultimaVarredura: history[0] ?? null,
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
