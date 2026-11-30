import cron, { ScheduledTask } from 'node-cron';
import { config } from '../config/env';
import type { ScannerService } from '../services/scanner.service';
import { logger } from '../utils/logger';

/**
 * Agenda as varreduras conforme CRON_SCHEDULES, no fuso TZ.
 * Se uma execução ainda estiver em andamento quando a próxima disparar, a nova é pulada.
 */
export function scheduleScans(scanner: ScannerService): ScheduledTask[] {
  let emExecucao = false;

  const executar = async (origem: string): Promise<void> => {
    if (emExecucao) {
      logger.warn('Varredura anterior ainda em andamento; execução pulada', { origem });
      return;
    }
    emExecucao = true;
    try {
      await scanner.run();
    } catch (error) {
      logger.error('Erro inesperado durante a varredura agendada', {
        origem,
        reason: error instanceof Error ? error.message : String(error),
      });
    } finally {
      emExecucao = false;
    }
  };

  return config.CRON_SCHEDULES.map((expression) => {
    if (!cron.validate(expression)) {
      throw new Error(`Expressão cron inválida em CRON_SCHEDULES: "${expression}"`);
    }

    logger.info('Agendamento registrado', { expression, timezone: config.TZ });

    return cron.schedule(expression, () => void executar(`cron:${expression}`), {
      timezone: config.TZ,
      scheduled: true,
    });
  });
}
