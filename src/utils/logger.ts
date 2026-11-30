import { config } from '../config/env';

type Level = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function shouldLog(level: Level): boolean {
  return ORDER[level] >= ORDER[config.LOG_LEVEL];
}

/**
 * Logger estruturado: uma linha JSON por evento, fácil de ler no console
 * e de filtrar com ferramentas como `docker logs` + `jq`.
 */
function write(level: Level, message: string, context?: Record<string, unknown>): void {
  if (!shouldLog(level)) return;

  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    ...context,
  });

  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export const logger = {
  debug: (message: string, context?: Record<string, unknown>) => write('debug', message, context),
  info: (message: string, context?: Record<string, unknown>) => write('info', message, context),
  warn: (message: string, context?: Record<string, unknown>) => write('warn', message, context),
  error: (message: string, context?: Record<string, unknown>) => write('error', message, context),
};

export type Logger = typeof logger;
