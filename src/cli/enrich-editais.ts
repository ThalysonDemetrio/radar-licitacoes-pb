import { ContratacaoRepository } from '../repositories/contratacao.repository';
import { EditalAnalyzerService } from '../services/edital-analyzer.service';
import { PncpClient } from '../services/pncp-client';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';

/**
 * Analisa os editais (API PNCP + PDFs) das contratações já salvas no SQLite.
 * Uso:
 *   npm run enrich:editais           -> apenas registros sem detalhes
 *   npm run enrich:editais -- --force -> reanalisa todos os registros
 */
async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const repository = new ContratacaoRepository();
  const analyzer = new EditalAnalyzerService(new PncpClient());

  try {
    const lista = repository.listForEnrichment(force);
    logger.info('Iniciando análise detalhada dos editais', {
      total: lista.length,
      force,
    });

    let sucesso = 0;
    let falhas = 0;

    for (const item of lista) {
      try {
        const detalhes = await analyzer.analyze({
          numeroControlePNCP: item.numeroControlePNCP,
          linkPncp: item.linkPncp,
          objetoCompra: item.objeto,
        });

        if (!detalhes) {
          falhas += 1;
          logger.warn('Edital sem identificador PNCP válido', {
            id: item.numeroControlePNCP,
          });
          continue;
        }

        repository.updateDetalhesEdital(item.numeroControlePNCP, detalhes);
        sucesso += 1;

        logger.info('Edital analisado', {
          id: item.numeroControlePNCP,
          orgao: item.orgao,
          porte: detalhes.porte.rotulo,
          exclusivaMeEpp: detalhes.porte.exclusivaMeEpp,
          aceitaMei: detalhes.porte.aceitaMei,
          totalItens: detalhes.totalItens,
          pdfsLidos: detalhes.pdfsLidos,
          pdfsComErro: detalhes.pdfsComErro,
          requisitos: detalhes.requisitos.map((r) => r.titulo),
        });
      } catch (error) {
        falhas += 1;
        logger.error('Falha ao analisar edital', {
          id: item.numeroControlePNCP,
          reason: describeError(error),
        });
      }
    }

    logger.info('Enriquecimento concluído', {
      total: lista.length,
      sucesso,
      falhas,
    });
  } finally {
    repository.close();
  }
}

main().catch((error: unknown) => {
  logger.error('Erro fatal no enriquecimento de editais', {
    reason: describeError(error),
  });
  process.exitCode = 1;
});
