/**
 * Normaliza texto para comparação: remove acentos, converte para minúsculas
 * e colapsa espaços. Ex.: "Manutenção  de Computadores" -> "manutencao de computadores".
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Escapa caracteres especiais de HTML para uso no parse_mode HTML do Telegram. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Corta um texto no limite informado, adicionando reticências quando necessário. */
export function truncate(input: string, maxLength: number): string {
  if (input.length <= maxLength) return input;
  return `${input.slice(0, maxLength - 1).trimEnd()}…`;
}
