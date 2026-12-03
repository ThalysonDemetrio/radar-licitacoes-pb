import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config/env';
import { EXCLUDE_KEYWORDS, INCLUDE_KEYWORDS } from '../config/keywords';
import { BRAZILIAN_UFS, normalizeUf, parseUfList } from '../config/ufs';
import type { ContratacaoRepository, ContratacaoSort } from '../repositories/contratacao.repository';
import { EditalAnalyzerService } from '../services/edital-analyzer.service';
import { PncpClient } from '../services/pncp-client';
import type { ScannerService } from '../services/scanner.service';
import type { TelegramService } from '../services/telegram.service';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';
import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  normalizeBaseUrl,
} from '../utils/site-meta';

function buildAllowedOrigins(port: number): Set<string> {
  const origins = new Set<string>([
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]);
  const extra = config.CORS_ALLOWED_ORIGINS
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const origin of extra) {
    origins.add(origin);
  }
  return origins;
}

function applySecurityAndCorsHeaders(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  allowedOrigins: Set<string>,
): boolean {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!requestOrigin) return true;

  if (allowedOrigins.has(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return true;
  }

  return false;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        reject(new Error('Corpo da requisição excede 64 KB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('JSON inválido no corpo da requisição'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Testa se uma porta TCP está livre em localhost/0.0.0.0 antes de iniciar o servidor.
 */
export function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      resolve(false);
    });
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '0.0.0.0');
  });
}

/**
 * Encontra a primeira porta livre a partir da porta preferida.
 */
export async function findAvailablePort(preferredPort: number, maxAttempts = 20): Promise<number> {
  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const candidate = preferredPort + offset;
    if (candidate > 65535) break;
    const free = await isPortAvailable(candidate);
    if (free) {
      return candidate;
    }
    logger.warn('Porta ocupada; verificando próxima porta disponível', { port: candidate });
  }
  throw new Error(`Nenhuma porta livre encontrada a partir de ${preferredPort}`);
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function resolveDashboardPath(): string {
  const candidates = [
    path.resolve(__dirname, 'dashboard.html'),
    path.resolve(process.cwd(), 'src', 'web', 'dashboard.html'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Arquivo dashboard.html não encontrado. Procurado em: ${candidates.join(', ')}`);
}

export interface WebServerHandle {
  port: number;
  server: http.Server;
  close: () => Promise<void>;
}

/**
 * Sobe o servidor HTTP do painel de acompanhamento, verificando a porta antes de abrir.
 */
export async function startWebServer(
  repository: ContratacaoRepository,
  scanner: ScannerService,
  telegram: TelegramService,
  preferredPort: number = config.PORT,
  editalAnalyzer: EditalAnalyzerService = new EditalAnalyzerService(new PncpClient()),
): Promise<WebServerHandle> {
  const port = await findAvailablePort(preferredPort);
  const dashboardPath = resolveDashboardPath();
  const allowedOrigins = buildAllowedOrigins(port);
  const repoUrl = normalizeBaseUrl(config.GITHUB_REPO_URL);
  const actionsUrl = `${repoUrl}/actions/workflows/radar.yml`;
  const authorLinkedInUrl = config.AUTHOR_LINKEDIN_URL.trim() || null;

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const originAllowed = applySecurityAndCorsHeaders(req, res, allowedOrigins);

    try {
      if (method === 'OPTIONS') {
        res.writeHead(originAllowed ? 204 : 403);
        res.end();
        return;
      }

      if (method === 'GET' && url.pathname === '/') {
        const html = fs.readFileSync(dashboardPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (method === 'GET' && url.pathname === '/robots.txt') {
        const localBase = `http://localhost:${port}`;
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(buildRobotsTxt(localBase));
        return;
      }

      if (method === 'GET' && url.pathname === '/sitemap.xml') {
        const localBase = `http://localhost:${port}`;
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(buildSitemapXml(localBase, new Date().toISOString()));
        return;
      }

      if (method === 'GET' && url.pathname === '/llms.txt') {
        const stats = repository.getSummaryStats();
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(
          buildLlmsTxt({
            siteUrl: `http://localhost:${port}`,
            repoUrl,
            actionsUrl,
            totalOportunidades: stats.totalOportunidades,
            totalExclusivaMeEpp: stats.totalExclusivaMeEpp,
            generatedAt: new Date().toISOString(),
          }),
        );
        return;
      }

      if (method === 'GET' && url.pathname === '/api/status') {
        const ufParam = url.searchParams.get('uf')?.trim() ?? '';
        const selectedUf = ufParam ? normalizeUf(ufParam) : null;
        if (ufParam && !selectedUf) {
          sendJson(res, 400, { error: `UF inválida: ${ufParam}` });
          return;
        }

        const countsByUf = repository.getCountsByUf();

        sendJson(res, 200, {
          repoUrl,
          actionsUrl,
          authorLinkedInUrl,
          telegramConfigured: telegram.isConfigured(),
          uf: selectedUf ?? config.PNCP_UF,
          selectedUf,
          ufs: config.PNCP_UFS,
          availableUfs: BRAZILIAN_UFS,
          countsByUf,
          retention: {
            expiredDays: config.RETENTION_EXPIRED_DAYS,
            maxAgeDays: config.RETENTION_MAX_AGE_DAYS,
            historyDays: config.RETENTION_HISTORY_DAYS,
            historyMaxRows: config.RETENTION_HISTORY_MAX_ROWS,
          },
          scanLimits: {
            maxPagesPerModality: config.SCAN_MAX_PAGES_PER_MODALITY,
            maxPdfAnalysesPerRun: config.SCAN_MAX_PDF_ANALYSES_PER_RUN,
          },
          modalidades: config.PNCP_MODALIDADES,
          cronSchedules: config.CRON_SCHEDULES,
          isScanning: scanner.isScanning(),
          progress: scanner.getProgress(),
          summaryStats: repository.getSummaryStats(selectedUf ?? undefined),
          keywords: {
            include: INCLUDE_KEYWORDS,
            exclude: EXCLUDE_KEYWORDS,
          },
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/contratacoes') {
        const search = url.searchParams.get('q') ?? undefined;
        const modalidadeParam = url.searchParams.get('modalidade');
        const modalidade = modalidadeParam ? Number(modalidadeParam) : undefined;
        const porte = url.searchParams.get('porte') ?? undefined;
        const ufParam = url.searchParams.get('uf')?.trim() ?? '';
        let ufFilter: string | undefined;
        if (ufParam) {
          try {
            ufFilter = parseUfList(ufParam).join(',');
          } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : 'UF inválida' });
            return;
          }
        }

        const sortParam = url.searchParams.get('sort') ?? 'recentes';
        const validSorts = new Set<ContratacaoSort>([
          'recentes',
          'encerramento',
          'maior_valor',
          'menor_valor',
        ]);
        const sort: ContratacaoSort = validSorts.has(sortParam as ContratacaoSort)
          ? (sortParam as ContratacaoSort)
          : 'recentes';

        const pageParam = Number(url.searchParams.get('page') ?? '1');
        const pageSizeParam = Number(url.searchParams.get('pageSize') ?? '20');
        const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.trunc(pageParam) : 1;
        const pageSize =
          Number.isFinite(pageSizeParam) && pageSizeParam >= 1
            ? Math.min(Math.trunc(pageSizeParam), 100)
            : 20;

        const result = repository.listContratacoesPaginated({
          search,
          modalidade: modalidade && Number.isInteger(modalidade) ? modalidade : undefined,
          porte,
          uf: ufFilter,
          sort,
          page,
          pageSize,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/contratacoes/reanalisar') {
        const body = await readJsonBody(req);
        const numeroControlePNCP =
          typeof body.numeroControlePNCP === 'string' ? body.numeroControlePNCP.trim() : '';
        if (!numeroControlePNCP) {
          sendJson(res, 400, { error: 'Informe numeroControlePNCP' });
          return;
        }

        const existing = repository.getById(numeroControlePNCP);
        if (!existing) {
          sendJson(res, 404, { error: 'Contratação não encontrada' });
          return;
        }

        const detalhes = await editalAnalyzer.analyze({
          numeroControlePNCP: existing.numeroControlePNCP,
          linkPncp: existing.linkPncp,
          objetoCompra: existing.objeto,
        });
        if (!detalhes) {
          sendJson(res, 422, { error: 'Não foi possível identificar a compra no PNCP para reanalisar' });
          return;
        }

        repository.updateDetalhesEdital(existing.numeroControlePNCP, detalhes);
        const updated = repository.getById(existing.numeroControlePNCP);
        sendJson(res, 200, { ok: true, item: updated });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/historico') {
        const ufParam = url.searchParams.get('uf')?.trim() ?? '';
        const selectedUf = ufParam ? normalizeUf(ufParam) : null;
        if (ufParam && !selectedUf) {
          sendJson(res, 400, { error: `UF inválida: ${ufParam}` });
          return;
        }
        const items = repository.listScanHistory(25, selectedUf ?? undefined);
        sendJson(res, 200, { items });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/scan') {
        const body = await readJsonBody(req);
        let targetUfs: string[] | undefined;

        if (Array.isArray(body.ufs)) {
          const rawList = body.ufs.map((v) => String(v)).filter((v) => v.trim().length > 0);
          if (rawList.length > 0) {
            try {
              targetUfs = parseUfList(rawList);
            } catch (error) {
              sendJson(res, 400, { error: error instanceof Error ? error.message : 'UFs inválidas' });
              return;
            }
          }
        } else if (typeof body.ufs === 'string' && body.ufs.trim()) {
          try {
            targetUfs = parseUfList(body.ufs);
          } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : 'UFs inválidas' });
            return;
          }
        } else if (typeof body.uf === 'string' && body.uf.trim()) {
          try {
            targetUfs = parseUfList(body.uf);
          } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : 'UF inválida' });
            return;
          }
        }

        const result = scanner.enqueue(targetUfs);
        sendJson(res, result.started || result.queued ? 202 : 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/scan/cancel') {
        const cancelled = scanner.cancel();
        sendJson(res, 200, {
          ok: true,
          cancelled,
          message: cancelled ? 'Varredura cancelada.' : 'Nenhuma varredura em andamento.',
        });
        return;
      }

      sendJson(res, 404, { error: 'Rota não encontrada' });
    } catch (error) {
      logger.error('Erro ao processar requisição HTTP', {
        path: url.pathname,
        reason: describeError(error),
      });
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
  };

  // Erros fora do try do handler (ex.: URL malformada em new URL) não podem virar rejeição sem tratamento.
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error: unknown) => {
      logger.error('Erro ao processar requisição HTTP', {
        path: req.url,
        reason: describeError(error),
      });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  logger.info('Painel web disponível', { url: `http://localhost:${port}`, port });

  return {
    port,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
