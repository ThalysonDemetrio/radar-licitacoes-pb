import { ContratacaoRepository } from '../repositories/contratacao.repository';
import { FilterService } from '../services/filter.service';
import { PncpClient } from '../services/pncp-client';
import { ScannerService } from '../services/scanner.service';
import { TelegramService } from '../services/telegram.service';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';

/**
 * Executa uma varredura imediata e encerra o processo.
 * Uso: npm run scan:now  (em produção: npm run scan:now:prod)
 */
async function main(): Promise<void> {
  const repository = new ContratacaoRepository();

  try {
    const filterService = new FilterService();
    const reconciled = repository.reconcileWithFilter(filterService);
    if (reconciled.removidas > 0 || reconciled.atualizadas > 0) {
      logger.info('Base local reconciliada com o filtro atual', reconciled);
    }

    const scanner = new ScannerService(
      new PncpClient(),
      filterService,
      new TelegramService(),
      repository,
    );
    const stats = await scanner.run();
    process.exitCode = stats.erros > 0 ? 1 : 0;
  } finally {
    repository.close();
  }
}

main().catch((error: unknown) => {
  logger.error('Falha na execução manual', { reason: describeError(error) });
  process.exitCode = 1;
});
