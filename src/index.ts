import { config } from './config/env';
import { scheduleScans } from './jobs/cron';
import { ContratacaoRepository } from './repositories/contratacao.repository';
import { FilterService } from './services/filter.service';
import { PncpClient } from './services/pncp-client';
import { ScannerService } from './services/scanner.service';
import { TelegramService } from './services/telegram.service';
import { logger } from './utils/logger';
import { describeError } from './utils/retry';
import { startWebServer } from './web/server';

/**
 * Entrypoint do serviço: sobe o painel web, o agendamento e cuida do encerramento gracioso.
 */
async function bootstrap(): Promise<void> {
  const repository = new ContratacaoRepository();
  const filterService = new FilterService();
  const reconciled = repository.reconcileWithFilter(filterService);
  if (reconciled.removidas > 0 || reconciled.atualizadas > 0) {
    logger.info('Base local reconciliada com o filtro atual', reconciled);
  }

  const telegram = new TelegramService();
  const scanner = new ScannerService(
    new PncpClient(),
    filterService,
    telegram,
    repository,
  );

  const webServer = await startWebServer(repository, scanner, telegram, config.PORT);
  const tasks = scheduleScans(scanner);

  logger.info('Radar Licitações PB iniciado', {
    uf: config.PNCP_UF,
    modalidades: config.PNCP_MODALIDADES,
    agendamentos: config.CRON_SCHEDULES,
    timezone: config.TZ,
    telegramAtivo: telegram.isConfigured(),
    painelUrl: `http://localhost:${webServer.port}`,
  });

  if (config.RUN_ON_START) {
    void scanner.run().catch((error: unknown) => {
      logger.error('Erro na varredura inicial', { reason: describeError(error) });
    });
  }

  let encerrando = false;
  const shutdown = (signal: string): void => {
    if (encerrando) return;
    encerrando = true;
    logger.info('Encerrando serviço', { signal });
    tasks.forEach((task) => task.stop());
    void webServer.close().finally(() => {
      repository.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((error: unknown) => {
  logger.error('Falha ao iniciar o serviço', { reason: describeError(error) });
  process.exit(1);
});
