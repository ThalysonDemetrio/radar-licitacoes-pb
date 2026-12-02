import { config } from '../config/env';
import { parseUfList, type UfSigla } from '../config/ufs';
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
  ufs: string[];
  modalidades: number[];
  analisadas: number;
  candidatas: number;
  novas: number;
  pdfsAnalisados: number;
  enviadas: number;
  erros: number;
  duracaoMs: number;
}

export interface ScanProgress {
  ufAtual: string | null;
  ufs: string[];
  queuedUfs: string[];
  ufIndice: number;
  ufTotal: number;
  modalidadeAtual: number | null;
  paginaAtual: number;
  analisadas: number;
  candidatas: number;
  novas: number;
  iniciadaEm: string | null;
}

export interface EnqueueScanResult {
  started: boolean;
  queued: boolean;
  alreadyRunning: boolean;
  ufs: UfSigla[];
  queuedUfs: UfSigla[];
  message: string;
}

function isPastRetentionCutoff(dataEncerramento?: string | null): boolean {
  if (!dataEncerramento) return false;
  const ms = Date.parse(dataEncerramento);
  if (Number.isNaN(ms)) return false;
  const cutoffMs = Date.now() - config.RETENTION_EXPIRED_DAYS * 86_400_000;
  return ms < cutoffMs;
}

/**
 * Orquestra uma varredura completa:
 * consulta cada modalidade, filtra, deduplica, persiste e opcionalmente envia via Telegram.
 * Erros de uma modalidade ou de um envio não interrompem a varredura inteira.
 */
export class ScannerService {
  private runningPromise: Promise<ScanStats> | null = null;
  private progress: ScanProgress | null = null;
  private pendingQueue: UfSigla[] = [];
  private currentAbortController: AbortController | null = null;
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
    return this.progress
      ? {
          ...this.progress,
          ufs: [...this.progress.ufs],
          queuedUfs: [...this.progress.queuedUfs],
        }
      : null;
  }

  enqueue(ufs?: string[]): EnqueueScanResult {
    const targetUfs: UfSigla[] =
      ufs && ufs.length > 0 ? parseUfList(ufs) : config.PNCP_UFS;

    if (!this.runningPromise) {
      void this.run({ ufs: targetUfs }).catch((error: unknown) => {
        logger.error('Erro na varredura em segundo plano', {
          reason: describeError(error),
        });
      });

      const ufsLabel = targetUfs.length === 27 ? 'todos os estados' : targetUfs.join(', ');
      return {
        started: true,
        queued: false,
        alreadyRunning: false,
        ufs: targetUfs,
        queuedUfs: [],
        message: `Varredura iniciada para ${ufsLabel} em segundo plano.`,
      };
    }

    const currentUf = this.progress?.ufAtual ?? null;
    const added: UfSigla[] = [];
    for (const uf of targetUfs) {
      if (uf !== currentUf && !this.pendingQueue.includes(uf)) {
        this.pendingQueue.push(uf);
        added.push(uf);
      }
    }

    if (added.length === 0) {
      return {
        started: false,
        queued: false,
        alreadyRunning: true,
        ufs: targetUfs,
        queuedUfs: [...this.pendingQueue],
        message: `${targetUfs.join(', ')} já está em andamento ou na fila.`,
      };
    }

    if (this.progress) {
      this.progress.queuedUfs = [...this.pendingQueue];
      this.progress.ufTotal += added.length;
      this.progress.ufs = [...new Set([...this.progress.ufs, ...added])];
    }

    logger.info('UF(s) adicionada(s) à fila de varredura', {
      added,
      ufAtual: currentUf,
      queuedUfs: this.pendingQueue,
    });

    return {
      started: false,
      queued: true,
      alreadyRunning: true,
      ufs: added,
      queuedUfs: [...this.pendingQueue],
      message: `${added.join(', ')} adicionado(s) à fila (após ${currentUf ?? 'a varredura atual'}).`,
    };
  }

  cancel(): boolean {
    if (!this.runningPromise) {
      return false;
    }
    this.pendingQueue = [];
    if (this.progress) {
      this.progress.queuedUfs = [];
    }
    this.currentAbortController?.abort();
    logger.warn('Varredura cancelada manualmente pelo usuário');
    return true;
  }

  async run(options?: { ufs?: string[] }): Promise<ScanStats> {
    if (this.runningPromise) {
      logger.warn('Varredura já está em andamento; reaproveitando execução atual');
      return this.runningPromise;
    }

    const targetUfs: UfSigla[] =
      options?.ufs && options.ufs.length > 0 ? parseUfList(options.ufs) : config.PNCP_UFS;

    this.runningPromise = this.executeScan(targetUfs).finally(() => {
      this.runningPromise = null;
      this.progress = null;
      this.pendingQueue = [];
      this.currentAbortController = null;
    });

    return this.runningPromise;
  }

  private async executeScan(targetUfs: UfSigla[]): Promise<ScanStats> {
    const inicio = Date.now();
    const iniciadaEm = new Date(inicio).toISOString();
    const dataFinal = computeDataFinal(config.PNCP_DATA_FINAL_DAYS, config.TZ);
    const telegramAtivo = this.telegram.isConfigured();

    const abortController = new AbortController();
    this.currentAbortController = abortController;
    const { signal } = abortController;

    const initialPrune = this.repository.pruneStaleData();
    if (
      initialPrune.contratacoesExpiradas > 0 ||
      initialPrune.contratacoesAntigas > 0 ||
      initialPrune.historicoRemovido > 0
    ) {
      logger.info('Limpeza automática de retenção aplicada antes da varredura', initialPrune);
    }

    const maxPagesPerModality =
      config.SCAN_MAX_PAGES_PER_MODALITY > 0 ? config.SCAN_MAX_PAGES_PER_MODALITY : undefined;
    const maxPdfsPerRun = config.SCAN_MAX_PDF_ANALYSES_PER_RUN;

    const queue: UfSigla[] = [...targetUfs];
    const completedUfs: UfSigla[] = [];

    const stats: ScanStats = {
      ufs: [...targetUfs],
      modalidades: config.PNCP_MODALIDADES,
      analisadas: 0,
      candidatas: 0,
      novas: 0,
      pdfsAnalisados: 0,
      enviadas: 0,
      erros: 0,
      duracaoMs: 0,
    };

    this.progress = {
      ufAtual: queue[0] ?? null,
      ufs: [...queue],
      queuedUfs: queue.slice(1),
      ufIndice: 0,
      ufTotal: queue.length,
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
      ufs: targetUfs,
      modalidades: config.PNCP_MODALIDADES,
      dataFinal,
      telegramAtivo,
    });

    while (queue.length > 0 && !signal.aborted) {
      const uf = queue.shift() as UfSigla;
      completedUfs.push(uf);
      const ufInicio = Date.now();
      const ufIniciadaEm = new Date(ufInicio).toISOString();
      let ufAnalisadas = 0;
      let ufCandidatas = 0;
      let ufNovas = 0;
      let ufEnviadas = 0;
      let ufErros = 0;

      if (this.progress) {
        this.progress.ufAtual = uf;
        this.progress.ufIndice = completedUfs.length;
        this.progress.queuedUfs = [...queue, ...this.pendingQueue];
      }

      for (const modalidade of config.PNCP_MODALIDADES) {
        if (signal.aborted) break;
        if (this.progress) {
          this.progress.modalidadeAtual = modalidade;
          this.progress.paginaAtual = 1;
        }

        try {
          for await (const item of this.pncp.iterate(
            {
              uf,
              dataFinal,
              codigoModalidadeContratacao: modalidade,
            },
            (pagina) => {
              if (this.progress) {
                this.progress.paginaAtual = pagina;
              }
            },
            maxPagesPerModality,
            signal,
          )) {
            if (signal.aborted) break;
            stats.analisadas += 1;
            ufAnalisadas += 1;
            if (this.progress) {
              this.progress.analisadas = stats.analisadas;
            }

            const id = item.numeroControlePNCP;
            if (!id || vistasNaExecucao.has(id)) continue;
            vistasNaExecucao.add(id);

            if (isPastRetentionCutoff(item.dataEncerramentoProposta)) continue;

            const resultado = this.filter.evaluate(item);
            if (!resultado.aprovado) continue;
            stats.candidatas += 1;
            ufCandidatas += 1;
            if (this.progress) {
              this.progress.candidatas = stats.candidatas;
            }

            if (this.repository.exists(id)) continue;
            stats.novas += 1;
            ufNovas += 1;
            if (this.progress) {
              this.progress.novas = stats.novas;
            }

            const linkPncp = buildPncpLink(
              item.orgaoEntidade?.cnpj ?? '',
              item.anoCompra,
              item.sequencialCompra,
            );

            let detalhesEdital = null;
            if (maxPdfsPerRun === 0 || stats.pdfsAnalisados < maxPdfsPerRun) {
              stats.pdfsAnalisados += 1;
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
            }

            let enviadoTelegram = false;
            if (telegramAtivo) {
              try {
                const mensagem = buildAlertMessage(item, modalidade, resultado.palavrasEncontradas);
                await this.telegram.sendMessage({ text: mensagem });
                enviadoTelegram = true;
                stats.enviadas += 1;
                ufEnviadas += 1;
              } catch (error) {
                stats.erros += 1;
                ufErros += 1;
                logger.error('Falha ao enviar alerta; contratação salva no painel mesmo assim', {
                  id,
                  uf,
                  modalidade,
                  reason: describeError(error),
                });
              }
            }

            const itemUf = (item.unidadeOrgao?.ufSigla ?? uf).trim().toUpperCase() || uf;

            this.repository.saveContratacao({
              numeroControlePNCP: id,
              modalidade,
              modalidadeNome: modalidadeLabel(modalidade, item.modalidadeNome),
              orgao: item.orgaoEntidade?.razaoSocial ?? null,
              cnpj: item.orgaoEntidade?.cnpj ?? null,
              municipio: item.unidadeOrgao?.municipioNome ?? null,
              uf: itemUf,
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
              uf: itemUf,
              modalidade,
              modalidadeNome: modalidadeLabel(modalidade, item.modalidadeNome),
              orgao: item.orgaoEntidade?.razaoSocial,
              porte: detalhesEdital?.porte.rotulo ?? null,
              enviadoTelegram,
            });
          }
        } catch (error) {
          if (signal.aborted) break;
          stats.erros += 1;
          ufErros += 1;
          logger.error('Falha ao consultar modalidade do PNCP', {
            uf,
            modalidade,
            reason: describeError(error),
          });
        }
      }

      if (!signal.aborted) {
        const ufFim = Date.now();
        this.repository.saveScanHistory({
          iniciadaEm: ufIniciadaEm,
          concluidaEm: new Date(ufFim).toISOString(),
          uf,
          modalidades: stats.modalidades,
          analisadas: ufAnalisadas,
          candidatas: ufCandidatas,
          novas: ufNovas,
          enviadas: ufEnviadas,
          erros: ufErros,
          duracaoMs: ufFim - ufInicio,
        });
      }

      while (this.pendingQueue.length > 0 && !signal.aborted) {
        const nextQueued = this.pendingQueue.shift() as UfSigla;
        if (!queue.includes(nextQueued) && !completedUfs.includes(nextQueued)) {
          queue.push(nextQueued);
        }
      }
      if (this.progress) {
        this.progress.queuedUfs = [...queue];
        this.progress.ufTotal = completedUfs.length + queue.length;
      }
    }

    stats.ufs = [...completedUfs];

    const remainingPdfs =
      maxPdfsPerRun === 0 ? undefined : Math.max(0, maxPdfsPerRun - stats.pdfsAnalisados);

    if (!signal.aborted && (maxPdfsPerRun === 0 || (remainingPdfs !== undefined && remainingPdfs > 0))) {
      const pendentes = this.repository.listForEnrichment(false, remainingPdfs);
      for (const pendente of pendentes) {
        if (signal.aborted) break;
        stats.pdfsAnalisados += 1;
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
    }

    this.repository.pruneStaleData();

    const fim = Date.now();
    stats.duracaoMs = fim - inicio;

    logger.info('Varredura concluída', {
      ufs: stats.ufs,
      cancelada: signal.aborted,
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
