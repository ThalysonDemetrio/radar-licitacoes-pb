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
  uf?: string;
  dataFinal: string; // YYYYMMDD
  codigoModalidadeContratacao: number;
}

export interface PncpAmparoLegal {
  codigo?: number | null;
  nome?: string | null;
  descricao?: string | null;
}

export interface PncpCompraDetalhe extends PncpContratacao {
  amparoLegal?: PncpAmparoLegal | null;
  modoDisputaId?: number | null;
  modoDisputaNome?: string | null;
  tipoInstrumentoConvocatorioId?: number | null;
  tipoInstrumentoConvocatorioNome?: string | null;
  srp?: boolean | null;
  processo?: string | null;
  orcamentoSigilosoCodigo?: number | null;
  orcamentoSigilosoDescricao?: string | null;
}

export interface PncpCompraItem {
  numeroItem: number;
  descricao: string;
  materialOuServico?: string | null;
  materialOuServicoNome?: string | null;
  valorUnitarioEstimado?: number | null;
  valorTotal?: number | null;
  quantidade?: number | null;
  unidadeMedida?: string | null;
  orcamentoSigiloso?: boolean | null;
  criterioJulgamentoId?: number | null;
  criterioJulgamentoNome?: string | null;
  situacaoCompraItemNome?: string | null;
  tipoBeneficio?: number | null;
  tipoBeneficioNome?: string | null;
  incentivoProdutivoBasico?: boolean | null;
  exigenciaConteudoNacional?: boolean | null;
  aplicabilidadeMargemPreferenciaNormal?: boolean | null;
  informacaoComplementar?: string | null;
}

export interface PncpCompraArquivo {
  sequencialDocumento: number;
  titulo?: string | null;
  tipoDocumentoId?: number | null;
  tipoDocumentoNome?: string | null;
  tipoDocumentoDescricao?: string | null;
  url?: string | null;
  uri?: string | null;
  statusAtivo?: boolean | null;
  dataPublicacaoPncp?: string | null;
}
