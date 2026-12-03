import axios, { AxiosInstance } from 'axios';
import { config } from '../config/env';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import { withRetry } from '../utils/retry';
import type {
  PncpCompraArquivo,
  PncpCompraDetalhe,
  PncpCompraItem,
  PncpContratacao,
  PncpPaginatedResponse,
  PncpProposalQuery,
} from '../types/pncp.types';

const BASE_URL = 'https://pncp.gov.br/api/consulta/v1';
const PNCP_CORE_URL = 'https://pncp.gov.br/api/pncp/v1';
const PROPOSTA_PATH = '/contratacoes/proposta';
const MAX_PDF_BYTES = 20 * 1024 * 1024;

export interface PncpCompraIdentifier {
  cnpj: string;
  ano: number;
  sequencial: number;
}

/**
 * Extrai { cnpj, ano, sequencial } a partir do link oficial do PNCP ou do numeroControlePNCP.
 */
export function parsePncpIdentifier(
  numeroControlePNCP: string,
  linkPncp?: string | null,
): PncpCompraIdentifier | null {
  if (linkPncp) {
    const linkMatch = linkPncp.match(/editais\/(\d+)\/(\d+)\/(\d+)/i);
    if (linkMatch) {
      const ano = Number(linkMatch[2]);
      const sequencial = Number(linkMatch[3]);
      if (Number.isInteger(ano) && Number.isInteger(sequencial) && sequencial > 0) {
        return { cnpj: linkMatch[1], ano, sequencial };
      }
    }
  }

  const ctrlMatch = numeroControlePNCP.trim().match(/^(\d+)-\d+-(\d+)\/(\d+)$/);
  if (ctrlMatch) {
    const sequencial = Number(ctrlMatch[2]);
    const ano = Number(ctrlMatch[3]);
    if (Number.isInteger(ano) && Number.isInteger(sequencial) && sequencial > 0) {
      return { cnpj: ctrlMatch[1], ano, sequencial };
    }
  }

  return null;
}

/**
 * Monta a URL direta funcional de download de arquivo no PNCP (/api/pncp/v1/...).
 */
export function buildPncpArquivoUrl(
  cnpj: string,
  ano: number,
  sequencial: number,
  sequencialDocumento: number,
): string {
  return `${PNCP_CORE_URL}/orgaos/${cnpj}/compras/${ano}/${sequencial}/arquivos/${sequencialDocumento}`;
}

/**
 * Cliente da API pública de consulta do PNCP (sem autenticação).
 *
 * Observações sobre a API:
 * - dataFinal e pagina são obrigatórios em /contratacoes/proposta.
 * - tamanhoPagina aceita de 10 a 50 nessa rota; valores fora disso retornam 400.
 * - O WAF recusa requisições sem User-Agent de navegador, por isso o header é enviado.
 */
export class PncpClient {
  private readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: BASE_URL,
      timeout: config.HTTP_TIMEOUT_MS,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      },
    });
  }

  /** Busca uma única página. Erros transitórios são repetidos conforme HTTP_MAX_RETRIES. */
  async fetchPage(
    query: PncpProposalQuery,
    pagina: number,
    signal?: AbortSignal,
  ): Promise<PncpPaginatedResponse> {
    const params: Record<string, string | number> = {
      dataFinal: query.dataFinal,
      codigoModalidadeContratacao: query.codigoModalidadeContratacao,
      pagina,
      tamanhoPagina: config.PNCP_PAGE_SIZE,
    };
    const uf = query.uf?.trim().toUpperCase();
    if (uf) {
      params.uf = uf;
    }

    const response = await withRetry(
      () => {
        if (signal?.aborted) {
          throw new Error('Varredura cancelada');
        }
        return this.http.get<PncpPaginatedResponse>(PROPOSTA_PATH, { params, signal });
      },
      {
        retries: config.HTTP_MAX_RETRIES,
        label: `pncp:proposta uf=${uf || 'ALL'} modalidade=${query.codigoModalidadeContratacao} pagina=${pagina}`,
      },
    );
    return response.data;
  }

  /**
   * Percorre todas as páginas de uma modalidade (ou até maxPages), cedendo um item por vez.
   * Aplica o delay configurado entre as requisições paginadas.
   */
  async *iterate(
    query: PncpProposalQuery,
    onPage?: (pagina: number, totalPaginas: number) => void,
    maxPages?: number,
    signal?: AbortSignal,
  ): AsyncGenerator<PncpContratacao, void, void> {
    let pagina = 1;
    let totalPaginas: number;

    do {
      if (signal?.aborted) break;
      if (pagina > 1) {
        await sleep(config.PNCP_REQUEST_DELAY_MS);
      }
      if (signal?.aborted) break;

      const page = await this.fetchPage(query, pagina, signal);
      totalPaginas = Math.max(page.totalPaginas ?? 1, 1);
      onPage?.(pagina, totalPaginas);

      logger.debug('Página do PNCP recebida', {
        uf: query.uf || 'ALL',
        modalidade: query.codigoModalidadeContratacao,
        pagina,
        totalPaginas,
        itens: page.data?.length ?? 0,
      });

      for (const item of page.data ?? []) {
        if (signal?.aborted) break;
        yield item;
      }

      pagina += 1;
    } while (!signal?.aborted && pagina <= totalPaginas && (!maxPages || pagina <= maxPages));
  }

  /**
   * Busca os detalhes completos da contratação em /api/consulta/v1/orgaos/{cnpj}/compras/{ano}/{sequencial}.
   */
  async fetchCompraDetalhe(
    cnpj: string,
    ano: number,
    sequencial: number,
  ): Promise<PncpCompraDetalhe | null> {
    try {
      const response = await withRetry(
        () =>
          this.http.get<PncpCompraDetalhe>(
            `/orgaos/${cnpj}/compras/${ano}/${sequencial}`,
          ),
        {
          retries: config.HTTP_MAX_RETRIES,
          label: `pncp:detalhe ${cnpj}/${ano}/${sequencial}`,
        },
      );
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Lista todos os itens da contratação (até 10 páginas de 50 itens).
   */
  async fetchCompraItens(
    cnpj: string,
    ano: number,
    sequencial: number,
  ): Promise<PncpCompraItem[]> {
    const itens: PncpCompraItem[] = [];
    const maxPaginas = 10;
    const tamanhoPagina = 50;

    for (let pagina = 1; pagina <= maxPaginas; pagina += 1) {
      if (pagina > 1) {
        await sleep(config.PNCP_REQUEST_DELAY_MS);
      }

      const response = await withRetry(
        () =>
          this.http.get<PncpCompraItem[]>(
            `${PNCP_CORE_URL}/orgaos/${cnpj}/compras/${ano}/${sequencial}/itens`,
            { params: { pagina, tamanhoPagina } },
          ),
        {
          retries: config.HTTP_MAX_RETRIES,
          label: `pncp:itens ${cnpj}/${ano}/${sequencial} p=${pagina}`,
        },
      );

      const batch = Array.isArray(response.data) ? response.data : [];
      itens.push(...batch);

      if (batch.length < tamanhoPagina) {
        break;
      }
    }

    return itens;
  }

  /**
   * Lista os arquivos/documentos anexados à contratação (Edital, TR, Aviso, etc.).
   */
  async fetchCompraArquivos(
    cnpj: string,
    ano: number,
    sequencial: number,
  ): Promise<PncpCompraArquivo[]> {
    const response = await withRetry(
      () =>
        this.http.get<PncpCompraArquivo[]>(
          `${PNCP_CORE_URL}/orgaos/${cnpj}/compras/${ano}/${sequencial}/arquivos`,
          { params: { pagina: 1, tamanhoPagina: 50 } },
        ),
      {
        retries: config.HTTP_MAX_RETRIES,
        label: `pncp:arquivos ${cnpj}/${ano}/${sequencial}`,
      },
    );

    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Baixa um documento PDF do PNCP com retry inclusive em HTTP 422 transitório do storage.
   */
  async downloadArquivoPdf(
    cnpj: string,
    ano: number,
    sequencial: number,
    sequencialDocumento: number,
  ): Promise<Buffer> {
    const url = buildPncpArquivoUrl(cnpj, ano, sequencial, sequencialDocumento);

    const response = await withRetry(
      () =>
        this.http.get<ArrayBuffer>(url, {
          responseType: 'arraybuffer',
          maxContentLength: MAX_PDF_BYTES,
          timeout: Math.max(config.HTTP_TIMEOUT_MS, 45000),
          headers: {
            Accept: 'application/pdf,application/octet-stream,*/*',
          },
        }),
      {
        retries: 3,
        baseDelayMs: 1500,
        retryStatuses: [422],
        label: `pncp:pdf ${cnpj}/${ano}/${sequencial}#${sequencialDocumento}`,
      },
    );

    const buffer = Buffer.from(response.data);
    if (buffer.length < 5 || buffer.subarray(0, 5).toString('utf8') !== '%PDF-') {
      const preview = buffer.subarray(0, 60).toString('utf8').replace(/\s+/g, ' ').trim();
      throw new Error(`Arquivo não é um PDF válido (início: "${preview}")`);
    }

    return buffer;
  }
}
