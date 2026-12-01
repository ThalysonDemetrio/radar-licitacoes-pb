import axios from 'axios';
import { sleep } from './sleep';
import { logger } from './logger';

export interface RetryOptions {
  /** Número de tentativas extras após a primeira. */
  retries: number;
  /** Atraso base do backoff exponencial, em ms (2s, 4s, 8s...). */
  baseDelayMs?: number;
  /** Rótulo usado nos logs para identificar a operação. */
  label: string;
  /** Status HTTP adicionais que devem disparar nova tentativa (ex.: 422 transitório do PNCP). */
  retryStatuses?: number[];
}

/**
 * Erros transitórios valem nova tentativa: falha de rede, timeout, 429, 5xx
 * e eventuais status configurados explicitamente em retryStatuses.
 * Outros erros 4xx não são repetidos, pois não vão mudar.
 */
export function isRetryableError(error: unknown, retryStatuses?: number[]): boolean {
  if (axios.isAxiosError(error)) {
    if (!error.response) return true; // rede, DNS ou timeout
    const status = error.response.status;
    if (status === 429 || status >= 500) return true;
    if (retryStatuses && retryStatuses.includes(status)) return true;
    return false;
  }
  return false;
}

export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? 2000;
  let attempt = 0;

  for (;;) {
    try {
      return await operation();
    } catch (error) {
      const canRetry =
        attempt < options.retries && isRetryableError(error, options.retryStatuses);
      if (!canRetry) throw error;

      attempt += 1;
      const delay = baseDelayMs * 2 ** (attempt - 1);
      logger.warn('Falha transitória, nova tentativa agendada', {
        operation: options.label,
        attempt,
        maxRetries: options.retries,
        delayMs: delay,
        reason: describeError(error),
      });
      await sleep(delay);
    }
  }
}

/** Resume um erro em uma linha, sem vazar o corpo completo de resposta nos logs. */
export function describeError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    return status ? `HTTP ${status}` : `${error.code ?? 'NETWORK'}: ${error.message}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
