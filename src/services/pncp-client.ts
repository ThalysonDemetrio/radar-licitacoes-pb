import axios, { AxiosInstance } from 'axios';
import { config } from '../config/env';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import { withRetry } from '../utils/retry';
import type { PncpContratacao, PncpPaginatedResponse, PncpProposalQuery } from '../types/pncp.types';

const BASE_URL = 'https://pncp.gov.br/api/consulta/v1';
const PROPOSTA_PATH = '/contratacoes/proposta';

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
  async fetchPage(query: PncpProposalQuery, pagina: number): Promise<PncpPaginatedResponse> {
    const response = await withRetry(
      () =>
        this.http.get<PncpPaginatedResponse>(PROPOSTA_PATH, {
          params: {
            dataFinal: query.dataFinal,
            uf: query.uf,
            codigoModalidadeContratacao: query.codigoModalidadeContratacao,
            pagina,
            tamanhoPagina: config.PNCP_PAGE_SIZE,
          },
        }),
      {
        retries: config.HTTP_MAX_RETRIES,
        label: `pncp:proposta modalidade=${query.codigoModalidadeContratacao} pagina=${pagina}`,
      },
    );
    return response.data;
  }

  /**
   * Percorre todas as páginas de uma modalidade, cedendo um item por vez.
   * Aplica o delay configurado entre as requisições paginadas.
   */
  async *iterate(
    query: PncpProposalQuery,
    onPage?: (pagina: number, totalPaginas: number) => void,
  ): AsyncGenerator<PncpContratacao, void, void> {
    let pagina = 1;
    let totalPaginas = 1;

    do {
      if (pagina > 1) {
        await sleep(config.PNCP_REQUEST_DELAY_MS);
      }

      const page = await this.fetchPage(query, pagina);
      totalPaginas = Math.max(page.totalPaginas ?? 1, 1);
      onPage?.(pagina, totalPaginas);

      logger.debug('Página do PNCP recebida', {
        modalidade: query.codigoModalidadeContratacao,
        pagina,
        totalPaginas,
        itens: page.data?.length ?? 0,
      });

      for (const item of page.data ?? []) {
        yield item;
      }

      pagina += 1;
    } while (pagina <= totalPaginas);
  }
}
