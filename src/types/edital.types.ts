export type PorteParticipacaoCodigo =
  | 'EXCLUSIVA_MEI'
  | 'EXCLUSIVA_ME_EPP'
  | 'COTA_RESERVADA_ME_EPP'
  | 'SUBCONTRATACAO_ME_EPP'
  | 'AMPLA_COM_PREFERENCIA_ME_EPP'
  | 'AMPLA_CONCORRENCIA'
  | 'NAO_IDENTIFICADO';

export type RequisitoStatus =
  | 'exigido'
  | 'permitido'
  | 'vedado'
  | 'facultativo'
  | 'informativo';

export type RequisitoFonte = 'pncp' | 'edital_pdf' | 'pncp_e_pdf';

export type AceitacaoPorte = 'sim' | 'nao' | 'indefinido';

export interface RequisitoEdital {
  categoria: string;
  titulo: string;
  status: RequisitoStatus;
  resumo: string;
  fonte: RequisitoFonte;
  trecho?: string | null;
}

export interface EditalItemResumo {
  numeroItem: number;
  descricao: string;
  quantidade: number | null;
  unidadeMedida: string | null;
  valorUnitarioEstimado: number | null;
  valorTotal: number | null;
  tipoBeneficio: number | null;
  tipoBeneficioNome: string | null;
  criterioJulgamentoNome: string | null;
  orcamentoSigiloso: boolean;
}

export interface EditalArquivoResumo {
  sequencialDocumento: number;
  titulo: string;
  tipoDocumento: string;
  urlDownload: string;
  dataPublicacao: string | null;
  analisadoPdf: boolean;
  paginasPdf?: number | null;
  erroPdf?: string | null;
}

export interface EditalPorteResumo {
  codigo: PorteParticipacaoCodigo;
  rotulo: string;
  exclusivaMeEpp: boolean;
  exclusivaMei: boolean;
  cotaReservadaMeEpp: boolean;
  aceitaMei: AceitacaoPorte;
  aceitaMe: AceitacaoPorte;
  aceitaEpp: AceitacaoPorte;
  fonte: RequisitoFonte;
  observacao: string;
  itensExclusivosMeEpp: number;
  itensCotaReservada: number;
  itensSubcontratacao: number;
  itensAmpla: number;
  totalItens: number;
}

export interface EditalDetalhes {
  versao: number;
  analisadoEm: string;
  porte: EditalPorteResumo;
  amparoLegal: string | null;
  amparoLegalDescricao: string | null;
  modoDisputa: string | null;
  tipoInstrumento: string | null;
  processo: string | null;
  srp: boolean | null;
  orcamentoSigiloso: boolean | null;
  criterioJulgamento: string | null;
  dataAberturaProposta: string | null;
  informacaoComplementar: string | null;
  requisitos: RequisitoEdital[];
  itens: EditalItemResumo[];
  totalItens: number;
  arquivos: EditalArquivoResumo[];
  pdfsLidos: number;
  pdfsComErro: number;
  avisosAnalise: string[];
}
