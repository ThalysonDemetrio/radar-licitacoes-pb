import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config/env';
import { EXCLUDE_KEYWORDS, INCLUDE_KEYWORDS } from '../config/keywords';
import type { ContratacaoRepository } from '../repositories/contratacao.repository';
import { EditalAnalyzerService } from '../services/edital-analyzer.service';
import { PncpClient } from '../services/pncp-client';
import type { ScannerService } from '../services/scanner.service';
import type { TelegramService } from '../services/telegram.service';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';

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

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);

    try {
      if (method === 'GET' && url.pathname === '/') {
        const html = fs.readFileSync(dashboardPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/status') {
        sendJson(res, 200, {
          telegramConfigured: telegram.isConfigured(),
          uf: config.PNCP_UF,
          modalidades: config.PNCP_MODALIDADES,
          cronSchedules: config.CRON_SCHEDULES,
          isScanning: scanner.isScanning(),
          progress: scanner.getProgress(),
          summaryStats: repository.getSummaryStats(),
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
        const items = repository.listContratacoes({
          search,
          modalidade: modalidade && Number.isInteger(modalidade) ? modalidade : undefined,
          porte,
        });
        sendJson(res, 200, { items, total: items.length });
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
        const items = repository.listScanHistory(25);
        sendJson(res, 200, { items });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/scan') {
        const alreadyRunning = scanner.isScanning();
        if (!alreadyRunning) {
          void scanner.run().catch((error: unknown) => {
            logger.error('Erro na varredura disparada pelo painel', {
              reason: describeError(error),
            });
          });
        }
        sendJson(res, alreadyRunning ? 200 : 202, {
          started: !alreadyRunning,
          alreadyRunning,
          message: alreadyRunning
            ? 'Já existe uma varredura em andamento.'
            : 'Varredura iniciada em segundo plano.',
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
