import 'dotenv/config';
import { z } from 'zod';
import { parseUfList, type UfSigla } from './ufs';

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const schema = z
  .object({
    TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
    TELEGRAM_CHAT_ID: z.string().optional().default(''),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),

    PNCP_UF: z.string().optional().default('PB'),
    PNCP_UFS: z.string().optional().default(''),
    PNCP_MODALIDADES: z
      .string()
      .default('6,8')
      .transform((value) =>
        value
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((item) => Number.isInteger(item) && item > 0),
      )
      .refine((list) => list.length > 0, 'PNCP_MODALIDADES precisa de ao menos um código'),
    PNCP_DATA_FINAL_DAYS: z.coerce.number().int().min(0).max(365).default(90),
    PNCP_PAGE_SIZE: z.coerce.number().int().min(10).max(50).default(50),
    PNCP_REQUEST_DELAY_MS: z.coerce.number().int().min(0).default(500),

    HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),
    HTTP_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),

    CRON_SCHEDULES: z
      .string()
      .default('30 8 * * *,30 14 * * *')
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .refine((list) => list.length > 0, 'CRON_SCHEDULES não pode ser vazio'),
    TZ: z.string().default('America/Recife'),
    RUN_ON_START: booleanFromString,

    DATABASE_PATH: z.string().default('./data/radar.db'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    RETENTION_EXPIRED_DAYS: z.coerce.number().int().min(0).max(90).default(0),
    RETENTION_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    RETENTION_HISTORY_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    RETENTION_HISTORY_MAX_ROWS: z.coerce.number().int().min(5).max(500).default(50),

    SCAN_MAX_PAGES_PER_MODALITY: z.coerce.number().int().min(0).max(200).default(10),
    SCAN_MAX_PDF_ANALYSES_PER_RUN: z.coerce.number().int().min(0).max(500).default(20),

    SITE_URL: z.string().optional().default('https://talinpk.github.io/radar-licitacoes-pb'),
    GITHUB_REPO_URL: z.string().optional().default('https://github.com/talinpk/radar-licitacoes-pb'),
    AUTHOR_LINKEDIN_URL: z.string().optional().default(''),
    CORS_ALLOWED_ORIGINS: z.string().optional().default(''),
  })
  .superRefine((data, ctx) => {
    const raw = data.PNCP_UFS.trim() || data.PNCP_UF.trim() || 'PB';
    try {
      parseUfList(raw);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [data.PNCP_UFS.trim() ? 'PNCP_UFS' : 'PNCP_UF'],
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })
  .transform((data) => {
    const raw = data.PNCP_UFS.trim() || data.PNCP_UF.trim() || 'PB';
    const pncpUfs: UfSigla[] = parseUfList(raw);
    return {
      ...data,
      PNCP_UFS: pncpUfs,
      PNCP_UF: pncpUfs[0] as UfSigla,
    };
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  // Falha cedo e com mensagem clara: configuração inválida não deve iniciar o serviço.
  throw new Error(`Configuração inválida no .env:\n${details}`);
}

export type AppConfig = z.infer<typeof schema>;

export const config: AppConfig = parsed.data;
