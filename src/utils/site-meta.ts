export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function buildRobotsTxt(siteUrl: string): string {
  const base = normalizeBaseUrl(siteUrl);
  return [
    'User-agent: *',
    'Allow: /',
    '',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

export function buildSitemapXml(siteUrl: string, lastmodIso: string): string {
  const base = normalizeBaseUrl(siteUrl);
  const lastmod = lastmodIso.slice(0, 10);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    '  <url>',
    `    <loc>${base}/</loc>`,
    `    <lastmod>${lastmod}</lastmod>`,
    '    <changefreq>daily</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
    '</urlset>',
    '',
  ].join('\n');
}

export interface LlmsTxtParams {
  siteUrl: string;
  repoUrl: string;
  actionsUrl: string;
  totalOportunidades: number;
  totalExclusivaMeEpp: number;
  generatedAt: string;
}

export function buildLlmsTxt(params: LlmsTxtParams): string {
  const siteUrl = normalizeBaseUrl(params.siteUrl);
  const repoUrl = normalizeBaseUrl(params.repoUrl);
  return [
    '# Radar Licitações TI — Brasil',
    '',
    '> Monitoramento contínuo de contratações públicas de Tecnologia da Informação no Brasil (iniciado com integração à API oficial do PNCP e preparado para múltiplos portais públicos), com leitura automática dos editais em PDF para identificar participação MEI, ME e EPP e requisitos.',
    '',
    '## Autor e Contexto',
    '- Autor: Thalyson Demetrio (IFPB — João Pessoa, PB, Brasil)',
    `- Código-fonte: ${repoUrl}`,
    `- Execuções automatizadas (GitHub Actions): ${params.actionsUrl}`,
    `- Painel público: ${siteUrl}/`,
    '',
    '## O que o projeto faz',
    '- Consulta diariamente (08:30 e 14:30, horário de Recife) as modalidades Pregão Eletrônico (código 6) e Dispensa Eletrônica (código 8) no PNCP.',
    '- Filtra objetos relacionados a Tecnologia da Informação (software, sistemas, suporte, infraestrutura, redes, nuvem, segurança, equipamentos) descartando falsos positivos.',
    '- Analisa cada edital combinando os metadados e itens dos portais com a leitura automática dos PDFs oficiais (Edital, Aviso de Contratação Direta e Termo de Referência) para identificar participação exclusiva MEI/ME/EPP, cota reservada, ampla concorrência, habilitação, atestados técnicos, balanço patrimonial, garantias e prazos.',
    '',
    '## Dados públicos disponíveis (JSON)',
    `- Resumo e palavras-chave monitoradas: ${siteUrl}/data/status.json`,
    `- Lista completa de oportunidades e detalhes extraídos dos editais: ${siteUrl}/data/contratacoes.json`,
    `- Histórico de varreduras: ${siteUrl}/data/historico.json`,
    '',
    '## Última atualização registrada',
    `- Gerado em: ${params.generatedAt}`,
    `- Oportunidades indexadas: ${params.totalOportunidades} (${params.totalExclusivaMeEpp} exclusivas para ME/EPP/MEI)`,
    '',
  ].join('\n');
}
