import { EXCLUDE_KEYWORDS, INCLUDE_KEYWORDS } from '../config/keywords';
import type { PncpContratacao } from '../types/pncp.types';
import { normalizeText } from '../utils/text';

export interface FilterResult {
  aprovado: boolean;
  /** Termos de inclusão encontrados no objeto (para exibir no alerta). */
  palavrasEncontradas: string[];
  /** Motivo quando reprovado, útil para depuração. */
  motivo?: 'situacao' | 'excluida' | 'sem_palavra_chave';
}

/** Escapa caracteres de expressão regular. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Cria um matcher de palavra/expressão inteira sobre texto já normalizado.
 * Ex.: o termo "ti" casa com "suporte de ti" e não casa com "criteriosa".
 */
function buildMatcher(term: string): RegExp {
  const normalized = normalizeText(term);
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(normalized)}([^a-z0-9]|$)`);
}

const includeMatchers = INCLUDE_KEYWORDS.map((term) => ({
  term: normalizeText(term),
  regex: buildMatcher(term),
}));

const excludeMatchers = EXCLUDE_KEYWORDS.map((term) => buildMatcher(term));

const HARDWARE_PURCHASE_PATTERNS: readonly RegExp[] = [
  /\b(aquisicao|fornecimento)\b[^.;]{0,60}\b(equipamentos de informatica|notebooks|microcomputadores|impressoras|perifericos|suprimentos de informatica|nobreaks?)\b/,
];

export class FilterService {
  /**
   * Decide se uma contratação interessa ao radar.
   * Regras: situação precisa ser "Divulgada" (quando informada),
   * não pode conter termos de exclusão nem padrões de compra de hardware/itens físicos,
   * e precisa conter ao menos um termo de inclusão.
   */
  evaluate(contratacao: PncpContratacao): FilterResult {
    const situacao = contratacao.situacaoCompraNome;
    if (situacao && !/divulgad/i.test(situacao)) {
      return { aprovado: false, palavrasEncontradas: [], motivo: 'situacao' };
    }

    const texto = normalizeText(contratacao.objetoCompra ?? '');

    if (
      excludeMatchers.some((regex) => regex.test(texto)) ||
      HARDWARE_PURCHASE_PATTERNS.some((regex) => regex.test(texto))
    ) {
      return { aprovado: false, palavrasEncontradas: [], motivo: 'excluida' };
    }

    const palavrasEncontradas = includeMatchers
      .filter(({ regex }) => regex.test(texto))
      .map(({ term }) => term);

    if (palavrasEncontradas.length === 0) {
      return { aprovado: false, palavrasEncontradas: [], motivo: 'sem_palavra_chave' };
    }

    return { aprovado: true, palavrasEncontradas };
  }
}
