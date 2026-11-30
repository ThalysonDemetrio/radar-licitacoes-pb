/**
 * Tipos da resposta de GET /api/consulta/v1/contratacoes/proposta.
 * Apenas os campos usados pelo projeto são tipados. Campos podem vir nulos.
 */

export interface PncpOrgaoEntidade {
  cnpj?: string | null;
  razaoSocial?: string | null;
  poderId?: string | null;
  esferaId?: string | null;
}

export interface PncpUnidadeOrgao {
  ufNome?: string | null;
  ufSigla?: string | null;
  municipioNome?: string | null;
  codigoIbge?: string | null;
  nomeUnidade?: string | null;
}

export interface PncpContratacao {
  numeroControlePNCP: string;
  anoCompra: number;
  sequencialCompra: number;
  numeroCompra?: string | null;
  modalidadeId?: number | null;
  modalidadeNome?: string | null;
  objetoCompra: string;
  informacaoComplementar?: string | null;
  valorTotalEstimado?: number | null;
  valorTotalHomologado?: number | null;
  dataPublicacaoPncp?: string | null;
  dataAberturaProposta?: string | null;
  dataEncerramentoProposta?: string | null;
  situacaoCompraNome?: string | null;
  linkSistemaOrigem?: string | null;
  linkProcessoEletronico?: string | null;
  orgaoEntidade: PncpOrgaoEntidade;
  unidadeOrgao: PncpUnidadeOrgao;
}

export interface PncpPaginatedResponse {
  data: PncpContratacao[];
  totalPaginas: number;
  totalRegistros?: number;
  numeroPagina?: number;
  paginasRestantes?: number;
  empty?: boolean;
}

export interface PncpProposalQuery {
  uf: string;
  dataFinal: string; // YYYYMMDD
  codigoModalidadeContratacao: number;
}
