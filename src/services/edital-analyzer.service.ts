import pdfParse from 'pdf-parse/lib/pdf-parse';
import type {
  AceitacaoPorte,
  EditalArquivoResumo,
  EditalDetalhes,
  EditalItemResumo,
  EditalPorteResumo,
  PorteParticipacaoCodigo,
  RequisitoEdital,
  RequisitoFonte,
} from '../types/edital.types';
import type {
  PncpCompraArquivo,
  PncpCompraDetalhe,
  PncpCompraItem,
} from '../types/pncp.types';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';
import { normalizeText } from '../utils/text';
import { buildPncpArquivoUrl, parsePncpIdentifier, type PncpClient } from './pncp-client';

export interface AnalyzeEditalParams {
  numeroControlePNCP: string;
  linkPncp?: string | null;
  objetoCompra?: string | null;
  informacaoComplementar?: string | null;
}

interface ParsedPdfDocument {
  arquivo: PncpCompraArquivo;
  texto: string;
  paginas: number;
}

interface TextMatchInfo {
  matched: boolean;
  trecho: string | null;
}

function cleanWhitespace(text: string): string {
  return text.replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extrai um trecho legível do texto original ao redor do padrão encontrado.
 */
function extractSnippet(rawText: string, pattern: RegExp, radius = 120): string | null {
  const clean = cleanWhitespace(rawText);
  if (!clean) return null;

  const flags = pattern.flags.replace(/g/g, '');
  const re = new RegExp(pattern.source, flags);
  const match = re.exec(clean);
  if (!match || match.index === undefined) return null;

  const start = Math.max(0, match.index - radius);
  const end = Math.min(clean.length, match.index + match[0].length + radius);
  let snippet = clean.slice(start, end).trim();
  if (start > 0) snippet = `...${snippet}`;
  if (end < clean.length) snippet = `${snippet}...`;
  return snippet;
}

function findFirstMatch(sources: string[], patterns: RegExp[]): TextMatchInfo {
  for (const source of sources) {
    if (!source) continue;
    const normalized = normalizeText(source);
    for (const pattern of patterns) {
      if (pattern.test(normalized)) {
        // Tenta extrair trecho do texto original; se falhar por acentuação, extrai do normalizado.
        const trecho =
          extractSnippet(source, pattern) ??
          extractSnippet(normalized, pattern);
        return { matched: true, trecho };
      }
    }
  }
  return { matched: false, trecho: null };
}

function pickPriorityArquivos(arquivos: PncpCompraArquivo[]): PncpCompraArquivo[] {
  const ativos = arquivos.filter((a) => a.statusAtivo !== false);
  if (ativos.length === 0) return [];

  const scoreArquivo = (arq: PncpCompraArquivo, kind: 'edital' | 'tr'): number => {
    const tipo = normalizeText(arq.tipoDocumentoNome || arq.tipoDocumentoDescricao || '');
    const titulo = normalizeText(arq.titulo || '');
    let score = 0;

    if (kind === 'edital') {
      if (arq.tipoDocumentoId === 2 || tipo.includes('edital')) score += 100;
      if (arq.tipoDocumentoId === 1 || tipo.includes('aviso')) score += 85;
      if (titulo.includes('edital')) score += 40;
      if (titulo.includes('aviso')) score += 30;
      if (titulo.includes('retificad')) score += 20;
      if (titulo.includes('minuta') || titulo.includes('contrato')) score -= 30;
    } else {
      if (arq.tipoDocumentoId === 4 || tipo.includes('termo de refer')) score += 100;
      if (titulo.includes('termo de refer') || /\btr\b/.test(titulo)) score += 40;
      if (titulo.includes('anexo i')) score += 15;
    }

    return score + Math.min(arq.sequencialDocumento, 50) * 0.1;
  };

  const editalCandidates = [...ativos]
    .map((a) => ({ a, score: scoreArquivo(a, 'edital') }))
    .filter((entry) => entry.score >= 40)
    .sort((x, y) => y.score - x.score);

  const trCandidates = [...ativos]
    .map((a) => ({ a, score: scoreArquivo(a, 'tr') }))
    .filter((entry) => entry.score >= 40)
    .sort((x, y) => y.score - x.score);

  const selected: PncpCompraArquivo[] = [];
  if (editalCandidates.length > 0) {
    selected.push(editalCandidates[0].a);
  }
  if (trCandidates.length > 0) {
    const tr = trCandidates.find(
      (entry) => !selected.some((s) => s.sequencialDocumento === entry.a.sequencialDocumento),
    );
    if (tr) selected.push(tr.a);
  }

  if (selected.length === 0) {
    selected.push(ativos[0]);
  }

  return selected.slice(0, 2);
}

async function parsePdfQuietly(buffer: Buffer): Promise<{ text: string; numpages: number }> {
  const originalWarn = console.warn;
  console.warn = () => undefined;
  try {
    const parsed = await pdfParse(buffer);
    return {
      text: parsed.text || '',
      numpages: parsed.numpages || 0,
    };
  } finally {
    console.warn = originalWarn;
  }
}

const PATTERNS = {
  exclusivaMei: [
    /\bexclusiv[ao]s?\s+(?:para|a|aos?)\s+(?:o\s+)?(?:mei|microempreendedor(?:es)?\s+individuai?s?)\b/,
    /\bparticipacao\s+exclusiva\s+(?:de|para)\s+(?:mei|microempreendedor(?:es)?\s+individuai?s?)\b/,
    /\bdestinad[ao]\s+exclusivamente\s+(?:a|aos?|para)\s+(?:mei|microempreendedor(?:es)?\s+individuai?s?)\b/,
  ],
  exclusivaMeEpp: [
    /\bparticipacao\s+exclusiva\s+(?:de|para|a)?\s*(?:microempresas?|me\b)/,
    /\blicitacao\s+(?:e\s+)?exclusiva\s+(?:para|de|a)\s*(?:me|epp|microempresa)/,
    /\bexclusiv[ao]s?\s+(?:para|a|de)\s*(?:me\s*\/?\s*epp|epp\s*\/?\s*me|microempresas?\s+e\s+empresas?\s+de\s+pequeno\s+porte|microempresa)/,
    /\bdisputa\s+exclusiva\s+(?:para|de)\s*(?:me|epp|microempresa)/,
    /\bdestinad[ao]\s+exclusivamente\s+(?:a|para)\s*(?:microempresa|me\s*\/?\s*epp)/,
    /\bitens?\s+exclusivos?\s+(?:para|de)\s*(?:me|epp|microempresa)/,
    /\bcontrata[cç][aã]o\s+exclusiva\s+(?:de|para)\s*(?:me|epp|microempresa)/,
    /\bart\.?\s*48,?\s*(?:inciso\s*)?i\b[\s\S]{0,60}(?:exclusiv|microempresa|me\s*\/?\s*epp)/,
  ],
  cotaReservada: [
    /\bcota\s+reservada\b[\s\S]{0,80}(?:me|epp|microempresa|25%)/,
    /\b(?:cota|cotas)\s+(?:de\s+)?(?:ate\s+)?25%\s+(?:para|reservad)/,
    /\bitens?\s+(?:de\s+)?ampla\s+concorrencia\s+e\s+(?:itens?\s+)?exclusivos?\b/,
    /\b(?:cota\s+principal|ampla\s+participacao)[\s\S]{0,60}cota\s+reservada\b/,
  ],
  subcontratacaoMeEpp: [
    /\bsubcontratacao\s+compulsoria\s+(?:de|para)\s*(?:me|epp|microempresa)/,
    /\bexigencia\s+de\s+subcontratacao\s+(?:de|para)\s*(?:me|epp|microempresa)/,
  ],
  vedaMei: [
    /\b(?:vedada|proibida|nao\s+sera\s+permitida|impedida)\s+a?\s*participacao\s+(?:de|do)\s+(?:mei|microempreendedor\s+individual)\b/,
    /\bnao\s+(?:poderao|podem)\s+participar[\s\S]{0,50}\b(?:mei|microempreendedor\s+individual)\b/,
  ],
  mencionaMei: [
    /\bmicroempreendedor(?:es)?\s+individuai?s?\b/,
    /\bccmei\b/,
    /\bmei\b[\s\S]{0,40}(?:lc\s*123|lei\s*complementar\s*123|equiparad|microempresa|simples\s+nacional)/,
    /(?:microempresa|me\s*\/?\s*epp)[\s\S]{0,30}\bmei\b/,
  ],
  tratamentoDiferenciadoLc123: [
    /\blei\s+complementar\s*(?:n[°º.]?\s*)?123\s*\/\s*(?:20)?06\b/,
    /\btratamento\s+(?:juridico\s+)?diferenciado[\s\S]{0,60}(?:microempresa|epp|me)/,
    /\bempate\s+ficto\b/,
    /\bdireito\s+de\s+preferencia[\s\S]{0,50}(?:me|epp|microempresa)/,
  ],
  amplaConcorrencia: [
    /\bampla\s+concorrencia\b/,
    /\bampla\s+participacao\b/,
    /\bnao\s+se\s+aplica[\s\S]{0,40}(?:exclusiv|beneficio|art\.?\s*48)/,
  ],
  habilitacaoJuridica: [
    /\bhabilitacao\s+juridica\b/,
    /\bcontrato\s+social\b|\bestatuto\s+social\b|\brequerimento\s+de\s+empresario\b|\bccmei\b/,
  ],
  cnaeCompativel: [
    /\bcnae\b|\bramo\s+de\s+atividade\s+compativel\b|\bobjeto\s+social\s+compativel\b/,
  ],
  regularidadeFiscal: [
    /\bregularidade\s+fiscal\b|\bfiscal,?\s+social\s+e\s+trabalhista\b/,
    /\bfgts\b[\s\S]{0,60}\bcndt\b|\bcertidao\s+negativa\s+de\s+debitos\s+trabalhistas\b|\bsicaf\b/,
  ],
  atestadoTecnico: [
    /\batestado(?:s)?\s+de\s+capacidade\s+tecnica\b/,
    /\bqualificacao\s+tecnica\b[\s\S]{0,80}\batestado\b/,
    /\bcomprovacao\s+de\s+aptidao\s+(?:para\s+)?desempenho\b/,
  ],
  registroConselho: [
    /\bregistro\s+(?:ou\s+inscricao\s+)?(?:na\s+entidade\s+profissional|no\s+conselho|no\s+crea|no\s+crt|no\s+cra|no\s+crc)\b/,
    /\b(?:crea|crt|cra)\b[\s\S]{0,40}(?:registro|certidao|quitacao|responsavel\s+tecnico)/,
  ],
  balancoPatrimonial: [
    /\bbalanco\s+patrimonial\b/,
    /\bindice(?:s)?\s+(?:de\s+)?liquidez\s+(?:geral|corrente)\b/,
    /\bpatrimonio\s+liquido\s+minimo\b|\bcapital\s+social\s+minimo\b/,
  ],
  falencia: [
    /\bcertidao\s+negativa\s+de\s+(?:falencia|concordata|recuperacao\s+judicial)\b/,
    /\bqualificacao\s+economico[- ]?financeira\b/,
  ],
  consorcioVedado: [
    /\b(?:vedada|nao\s+sera\s+permitida|proibida)\s+a?\s*participacao\s+(?:de|em)\s+(?:empresas\s+em\s+)?consorcio\b/,
    /\bnao\s+poderao\s+participar[\s\S]{0,50}consorcio\b/,
  ],
  consorcioPermitido: [
    /\b(?:sera|e)\s+permitida\s+a?\s*participacao\s+(?:de|em)\s+(?:empresas\s+em\s+)?consorcio\b/,
    /\bempresas\s+reunidas\s+em\s+consorcio\b/,
  ],
  subcontratacaoVedada: [
    /\b(?:vedada|nao\s+sera\s+admitida|nao\s+sera\s+permitida|proibida)\s+a?\s*subcontratacao\b/,
  ],
  subcontratacaoPermitida: [
    /\b(?:sera|e)\s+(?:admitida|permitida)\s+a?\s*subcontratacao\b/,
  ],
  cooperativaVedada: [
    /\b(?:vedada|nao\s+sera\s+permitida|proibida)\s+a?\s*participacao\s+de\s+cooperativa/,
  ],
  cooperativaPermitida: [
    /\b(?:sera|e)\s+permitida\s+a?\s*participacao\s+de\s+cooperativa/,
  ],
  garantiaExigida: [
    /\bgarantia\s+(?:de\s+execucao|contratual|da\s+proposta)\b[\s\S]{0,60}(?:sera\s+exigida|devera\s+prestar|correspondente\s+a\s+\d+%|\d+%\s+do\s+valor)/,
    /\bexigida\s+(?:a\s+)?garantia\s+(?:contratual|de\s+execucao|da\s+proposta)\b/,
  ],
  garantiaDispensada: [
    /\bnao\s+havera\s+exigencia\s+(?:da|de)\s+garantia\b/,
    /\bdispensada\s+a?\s*(?:exigencia\s+de\s+)?garantia\b/,
  ],
  vistoriaObrigatoria: [
    /\b(?:vistoria|visita\s+tecnica)\s+(?:e\s+)?obrigatoria\b/,
    /\bobrigatoria\s+a?\s*(?:vistoria|visita\s+tecnica)\b/,
  ],
  vistoriaFacultativa: [
    /\b(?:vistoria|visita\s+tecnica)\s+(?:e\s+)?(?:facultativa|opcional)\b/,
    /\bfacultativa\s+a?\s*(?:vistoria|visita\s+tecnica)\b/,
  ],
  provaConceito: [
    /\bprova\s+de\s+conceito\b|\bamostra(?:s)?\b[\s\S]{0,50}(?:apresentar|avaliacao|teste)/,
  ],
  prazoVigencia: [
    /\bprazo\s+de\s+(?:entrega|execucao|vigencia)\b[\s\S]{0,60}\d+\s*(?:dias|meses|ano)/,
    /\bvigencia\s+(?:do\s+contrato\s+)?(?:sera\s+)?de\s+\d+\s*(?:dias|meses|ano)/,
  ],
};

/**
 * Analisa uma contratação do PNCP combinando dados estruturados da API
 * (/compras, /itens, /arquivos) com a leitura automática do texto dos PDFs do edital.
 */
export class EditalAnalyzerService {
  constructor(private readonly pncp: PncpClient) {}

  async analyze(params: AnalyzeEditalParams): Promise<EditalDetalhes | null> {
    const ids = parsePncpIdentifier(params.numeroControlePNCP, params.linkPncp);
    if (!ids) {
      logger.warn('Não foi possível extrair CNPJ/ano/sequencial do PNCP para analisar edital', {
        numeroControlePNCP: params.numeroControlePNCP,
      });
      return null;
    }

    const { cnpj, ano, sequencial } = ids;
    const avisosAnalise: string[] = [];

    const [detalheRes, itensRes, arquivosRes] = await Promise.allSettled([
      this.pncp.fetchCompraDetalhe(cnpj, ano, sequencial),
      this.pncp.fetchCompraItens(cnpj, ano, sequencial),
      this.pncp.fetchCompraArquivos(cnpj, ano, sequencial),
    ]);

    const detalhe: PncpCompraDetalhe | null =
      detalheRes.status === 'fulfilled' ? detalheRes.value : null;
    if (detalheRes.status === 'rejected') {
      avisosAnalise.push(`Detalhes da compra indisponíveis no PNCP (${describeError(detalheRes.reason)})`);
    }

    const itensRaw: PncpCompraItem[] =
      itensRes.status === 'fulfilled' ? itensRes.value : [];
    if (itensRes.status === 'rejected') {
      avisosAnalise.push(`Itens da compra indisponíveis no PNCP (${describeError(itensRes.reason)})`);
    }

    const arquivosRaw: PncpCompraArquivo[] =
      arquivosRes.status === 'fulfilled' ? arquivosRes.value : [];
    if (arquivosRes.status === 'rejected') {
      avisosAnalise.push(`Lista de arquivos indisponível no PNCP (${describeError(arquivosRes.reason)})`);
    }

    const priorityFiles = pickPriorityArquivos(arquivosRaw);
    const parsedDocs: ParsedPdfDocument[] = [];
    const docStatusMap = new Map<
      number,
      { analisadoPdf: boolean; paginasPdf: number | null; erroPdf: string | null }
    >();

    for (const arq of priorityFiles) {
      try {
        const buffer = await this.pncp.downloadArquivoPdf(
          cnpj,
          ano,
          sequencial,
          arq.sequencialDocumento,
        );
        const parsed = await parsePdfQuietly(buffer);
        const textoLimpo = parsed.text.trim();

        if (textoLimpo.length < 80) {
          const msg = 'PDF sem texto selecionável (possivelmente digitalizado/imagem)';
          docStatusMap.set(arq.sequencialDocumento, {
            analisadoPdf: false,
            paginasPdf: parsed.numpages || null,
            erroPdf: msg,
          });
          avisosAnalise.push(`${arq.titulo || arq.tipoDocumentoNome || 'Documento'}: ${msg}`);
          continue;
        }

        docStatusMap.set(arq.sequencialDocumento, {
          analisadoPdf: true,
          paginasPdf: parsed.numpages || null,
          erroPdf: null,
        });
        parsedDocs.push({
          arquivo: arq,
          texto: parsed.text,
          paginas: parsed.numpages,
        });
      } catch (error) {
        const reason = describeError(error);
        docStatusMap.set(arq.sequencialDocumento, {
          analisadoPdf: false,
          paginasPdf: null,
          erroPdf: reason,
        });
        avisosAnalise.push(
          `Não foi possível ler o PDF "${arq.titulo || arq.tipoDocumentoNome || `#${arq.sequencialDocumento}`}": ${reason}`,
        );
      }
    }

    const pdfTexts = parsedDocs.map((d) => d.texto);
    const metaTexts = [
      detalhe?.informacaoComplementar ?? params.informacaoComplementar ?? '',
      detalhe?.objetoCompra ?? params.objetoCompra ?? '',
      ...itensRaw.map((i) => `${i.descricao ?? ''} ${i.informacaoComplementar ?? ''}`),
    ].filter(Boolean);
    const allTexts = [...pdfTexts, ...metaTexts];

    const { porte, porteTrecho } = this.evaluatePorte(itensRaw, pdfTexts, metaTexts);
    const requisitos = this.extractRequisitos(
      porte,
      porteTrecho,
      detalhe,
      itensRaw,
      allTexts,
    );

    const itensResumo: EditalItemResumo[] = itensRaw.map((item) => ({
      numeroItem: item.numeroItem,
      descricao: item.descricao,
      quantidade: item.quantidade ?? null,
      unidadeMedida: item.unidadeMedida ?? null,
      valorUnitarioEstimado: item.valorUnitarioEstimado ?? null,
      valorTotal: item.valorTotal ?? null,
      tipoBeneficio: item.tipoBeneficio ?? null,
      tipoBeneficioNome: item.tipoBeneficioNome ?? null,
      criterioJulgamentoNome: item.criterioJulgamentoNome ?? null,
      orcamentoSigiloso: Boolean(item.orcamentoSigiloso),
    }));

    const arquivosResumo: EditalArquivoResumo[] = arquivosRaw
      .filter((a) => a.statusAtivo !== false)
      .map((a) => {
        const status = docStatusMap.get(a.sequencialDocumento);
        return {
          sequencialDocumento: a.sequencialDocumento,
          titulo: a.titulo?.trim() || a.tipoDocumentoNome?.trim() || `Documento ${a.sequencialDocumento}`,
          tipoDocumento: a.tipoDocumentoNome?.trim() || a.tipoDocumentoDescricao?.trim() || 'Documento',
          urlDownload: buildPncpArquivoUrl(cnpj, ano, sequencial, a.sequencialDocumento),
          dataPublicacao: a.dataPublicacaoPncp ?? null,
          analisadoPdf: status?.analisadoPdf ?? false,
          paginasPdf: status?.paginasPdf ?? null,
          erroPdf: status?.erroPdf ?? null,
        };
      });

    const primeiroCriterio = itensRaw.find((i) => i.criterioJulgamentoNome)?.criterioJulgamentoNome ?? null;
    const orcamentoSigiloso =
      detalhe?.orcamentoSigilosoCodigo === 2 ||
      itensRaw.some((i) => i.orcamentoSigiloso === true)
        ? true
        : detalhe?.orcamentoSigilosoCodigo === 1
          ? false
          : null;

    return {
      versao: 1,
      analisadoEm: new Date().toISOString(),
      porte,
      amparoLegal: detalhe?.amparoLegal?.nome ?? null,
      amparoLegalDescricao: detalhe?.amparoLegal?.descricao ?? null,
      modoDisputa: detalhe?.modoDisputaNome ?? null,
      tipoInstrumento: detalhe?.tipoInstrumentoConvocatorioNome ?? null,
      processo: detalhe?.processo ?? null,
      srp: typeof detalhe?.srp === 'boolean' ? detalhe.srp : null,
      orcamentoSigiloso,
      criterioJulgamento: primeiroCriterio,
      dataAberturaProposta: detalhe?.dataAberturaProposta ?? null,
      informacaoComplementar: detalhe?.informacaoComplementar ?? params.informacaoComplementar ?? null,
      requisitos,
      itens: itensResumo,
      totalItens: itensResumo.length,
      arquivos: arquivosResumo,
      pdfsLidos: parsedDocs.length,
      pdfsComErro: [...docStatusMap.values()].filter((s) => !s.analisadoPdf).length,
      avisosAnalise,
    };
  }

  private evaluatePorte(
    itens: PncpCompraItem[],
    pdfTexts: string[],
    metaTexts: string[],
  ): { porte: EditalPorteResumo; porteTrecho: string | null } {
    let itensExclusivosMeEpp = 0;
    let itensCotaReservada = 0;
    let itensSubcontratacao = 0;
    let itensAmpla = 0;

    for (const item of itens) {
      if (item.tipoBeneficio === 1) itensExclusivosMeEpp += 1;
      else if (item.tipoBeneficio === 2) itensSubcontratacao += 1;
      else if (item.tipoBeneficio === 3) itensCotaReservada += 1;
      else if (item.tipoBeneficio === 4 || item.tipoBeneficio === 5) itensAmpla += 1;
    }

    const totalItens = itens.length;
    const allTexts = [...pdfTexts, ...metaTexts];

    const matchExclusivaMei = findFirstMatch(allTexts, PATTERNS.exclusivaMei);
    const matchExclusivaMeEpp = findFirstMatch(allTexts, PATTERNS.exclusivaMeEpp);
    const matchCota = findFirstMatch(allTexts, PATTERNS.cotaReservada);
    const matchSub = findFirstMatch(allTexts, PATTERNS.subcontratacaoMeEpp);
    const matchVedaMei = findFirstMatch(allTexts, PATTERNS.vedaMei);
    const matchMencionaMei = findFirstMatch(allTexts, PATTERNS.mencionaMei);
    const matchLc123 = findFirstMatch(allTexts, PATTERNS.tratamentoDiferenciadoLc123);
    const matchAmpla = findFirstMatch(allTexts, PATTERNS.amplaConcorrencia);

    const aceitaMeiPadrao: AceitacaoPorte = matchVedaMei.matched ? 'nao' : 'sim';

    let codigo: PorteParticipacaoCodigo = 'NAO_IDENTIFICADO';
    let rotulo = 'Porte não identificado';
    let exclusivaMeEpp = false;
    let exclusivaMei = false;
    let cotaReservadaMeEpp = false;
    let aceitaMei: AceitacaoPorte = 'indefinido';
    let aceitaMe: AceitacaoPorte = 'indefinido';
    let aceitaEpp: AceitacaoPorte = 'indefinido';
    let fonte: RequisitoFonte = 'pncp';
    let observacao: string;
    let porteTrecho: string | null = null;

    if (matchExclusivaMei.matched) {
      codigo = 'EXCLUSIVA_MEI';
      rotulo = 'Exclusiva para MEI';
      exclusivaMeEpp = true;
      exclusivaMei = true;
      aceitaMei = 'sim';
      aceitaMe = 'nao';
      aceitaEpp = 'nao';
      fonte = totalItens > 0 ? 'pncp_e_pdf' : 'edital_pdf';
      porteTrecho = matchExclusivaMei.trecho;
      observacao = 'O texto do edital restringe a participação exclusivamente a Microempreendedor Individual (MEI).';
    } else if (totalItens > 0 && itensExclusivosMeEpp === totalItens) {
      codigo = 'EXCLUSIVA_ME_EPP';
      rotulo = 'Exclusiva ME / EPP';
      exclusivaMeEpp = true;
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = matchExclusivaMeEpp.matched ? 'pncp_e_pdf' : 'pncp';
      porteTrecho = matchExclusivaMeEpp.trecho;
      observacao =
        `Todos os ${totalItens} itens no PNCP estão marcados como "Participação exclusiva para ME/EPP".` +
        (matchVedaMei.matched
          ? ' Atenção: o edital menciona vedação ao MEI.'
          : ' MEI também costuma ser equiparado à ME pela LC 123/2006 (confira CNAE e limite de faturamento).');
    } else if (
      totalItens > 0 &&
      (itensCotaReservada > 0 || (itensExclusivosMeEpp > 0 && itensAmpla > 0))
    ) {
      codigo = 'COTA_RESERVADA_ME_EPP';
      rotulo = 'Mista (Cota / Itens ME e EPP + Ampla)';
      cotaReservadaMeEpp = true;
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = matchCota.matched || matchExclusivaMeEpp.matched ? 'pncp_e_pdf' : 'pncp';
      porteTrecho = matchCota.trecho ?? matchExclusivaMeEpp.trecho;
      observacao =
        `Dos ${totalItens} itens no PNCP: ${itensExclusivosMeEpp} exclusivos ME/EPP, ${itensCotaReservada} cota reservada e ${itensAmpla} ampla concorrência.`;
    } else if (totalItens > 0 && itensSubcontratacao > 0) {
      codigo = 'SUBCONTRATACAO_ME_EPP';
      rotulo = 'Exige subcontratação de ME/EPP';
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = matchSub.matched ? 'pncp_e_pdf' : 'pncp';
      porteTrecho = matchSub.trecho;
      observacao = `${itensSubcontratacao} item(ns) no PNCP exigem subcontratação de ME/EPP.`;
    } else if (matchExclusivaMeEpp.matched && !matchAmpla.matched && !matchCota.matched) {
      codigo = 'EXCLUSIVA_ME_EPP';
      rotulo = 'Exclusiva ME / EPP';
      exclusivaMeEpp = true;
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = totalItens > 0 ? 'pncp_e_pdf' : 'edital_pdf';
      porteTrecho = matchExclusivaMeEpp.trecho;
      observacao =
        'Regra de participação exclusiva para ME/EPP identificada diretamente no texto do edital' +
        (totalItens > 0 ? ' (mesmo com itens sem benefício marcado no cadastro do PNCP).' : '.') +
        (matchVedaMei.matched ? ' Atenção: há vedação ao MEI no texto.' : ' MEI equipara-se à ME pela LC 123/2006 quando compatível com o objeto.');
    } else if (matchCota.matched) {
      codigo = 'COTA_RESERVADA_ME_EPP';
      rotulo = 'Cota Reservada ME / EPP';
      cotaReservadaMeEpp = true;
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = totalItens > 0 ? 'pncp_e_pdf' : 'edital_pdf';
      porteTrecho = matchCota.trecho;
      observacao = 'O texto do edital prevê cota reservada ou itens exclusivos para ME/EPP combinados com ampla concorrência.';
    } else if (totalItens > 0 && itensAmpla > 0) {
      if (matchLc123.matched || matchMencionaMei.matched) {
        codigo = 'AMPLA_COM_PREFERENCIA_ME_EPP';
        rotulo = 'Ampla Concorrência (com preferência LC 123)';
        fonte = 'pncp_e_pdf';
        porteTrecho = matchLc123.trecho ?? matchMencionaMei.trecho;
        observacao =
          'Aberta à ampla concorrência no PNCP, com menção a tratamento diferenciado / preferência de desempate para ME/EPP/MEI (LC 123/2006) no edital.';
      } else {
        codigo = 'AMPLA_CONCORRENCIA';
        rotulo = 'Ampla Concorrência';
        fonte = matchAmpla.matched ? 'pncp_e_pdf' : 'pncp';
        porteTrecho = matchAmpla.trecho;
        observacao =
          `Os ${totalItens} itens no PNCP estão sem exclusividade (Sem benefício / Não se aplica), permitindo ampla participação.` +
          (matchVedaMei.matched ? ' Atenção: o texto menciona restrição ao MEI.' : '');
      }
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
    } else if (matchLc123.matched || matchMencionaMei.matched) {
      codigo = 'AMPLA_COM_PREFERENCIA_ME_EPP';
      rotulo = 'Ampla Concorrência (com preferência LC 123)';
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = 'edital_pdf';
      porteTrecho = matchLc123.trecho ?? matchMencionaMei.trecho;
      observacao = 'Edital menciona tratamento diferenciado da LC 123/2006 para ME/EPP/MEI sem indicar exclusividade total.';
    } else if (matchAmpla.matched) {
      codigo = 'AMPLA_CONCORRENCIA';
      rotulo = 'Ampla Concorrência';
      aceitaMei = aceitaMeiPadrao;
      aceitaMe = 'sim';
      aceitaEpp = 'sim';
      fonte = 'edital_pdf';
      porteTrecho = matchAmpla.trecho;
      observacao = 'Texto do edital indica ampla participação/concorrência.';
    } else {
      observacao =
        pdfTexts.length === 0
          ? 'Não foi possível ler o PDF do edital e os itens não indicam benefício exclusivo no PNCP.'
          : 'Não foi encontrada cláusula explícita de exclusividade para MEI/ME/EPP no PNCP nem no texto extraído.';
    }

    return {
      porte: {
        codigo,
        rotulo,
        exclusivaMeEpp,
        exclusivaMei,
        cotaReservadaMeEpp,
        aceitaMei,
        aceitaMe,
        aceitaEpp,
        fonte,
        observacao,
        itensExclusivosMeEpp,
        itensCotaReservada,
        itensSubcontratacao,
        itensAmpla,
        totalItens,
      },
      porteTrecho,
    };
  }

  private extractRequisitos(
    porte: EditalPorteResumo,
    porteTrecho: string | null,
    detalhe: PncpCompraDetalhe | null,
    itens: PncpCompraItem[],
    allTexts: string[],
  ): RequisitoEdital[] {
    const requisitos: RequisitoEdital[] = [];

    requisitos.push({
      categoria: 'Porte / Participação',
      titulo: porte.rotulo,
      status: porte.exclusivaMeEpp || porte.cotaReservadaMeEpp ? 'exigido' : 'informativo',
      resumo: porte.observacao,
      fonte: porte.fonte,
      trecho: porteTrecho,
    });

    const matchVedaMei = findFirstMatch(allTexts, PATTERNS.vedaMei);
    const matchMencionaMei = findFirstMatch(allTexts, PATTERNS.mencionaMei);
    if (matchVedaMei.matched) {
      requisitos.push({
        categoria: 'Porte / Participação',
        titulo: 'Participação de MEI vedada',
        status: 'vedado',
        resumo: 'O texto do edital contém restrição expressa à participação de Microempreendedor Individual (MEI).',
        fonte: 'edital_pdf',
        trecho: matchVedaMei.trecho,
      });
    } else if (matchMencionaMei.matched) {
      requisitos.push({
        categoria: 'Porte / Participação',
        titulo: 'MEI previsto / aceito no edital',
        status: 'permitido',
        resumo: 'O edital cita expressamente Microempreendedor Individual (MEI / CCMEI) nas regras de participação ou habilitação.',
        fonte: 'edital_pdf',
        trecho: matchMencionaMei.trecho,
      });
    }

    const habJur = findFirstMatch(allTexts, PATTERNS.habilitacaoJuridica);
    if (habJur.matched) {
      requisitos.push({
        categoria: 'Habilitação Jurídica',
        titulo: 'Documentação jurídica exigida',
        status: 'exigido',
        resumo: 'Exige comprovação de constituição jurídica (Contrato Social, Requerimento de Empresário ou CCMEI, conforme o porte).',
        fonte: 'edital_pdf',
        trecho: habJur.trecho,
      });
    }

    const cnae = findFirstMatch(allTexts, PATTERNS.cnaeCompativel);
    if (cnae.matched) {
      requisitos.push({
        categoria: 'Habilitação Jurídica',
        titulo: 'CNAE / Ramo de atividade compatível',
        status: 'exigido',
        resumo: 'Exige objeto social ou CNAE compatível com os serviços/itens licitados.',
        fonte: 'edital_pdf',
        trecho: cnae.trecho,
      });
    }

    const fiscal = findFirstMatch(allTexts, PATTERNS.regularidadeFiscal);
    if (fiscal.matched) {
      requisitos.push({
        categoria: 'Regularidade Fiscal',
        titulo: 'Regularidade Fiscal, Social e Trabalhista',
        status: 'exigido',
        resumo: 'Exige certidões negativas/positivas com efeito de negativa (Receita Federal, FGTS, CNDT, Fazenda Estadual/Municipal ou SICAF).',
        fonte: 'edital_pdf',
        trecho: fiscal.trecho,
      });
    }

    const atestado = findFirstMatch(allTexts, PATTERNS.atestadoTecnico);
    if (atestado.matched) {
      requisitos.push({
        categoria: 'Qualificação Técnica',
        titulo: 'Atestado de Capacidade Técnica',
        status: 'exigido',
        resumo: 'Exige comprovação de aptidão anterior compatível por meio de atestado(s) de capacidade técnica.',
        fonte: 'edital_pdf',
        trecho: atestado.trecho,
      });
    }

    const conselho = findFirstMatch(allTexts, PATTERNS.registroConselho);
    if (conselho.matched) {
      requisitos.push({
        categoria: 'Qualificação Técnica',
        titulo: 'Registro em Conselho Profissional',
        status: 'exigido',
        resumo: 'Menciona exigência de registro/inscrição em conselho profissional competente (CREA, CRT, CRA ou equivalente).',
        fonte: 'edital_pdf',
        trecho: conselho.trecho,
      });
    }

    const balanco = findFirstMatch(allTexts, PATTERNS.balancoPatrimonial);
    if (balanco.matched) {
      requisitos.push({
        categoria: 'Econômico-Financeira',
        titulo: 'Balanço Patrimonial / Índices Contábeis',
        status: 'exigido',
        resumo: 'Menciona balanço patrimonial, índices contábeis ou patrimônio líquido mínimo (verifique dispensa legal para MEI/ME quando aplicável).',
        fonte: 'edital_pdf',
        trecho: balanco.trecho,
      });
    }

    const falencia = findFirstMatch(allTexts, PATTERNS.falencia);
    if (falencia.matched) {
      requisitos.push({
        categoria: 'Econômico-Financeira',
        titulo: 'Certidão de Falência / Recuperação Judicial',
        status: 'exigido',
        resumo: 'Exige certidão negativa de falência, recuperação judicial ou qualificação econômico-financeira.',
        fonte: 'edital_pdf',
        trecho: falencia.trecho,
      });
    }

    const consVed = findFirstMatch(allTexts, PATTERNS.consorcioVedado);
    const consPerm = findFirstMatch(allTexts, PATTERNS.consorcioPermitido);
    if (consVed.matched) {
      requisitos.push({
        categoria: 'Participação',
        titulo: 'Consórcio vedado',
        status: 'vedado',
        resumo: 'Não permite participação de empresas reunidas em consórcio.',
        fonte: 'edital_pdf',
        trecho: consVed.trecho,
      });
    } else if (consPerm.matched) {
      requisitos.push({
        categoria: 'Participação',
        titulo: 'Consórcio permitido',
        status: 'permitido',
        resumo: 'Permite participação de empresas reunidas em consórcio.',
        fonte: 'edital_pdf',
        trecho: consPerm.trecho,
      });
    }

    const subVed = findFirstMatch(allTexts, PATTERNS.subcontratacaoVedada);
    const subPerm = findFirstMatch(allTexts, PATTERNS.subcontratacaoPermitida);
    if (subVed.matched) {
      requisitos.push({
        categoria: 'Execução',
        titulo: 'Subcontratação vedada',
        status: 'vedado',
        resumo: 'Veda a subcontratação do objeto contratado.',
        fonte: 'edital_pdf',
        trecho: subVed.trecho,
      });
    } else if (subPerm.matched) {
      requisitos.push({
        categoria: 'Execução',
        titulo: 'Subcontratação permitida',
        status: 'permitido',
        resumo: 'Admite subcontratação parcial conforme limites do edital.',
        fonte: 'edital_pdf',
        trecho: subPerm.trecho,
      });
    }

    const coopVed = findFirstMatch(allTexts, PATTERNS.cooperativaVedada);
    const coopPerm = findFirstMatch(allTexts, PATTERNS.cooperativaPermitida);
    if (coopVed.matched) {
      requisitos.push({
        categoria: 'Participação',
        titulo: 'Cooperativas vedadas',
        status: 'vedado',
        resumo: 'Veda a participação de cooperativas.',
        fonte: 'edital_pdf',
        trecho: coopVed.trecho,
      });
    } else if (coopPerm.matched) {
      requisitos.push({
        categoria: 'Participação',
        titulo: 'Cooperativas permitidas',
        status: 'permitido',
        resumo: 'Permite a participação de cooperativas.',
        fonte: 'edital_pdf',
        trecho: coopPerm.trecho,
      });
    }

    const garExig = findFirstMatch(allTexts, PATTERNS.garantiaExigida);
    const garDisp = findFirstMatch(allTexts, PATTERNS.garantiaDispensada);
    if (garExig.matched) {
      requisitos.push({
        categoria: 'Garantia',
        titulo: 'Garantia de Proposta / Execução exigida',
        status: 'exigido',
        resumo: 'Prevê exigência de garantia contratual ou de proposta.',
        fonte: 'edital_pdf',
        trecho: garExig.trecho,
      });
    } else if (garDisp.matched) {
      requisitos.push({
        categoria: 'Garantia',
        titulo: 'Garantia contratual dispensada',
        status: 'informativo',
        resumo: 'Edital dispensa exigência de garantia de execução/proposta.',
        fonte: 'edital_pdf',
        trecho: garDisp.trecho,
      });
    }

    const vistObrig = findFirstMatch(allTexts, PATTERNS.vistoriaObrigatoria);
    const vistFac = findFirstMatch(allTexts, PATTERNS.vistoriaFacultativa);
    if (vistObrig.matched) {
      requisitos.push({
        categoria: 'Vistoria',
        titulo: 'Vistoria / Visita Técnica obrigatória',
        status: 'exigido',
        resumo: 'Exige visita técnica ou vistoria prévia obrigatória.',
        fonte: 'edital_pdf',
        trecho: vistObrig.trecho,
      });
    } else if (vistFac.matched) {
      requisitos.push({
        categoria: 'Vistoria',
        titulo: 'Vistoria / Visita Técnica facultativa',
        status: 'facultativo',
        resumo: 'A vistoria prévia é facultativa (pode ser substituída por declaração de pleno conhecimento).',
        fonte: 'edital_pdf',
        trecho: vistFac.trecho,
      });
    }

    const poc = findFirstMatch(allTexts, PATTERNS.provaConceito);
    if (poc.matched) {
      requisitos.push({
        categoria: 'Avaliação Técnica',
        titulo: 'Prova de Conceito (PoC) / Amostra',
        status: 'exigido',
        resumo: 'Prevê demonstração técnica, prova de conceito (PoC) ou apresentação de amostra.',
        fonte: 'edital_pdf',
        trecho: poc.trecho,
      });
    }

    const prazo = findFirstMatch(allTexts, PATTERNS.prazoVigencia);
    if (prazo.matched) {
      requisitos.push({
        categoria: 'Prazos',
        titulo: 'Prazo de Entrega / Vigência informado',
        status: 'informativo',
        resumo: 'Define prazos específicos de entrega, execução ou vigência contratual.',
        fonte: 'edital_pdf',
        trecho: prazo.trecho,
      });
    }

    if (detalhe?.srp === true) {
      requisitos.push({
        categoria: 'Modalidade / Regime',
        titulo: 'Sistema de Registro de Preços (SRP)',
        status: 'informativo',
        resumo: 'Licitação processada por Ata de Registro de Preços (contratação sob demanda).',
        fonte: 'pncp',
      });
    }

    const sigiloso =
      detalhe?.orcamentoSigilosoCodigo === 2 ||
      itens.some((i) => i.orcamentoSigiloso === true);
    if (sigiloso) {
      requisitos.push({
        categoria: 'Orçamento',
        titulo: 'Orçamento sigiloso',
        status: 'informativo',
        resumo: 'O valor estimado está marcado como sigiloso no PNCP (divulgado apenas após a fase de lances/julgamento).',
        fonte: 'pncp',
      });
    }

    return requisitos;
  }
}
