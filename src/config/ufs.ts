export type RegiaoBrasil = 'Norte' | 'Nordeste' | 'Centro-Oeste' | 'Sudeste' | 'Sul';

export interface UfInfo {
  sigla: UfSigla;
  nome: string;
  regiao: RegiaoBrasil;
}

export const UF_SIGLAS = [
  'AC',
  'AL',
  'AM',
  'AP',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MG',
  'MS',
  'MT',
  'PA',
  'PB',
  'PE',
  'PI',
  'PR',
  'RJ',
  'RN',
  'RO',
  'RR',
  'RS',
  'SC',
  'SE',
  'SP',
  'TO',
] as const;

export type UfSigla = (typeof UF_SIGLAS)[number];

export const BRAZILIAN_UFS: readonly UfInfo[] = [
  { sigla: 'AC', nome: 'Acre', regiao: 'Norte' },
  { sigla: 'AL', nome: 'Alagoas', regiao: 'Nordeste' },
  { sigla: 'AM', nome: 'Amazonas', regiao: 'Norte' },
  { sigla: 'AP', nome: 'Amapá', regiao: 'Norte' },
  { sigla: 'BA', nome: 'Bahia', regiao: 'Nordeste' },
  { sigla: 'CE', nome: 'Ceará', regiao: 'Nordeste' },
  { sigla: 'DF', nome: 'Distrito Federal', regiao: 'Centro-Oeste' },
  { sigla: 'ES', nome: 'Espírito Santo', regiao: 'Sudeste' },
  { sigla: 'GO', nome: 'Goiás', regiao: 'Centro-Oeste' },
  { sigla: 'MA', nome: 'Maranhão', regiao: 'Nordeste' },
  { sigla: 'MG', nome: 'Minas Gerais', regiao: 'Sudeste' },
  { sigla: 'MS', nome: 'Mato Grosso do Sul', regiao: 'Centro-Oeste' },
  { sigla: 'MT', nome: 'Mato Grosso', regiao: 'Centro-Oeste' },
  { sigla: 'PA', nome: 'Pará', regiao: 'Norte' },
  { sigla: 'PB', nome: 'Paraíba', regiao: 'Nordeste' },
  { sigla: 'PE', nome: 'Pernambuco', regiao: 'Nordeste' },
  { sigla: 'PI', nome: 'Piauí', regiao: 'Nordeste' },
  { sigla: 'PR', nome: 'Paraná', regiao: 'Sul' },
  { sigla: 'RJ', nome: 'Rio de Janeiro', regiao: 'Sudeste' },
  { sigla: 'RN', nome: 'Rio Grande do Norte', regiao: 'Nordeste' },
  { sigla: 'RO', nome: 'Rondônia', regiao: 'Norte' },
  { sigla: 'RR', nome: 'Roraima', regiao: 'Norte' },
  { sigla: 'RS', nome: 'Rio Grande do Sul', regiao: 'Sul' },
  { sigla: 'SC', nome: 'Santa Catarina', regiao: 'Sul' },
  { sigla: 'SE', nome: 'Sergipe', regiao: 'Nordeste' },
  { sigla: 'SP', nome: 'São Paulo', regiao: 'Sudeste' },
  { sigla: 'TO', nome: 'Tocantins', regiao: 'Norte' },
];

const UF_MAP = new Map<string, UfInfo>(BRAZILIAN_UFS.map((uf) => [uf.sigla, uf]));

export function normalizeUf(value: string): UfSigla | null {
  const upper = value.trim().toUpperCase();
  return UF_MAP.has(upper) ? (upper as UfSigla) : null;
}

export function isValidUf(value: string): value is UfSigla {
  return normalizeUf(value) !== null;
}

export function getUfInfo(uf: string): UfInfo | undefined {
  return UF_MAP.get(uf.trim().toUpperCase());
}

export function getUfName(uf: string): string {
  const upper = uf.trim().toUpperCase();
  return UF_MAP.get(upper)?.nome ?? upper;
}

/**
 * Converte uma string (ex: "PB,PE,RN" ou "ALL") ou lista de siglas em UFs válidas e deduplicadas.
 */
export function parseUfList(input: string | string[]): UfSigla[] {
  const rawTokens = Array.isArray(input)
    ? input.flatMap((item) => String(item).split(/[,;\s]+/))
    : String(input).split(/[,;\s]+/);

  const tokens = rawTokens.map((token) => token.trim().toUpperCase()).filter(Boolean);

  if (tokens.length === 0) {
    throw new Error('Informe ao menos uma UF válida (ex: PB, PE, SP ou ALL).');
  }

  if (tokens.some((token) => token === 'ALL' || token === 'TODOS' || token === 'BR')) {
    return [...UF_SIGLAS];
  }

  const invalid: string[] = [];
  const result: UfSigla[] = [];
  const seen = new Set<UfSigla>();

  for (const token of tokens) {
    const normalized = normalizeUf(token);
    if (!normalized) {
      invalid.push(token);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }

  if (invalid.length > 0) {
    throw new Error(`UF(s) inválida(s): ${invalid.join(', ')}. Use siglas brasileiras válidas ou ALL.`);
  }

  if (result.length === 0) {
    throw new Error('Informe ao menos uma UF válida.');
  }

  return result;
}
