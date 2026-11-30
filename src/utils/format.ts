import { config } from '../config/env';

const SIGILOSO = 'Sigiloso/Não informado';

/** Formata um valor em reais (ex.: 12345.6 -> "R$ 12.345,60"). */
export function formatBRL(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return SIGILOSO;
  }
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
}

/**
 * Formata a data de encerramento como DD/MM/YYYY HH:mm.
 *
 * O PNCP costuma devolver horário local sem fuso (ex.: "2026-11-30T09:00:00").
 * Para não haver deslocamento de horário no servidor, os componentes são lidos
 * diretamente da string quando ela segue o padrão ISO. Só usa Date como fallback.
 */
export function formatDateTime(isoLike: string | null | undefined): string {
  if (!isoLike) return 'Não informado';

  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(isoLike);
  if (match) {
    const [, year, month, day, hour, minute] = match;
    return `${day}/${month}/${year} ${hour}:${minute}`;
  }

  const date = new Date(isoLike);
  if (Number.isNaN(date.getTime())) return 'Não informado';

  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: config.TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

/** Data de hoje mais N dias, no formato YYYYMMDD, respeitando o fuso configurado. */
export function computeDataFinal(daysAhead: number, timeZone: string): string {
  const now = new Date();
  const todayParts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now); // "YYYY-MM-DD"

  const [year, month, day] = todayParts.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1, day + daysAhead));

  const yyyy = target.getUTCFullYear();
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(target.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

/** Monta o link oficial de um edital no Portal PNCP. */
export function buildPncpLink(cnpj: string, ano: number, sequencial: number): string {
  const cleanCnpj = cnpj.replace(/\D/g, '');
  return `https://pncp.gov.br/app/editais/${cleanCnpj}/${ano}/${sequencial}`;
}

/** Rótulo legível para os códigos de modalidade usados no projeto. */
export function modalidadeLabel(code: number, fallbackName?: string | null): string {
  switch (code) {
    case 6:
      return 'Pregão Eletrônico';
    case 8:
      return 'Dispensa Eletrônica';
    default:
      return fallbackName ?? `Modalidade ${code}`;
  }
}
