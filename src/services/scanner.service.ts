import { config } from '../config/env';
import type { ContratacaoRepository } from '../repositories/contratacao.repository';
import { buildPncpLink, modalidadeLabel } from '../utils/format';
import { logger } from '../utils/logger';
import { computeDataFinal } from '../utils/format';
import { describeError } from '../utils/retry';
import { buildAlertMessage } from './alert-message';
import { EditalAnalyzerService } from './edital-analyzer.service';
import type { FilterService } from './filter.service';
import type { PncpClient } from './pncp-client';
import type { TelegramService } from './telegram.service';

export interface ScanStats {
  modalidades: number[];
  analisadas: number;
  candidatas: number;
  novas: number;
  enviadas: number;
  erros: number;
  duracaoMs: number;
}

export interface ScanProgress {
  modalidadeAtual: number | null;
  paginaAtual: number;
  analisadas: number;
  candidatas: number;
  novas: number;
  iniciadaEm: string | null;
}

/**
 * Orquestra uma varredura completa:
 * consulta cada modalidade, filtra, deduplica, persiste e opcionalmente envia via Telegram.
 * Erros de uma modalidade ou de um envio não interrompem a varredura inteira.
 */
export class ScannerService {
  private runningPromise: Promise<ScanStats> | null = null;
  private progress: ScanProgress | null = null;
  private readonly analyzer: EditalAnalyzerService;

  constructor(
    private readonly pncp: PncpClient,
    private readonly filter: FilterService,
    private readonly telegram: TelegramService,
    private readonly repository: ContratacaoRepository,
    analyzer?: EditalAnalyzerService,
  ) {
    this.analyzer = analyzer ?? new EditalAnalyzerService(pncp);
  }

  isScanning(): boolean {
    return this.runningPromise !== null;
  }

  getProgress(): ScanProgress | null {
    return this.progress ? { ...this.progress } : null;
  }

  async run(): Promise<ScanStats> {
    if (this.runningPromise) {
      logger.warn('Varredura já está em andamento; reaproveitando execução atual');
      return this.runningPromise;
    }

    this.runningPromise = this.executeScan().finally(() => {
      this.runningPromise = null;
      this.progress = null;
    });

    return this.runningPromise;
  }

  private async executeScan(): Promise<ScanStats> {
    const inicio = Date.now();
    const iniciadaEm = new Date(inicio).toISOString();
    const dataFinal = computeDataFinal(config.PNCP_DATA_FINAL_DAYS, config.TZ);
    const telegramAtivo = this.telegram.isConfigured();

    const stats: ScanStats = {
      modalidades: config.PNCP_MODALIDADES,
      analisadas: 0,
      candidatas: 0,
      novas: 0,
      enviadas: 0,
      erros: 0,
      duracaoMs: 0,
    };

    this.progress = {
      modalidadeAtual: null,
      paginaAtual: 0,
      analisadas: 0,
      candidatas: 0,
      novas: 0,
      iniciadaEm,
    };

    // Evita processar duas vezes a mesma contratação dentro desta execução.
    const vistasNaExecucao = new Set<string>();

    logger.info('Varredura iniciada', {
      uf: config.PNCP_UF,
      modalidades: config.PNCP_MODALIDADES,
      dataFinal,
      telegramAtivo,
    });

    for (const modalidade of config.PNCP_MODALIDADES) {
      if (this.progress) {
        this.progress.modalidadeAtual = modalidade;
        this.progress.paginaAtual = 1;
      }

      try {
        for await (const item of this.pncp.iterate(
          {
            uf: config.PNCP_UF,
            dataFinal,
            codigoModalidadeContratacao: modalidade,
          },
          (pagina) => {
            if (this.progress) {
              this.progress.paginaAtual = pagina;
            }
          },
        )) {
          stats.analisadas += 1;
          if (this.progress) {
            this.progress.analisadas = stats.analisadas;
          }

          const id = item.numeroControlePNCP;
          if (!id || vistasNaExecucao.has(id)) continue;
          vistasNaExecucao.add(id);

          const resultado = this.filter.evaluate(item);
          if (!resultado.aprovado) continue;
          stats.candidatas += 1;
          if (this.progress) {
            this.progress.candidatas = stats.candidatas;
          }

          if (this.repository.exists(id)) continue;
          stats.novas += 1;
          if (this.progress) {
            this.progress.novas = stats.novas;
          }

          const linkPncp = buildPncpLink(
            item.orgaoEntidade?.cnpj ?? '',
            item.anoCompra,
            item.sequencialCompra,
          );

          let detalhesEdital = null;
          try {
            detalhesEdital = await this.analyzer.analyze({
              numeroControlePNCP: id,
              linkPncp,
              objetoCompra: item.objetoCompra,
              informacaoComplementar: item.informacaoComplementar,
            });
          } catch (error) {
            logger.warn('Falha ao analisar detalhes do edital na varredura', {
              id,
              reason: describeError(error),
            });
          }

          let enviadoTelegram = false;
          if (telegramAtivo) {
            try {
              const mensagem = buildAlertMessage(item, modalidade, resultado.palavrasEncontradas);
              await this.telegram.sendMessage({ text: mensagem });
              enviadoTelegram = true;
              stats.enviadas += 1;
            } catch (error) {
              stats.erros += 1;
              logger.error('Falha ao enviar alerta; contratação salva no painel mesmo assim', {
                id,
                modalidade,
                reason: describeError(error),
              });
            }
          }

          this.repository.saveContratacao({
            numeroControlePNCP: id,
            modalidade,
            modalidadeNome: modalidadeLabel(modalidade, item.modalidadeNome),
            orgao: item.orgaoEntidade?.razaoSocial ?? null,
            cnpj: item.orgaoEntidade?.cnpj ?? null,
            municipio: item.unidadeOrgao?.municipioNome ?? null,
            uf: item.unidadeOrgao?.ufSigla ?? config.PNCP_UF,
            objeto: item.objetoCompra,
            valorEstimado: item.valorTotalEstimado ?? null,
            dataEncerramento: item.dataEncerramentoProposta ?? null,
            palavrasChave: resultado.palavrasEncontradas,
            linkPncp,
            linkOrigem: item.linkSistemaOrigem?.trim() || null,
            enviadoTelegram,
            detalhesEdital,
          });

          logger.info('Oportunidade registrada', {
            id,
            modalidade,
            modalidadeNome: modalidadeLabel(modalidade, item.modalidadeNome),
            orgao: item.orgaoEntidade?.razaoSocial,
            porte: detalhesEdital?.porte.rotulo ?? null,
            enviadoTelegram,
          });
        }
      } catch (error) {
        stats.erros += 1;
        logger.error('Falha ao consultar modalidade do PNCP', {
          modalidade,
          reason: describeError(error),
        });
      }
    }

    const pendentes = this.repository.listForEnrichment(false);
    for (const pendente of pendentes) {
      try {
        const detalhes = await this.analyzer.analyze({
          numeroControlePNCP: pendente.numeroControlePNCP,
          linkPncp: pendente.linkPncp,
          objetoCompra: pendente.objeto,
        });
        if (detalhes) {
          this.repository.updateDetalhesEdital(pendente.numeroControlePNCP, detalhes);
        }
      } catch (error) {
        logger.warn('Falha ao enriquecer edital pendente', {
          id: pendente.numeroControlePNCP,
          reason: describeError(error),
        });
      }
    }

    const fim = Date.now();
    stats.duracaoMs = fim - inicio;

    this.repository.saveScanHistory({
      iniciadaEm,
      concluidaEm: new Date(fim).toISOString(),
      uf: config.PNCP_UF,
      modalidades: stats.modalidades,
      analisadas: stats.analisadas,
      candidatas: stats.candidatas,
      novas: stats.novas,
      enviadas: stats.enviadas,
      erros: stats.erros,
      duracaoMs: stats.duracaoMs,
    });

    logger.info('Varredura concluída', {
      analisadas: stats.analisadas,
      candidatas: stats.candidatas,
      novas: stats.novas,
      enviadas: stats.enviadas,
      erros: stats.erros,
      duracaoMs: stats.duracaoMs,
    });

    return stats;
  }
}
