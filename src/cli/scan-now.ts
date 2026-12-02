import { parseUfList } from '../config/ufs';
import { ContratacaoRepository } from '../repositories/contratacao.repository';
import { FilterService } from '../services/filter.service';
import { PncpClient } from '../services/pncp-client';
import { ScannerService } from '../services/scanner.service';
import { TelegramService } from '../services/telegram.service';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';

function parseCliUfs(argv: string[]): string[] | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--ufs=')) {
      return parseUfList(arg.slice('--ufs='.length));
    }
    if (arg.startsWith('--uf=')) {
      return parseUfList(arg.slice('--uf='.length));
    }
    if ((arg === '--ufs' || arg === '--uf') && argv[i + 1]) {
      return parseUfList(argv[i + 1]);
    }
  }
  return undefined;
}

/**
 * Executa uma varredura imediata e encerra o processo.
 * Uso: npm run scan:now  (ou npm run scan:now -- --ufs=PB,PE,RN)
 */
async function main(): Promise<void> {
  const ufs = parseCliUfs(process.argv.slice(2));
  const repository = new ContratacaoRepository();

  try {
    const pruned = repository.pruneStaleData();
    if (pruned.contratacoesExpiradas > 0 || pruned.contratacoesAntigas > 0 || pruned.historicoRemovido > 0) {
      logger.info('Limpeza automática de retenção aplicada', pruned);
    }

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
    const stats = await scanner.run(ufs ? { ufs } : undefined);
    process.exitCode = stats.erros > 0 ? 1 : 0;
  } finally {
    repository.close();
  }
}

main().catch((error: unknown) => {
  logger.error('Falha na execução manual', { reason: describeError(error) });
  process.exitCode = 1;
});
