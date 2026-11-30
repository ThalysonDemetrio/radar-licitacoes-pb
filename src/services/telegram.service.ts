import axios from 'axios';
import { config } from '../config/env';
import { withRetry } from '../utils/retry';

const TELEGRAM_API = 'https://api.telegram.org';

export interface TelegramMessageOptions {
  text: string;
}

/**
 * Envio de mensagens via Bot API (HTTP direto, sem dependência extra).
 * Usa parse_mode HTML. Quem monta o texto deve escapar os dados dinâmicos.
 */
export class TelegramService {
  private readonly url: string;

  constructor() {
    this.url = `${TELEGRAM_API}/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`;
  }

  /** Indica se o token e o chat_id do Telegram estão configurados. */
  isConfigured(): boolean {
    return Boolean(config.TELEGRAM_BOT_TOKEN.trim() && config.TELEGRAM_CHAT_ID.trim());
  }

  /** Lança erro se o envio falhar após as tentativas. */
  async sendMessage({ text }: TelegramMessageOptions): Promise<void> {
    if (!this.isConfigured()) {
      return;
    }

    await withRetry(
      () =>
        axios.post(
          this.url,
          {
            chat_id: config.TELEGRAM_CHAT_ID,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          },
          { timeout: config.HTTP_TIMEOUT_MS },
        ),
      { retries: config.HTTP_MAX_RETRIES, label: 'telegram:sendMessage' },
    );
  }
}
