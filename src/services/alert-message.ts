import { getUfName } from '../config/ufs';
import type { PncpContratacao } from '../types/pncp.types';
import { escapeHtml, truncate } from '../utils/text';
import { buildPncpLink, formatBRL, formatDateTime, modalidadeLabel } from '../utils/format';

const MAX_OBJETO_LENGTH = 900;

/**
 * Monta o texto HTML do alerta no Telegram.
 * Dados vindos da API são sempre escapados antes de entrar no HTML.
 */
export function buildAlertMessage(
  contratacao: PncpContratacao,
  modalidadeCodigo: number,
  palavrasEncontradas: string[],
): string {
  const orgao = contratacao.orgaoEntidade?.razaoSocial ?? 'Não informado';
  const municipio = contratacao.unidadeOrgao?.municipioNome ?? 'Não informado';
  const uf = (contratacao.unidadeOrgao?.ufSigla ?? '').trim().toUpperCase();
  const localidade = uf ? `${municipio}/${uf}` : municipio;
  const tituloEstado = uf ? `${escapeHtml(getUfName(uf))} (${escapeHtml(uf)})` : '';

  const objeto = truncate(contratacao.objetoCompra.trim(), MAX_OBJETO_LENGTH);

  const linkPrincipal = buildPncpLink(
    contratacao.orgaoEntidade?.cnpj ?? '',
    contratacao.anoCompra,
    contratacao.sequencialCompra,
  );

  const linhas: string[] = [
    tituloEstado
      ? `🔔 <b>Nova oportunidade de TI — ${tituloEstado}</b>`
      : '🔔 <b>Nova oportunidade de TI</b>',
    '',
    `<b>Modalidade:</b> ${escapeHtml(modalidadeLabel(modalidadeCodigo, contratacao.modalidadeNome))}`,
    `<b>Órgão:</b> ${escapeHtml(orgao)}`,
    `<b>Município:</b> ${escapeHtml(localidade)}`,
    `<b>Objeto:</b> ${escapeHtml(objeto)}`,
    `<b>Valor total estimado:</b> ${escapeHtml(formatBRL(contratacao.valorTotalEstimado))}`,
    `<b>Encerramento das propostas:</b> ${escapeHtml(formatDateTime(contratacao.dataEncerramentoProposta))}`,
    `<b>Palavras-chave:</b> ${escapeHtml(palavrasEncontradas.join(', '))}`,
    '',
    `🔗 <a href="${escapeHtml(linkPrincipal)}">Abrir no PNCP</a>`,
  ];

  const linkOrigem = contratacao.linkSistemaOrigem?.trim();
  if (linkOrigem) {
    linhas.push(`🔗 <a href="${escapeHtml(linkOrigem)}">Link no Portal de Origem</a>`);
  }

  return linhas.join('\n');
}
