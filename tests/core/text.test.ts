import { describe, expect, it } from 'vitest';
import { escapeHtml, normalizeText, truncate } from '../../src/utils/text';

describe('normalizeText', () => {
  it('remove acentos, converte para minúsculas e colapsa espaços', () => {
    expect(normalizeText('Manutenção  de Computadores')).toBe('manutencao de computadores');
  });

  it('remove espaços, tabulações e quebras de linha nas pontas e no meio', () => {
    expect(normalizeText('  \tAQUISIÇÃO\n\nde   SOFTWARE  ')).toBe('aquisicao de software');
  });

  it('remove cedilha, til e trema', () => {
    expect(normalizeText('Açaí Pão Lingüiça')).toBe('acai pao linguica');
  });

  it('preserva pontuação e dígitos', () => {
    expect(normalizeText('Lote 01: R$ 1.500,00 (TI)')).toBe('lote 01: r$ 1.500,00 (ti)');
  });

  it('devolve string vazia para entrada vazia ou só com espaços', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText('   \n ')).toBe('');
  });
});

describe('escapeHtml', () => {
  it('escapa &, <, > e aspas duplas', () => {
    expect(escapeHtml('<a href="x">P&D</a>')).toBe('&lt;a href=&quot;x&quot;&gt;P&amp;D&lt;/a&gt;');
  });

  it('escapa o & antes dos demais, sem escapar duas vezes', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
  });

  it('não escapa aspas simples', () => {
    expect(escapeHtml("it's")).toBe("it's");
  });

  it('mantém texto sem caracteres especiais', () => {
    expect(escapeHtml('Prefeitura de João Pessoa')).toBe('Prefeitura de João Pessoa');
  });
});

describe('truncate', () => {
  it('mantém o texto quando cabe no limite', () => {
    expect(truncate('abcde', 5)).toBe('abcde');
    expect(truncate('abc', 10)).toBe('abc');
  });

  it('corta e acrescenta reticências, ocupando exatamente o limite', () => {
    const result = truncate('abcdefghij', 5);
    expect(result).toBe('abcd…');
    expect(result).toHaveLength(5);
  });

  it('remove espaços finais antes das reticências', () => {
    expect(truncate('abc   defgh', 6)).toBe('abc…');
  });

  it('com limite 1 devolve só as reticências', () => {
    expect(truncate('abc', 1)).toBe('…');
  });
});
