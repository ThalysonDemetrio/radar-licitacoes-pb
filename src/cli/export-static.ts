import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/env';
import { EXCLUDE_KEYWORDS, INCLUDE_KEYWORDS } from '../config/keywords';
import { ContratacaoRepository } from '../repositories/contratacao.repository';
import { TelegramService } from '../services/telegram.service';
import { logger } from '../utils/logger';
import { describeError } from '../utils/retry';
import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  normalizeBaseUrl,
} from '../utils/site-meta';

/**
 * Exporta o painel web como site estático (HTML + JSON) para publicação no GitHub Pages.
 * Uso: npm run export:site  (em produção: npm run export:site:prod)
 */
async function main(): Promise<void> {
  const outDir = process.env.STATIC_OUT_DIR
    ? path.resolve(process.env.STATIC_OUT_DIR)
    : path.resolve(process.cwd(), 'site');
  const dataDir = path.join(outDir, 'data');

  const repository = new ContratacaoRepository();

  try {
    const telegram = new TelegramService();
    const summaryStats = repository.getSummaryStats();
    const items = repository.listContratacoes({ limit: 2000 });
    const history = repository.listScanHistory(25);

    const githubRepository = process.env.GITHUB_REPOSITORY?.trim();
    const githubServerUrl = normalizeBaseUrl(process.env.GITHUB_SERVER_URL?.trim() || 'https://github.com');
    const repoUrl = githubRepository
      ? `${githubServerUrl}/${githubRepository}`
      : normalizeBaseUrl(config.GITHUB_REPO_URL);
    const actionsUrl = `${repoUrl}/actions/workflows/radar.yml`;

    let siteUrl = normalizeBaseUrl(config.SITE_URL);
    if (githubRepository && githubRepository.includes('/')) {
      const [owner, repo] = githubRepository.split('/');
      if (owner && repo) {
        siteUrl = `https://${owner}.github.io/${repo}`;
      }
    }

    const generatedAt = new Date().toISOString();
    const authorLinkedInUrl = config.AUTHOR_LINKEDIN_URL.trim() || null;

    const dashboardSrcPath = path.resolve(process.cwd(), 'src', 'web', 'dashboard.html');
    const dashboardHtml = fs.readFileSync(dashboardSrcPath, 'utf-8');
    if (!dashboardHtml.includes('</head>')) {
      throw new Error(`Tag </head> não encontrada em ${dashboardSrcPath}`);
    }

    const staticHtml = dashboardHtml.replace(
      '</head>',
      '  <script>window.__RADAR_STATIC__ = true;</script>\n</head>',
    );

    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf-8');
    fs.writeFileSync(path.join(outDir, 'index.html'), staticHtml, 'utf-8');
    fs.writeFileSync(path.join(outDir, 'robots.txt'), buildRobotsTxt(siteUrl), 'utf-8');
    fs.writeFileSync(path.join(outDir, 'sitemap.xml'), buildSitemapXml(siteUrl, generatedAt), 'utf-8');
    fs.writeFileSync(
      path.join(outDir, 'llms.txt'),
      buildLlmsTxt({
        siteUrl,
        repoUrl,
        actionsUrl,
        totalOportunidades: summaryStats.totalOportunidades,
        totalExclusivaMeEpp: summaryStats.totalExclusivaMeEpp,
        generatedAt,
      }),
      'utf-8',
    );

    fs.writeFileSync(
      path.join(dataDir, 'status.json'),
      JSON.stringify(
        {
          staticMode: true,
          generatedAt,
          repoUrl,
          actionsUrl,
          authorLinkedInUrl,
          telegramConfigured: telegram.isConfigured(),
          uf: config.PNCP_UF,
          modalidades: config.PNCP_MODALIDADES,
          cronSchedules: config.CRON_SCHEDULES,
          isScanning: false,
          progress: null,
          summaryStats,
          keywords: {
            include: INCLUDE_KEYWORDS,
            exclude: EXCLUDE_KEYWORDS,
          },
        },
        null,
        2,
      ),
      'utf-8',
    );

    fs.writeFileSync(
      path.join(dataDir, 'contratacoes.json'),
      JSON.stringify({ items, total: items.length }, null, 2),
      'utf-8',
    );

    fs.writeFileSync(
      path.join(dataDir, 'historico.json'),
      JSON.stringify({ items: history }, null, 2),
      'utf-8',
    );

    logger.info('Painel estático exportado', {
      outDir,
      totalOportunidades: items.length,
      totalHistorico: history.length,
    });
  } finally {
    repository.close();
  }
}

main().catch((error: unknown) => {
  logger.error('Falha ao exportar painel estático', { reason: describeError(error) });
  process.exitCode = 1;
});
