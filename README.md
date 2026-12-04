# Radar Licitações PB (TI)

Serviço que consulta diariamente a API pública de consulta do **PNCP** (Portal Nacional de Contratações Públicas) em busca de Pregões Eletrônicos e Dispensas de Licitação abertos na Paraíba e relacionados à área de TI. Cada oportunidade nova é enviada como alerta para um chat do Telegram.

## Como funciona

1. Calcula `dataFinal` (hoje + `PNCP_DATA_FINAL_DAYS`) e consulta `/contratacoes/proposta` para cada modalidade configurada (6 e 8), com `uf=PB`.
2. Percorre todas as páginas, com pausa entre elas (`PNCP_REQUEST_DELAY_MS`).
3. Filtra o campo `objetoCompra` por palavras-chave de TI e descarta termos de exclusão. As listas ficam em `src/config/keywords.ts`.
4. Ignora contratações já notificadas (chave `numeroControlePNCP` no SQLite).
5. Envia o alerta no Telegram e só então grava o registro. Se o envio falhar, a contratação será tentada na próxima varredura.

## Pré-requisitos

- Node.js 26 LTS (para desenvolvimento local; a versão exata do CI e do Docker está em `.nvmrc`), ou Docker com Compose (para produção).
- Uma conta no Telegram.

## 1. Criar o bot no @BotFather

1. No Telegram, abra uma conversa com **@BotFather**.
2. Envie `/newbot` e siga as instruções (nome e nome de usuário terminado em `bot`).
3. Ao final, o BotFather entrega um **token** no formato `123456789:AAH...`. Guarde-o; ele será o `TELEGRAM_BOT_TOKEN`.

## 2. Obter o CHAT_ID

**Para um chat privado:**
1. Abra uma conversa com o seu bot e envie qualquer mensagem (ex.: `/start`).
2. No navegador, acesse `https://api.telegram.org/bot<SEU_TOKEN>/getUpdates`.
3. No JSON retornado, localize `"chat":{"id": 123456789, ...}`. Esse número é o `TELEGRAM_CHAT_ID`.

**Para um grupo ou canal:**
1. Adicione o bot ao grupo. Em grupos, o bot precisa ter permissão para enviar mensagens. Em canais, adicione-o como administrador.
2. Envie uma mensagem no grupo (em grupos com privacidade ativa, mencione o bot, ex.: `@seu_bot oi`).
3. Consulte o `getUpdates` como acima. Grupos têm ID negativo (ex.: `-1001234567890`); use esse valor.

## 3. Configurar o `.env`

```bash
cp .env.example .env
```

Preencha pelo menos:

```env
TELEGRAM_BOT_TOKEN=123456789:AAH...
TELEGRAM_CHAT_ID=-1001234567890
```

Demais variáveis já têm valores padrão adequados. Veja a descrição de cada uma em `.env.example`.

## 4. Executar

### Opção A: Docker (recomendado para VPS)

```bash
docker compose up -d --build
docker compose logs -f radar
```

O banco SQLite fica em `./data/radar.db` no host, e o volume preserva o histórico entre reinícios.

Para forçar uma varredura imediata dentro do container:

```bash
docker compose run --rm radar node dist/cli/scan-now.js
```

### Opção B: Local (desenvolvimento)

```bash
npm install
npm run dev              # serviço com agendamento
npm run scan:now         # varredura imediata e encerra
```

Para produção local, compile e rode a versão construída:

```bash
npm run build
npm start
npm run scan:now:prod
```

### Opção C: Hospedagem Gratuita (GitHub Actions + GitHub Pages)

Não exige servidor nem cartão de crédito. O workflow em `.github/workflows/radar.yml` executa automaticamente às **08:30** e **14:30** (horário de Recife), salva o banco SQLite na branch `radar-state` e publica o painel web estático no GitHub Pages:

1. Crie um repositório no GitHub e envie o conteúdo da pasta `radar-licitacoes-pb` (incluindo a pasta oculta `.github/`).
2. *(Opcional)* Para receber alertas no Telegram, vá em **Settings → Secrets and variables → Actions → New repository secret** e cadastre `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`.
3. Para publicar o painel web, vá em **Settings → Pages**, em **Build and deployment → Source** selecione **GitHub Actions**.
4. Vá na aba **Actions**, selecione **Radar Licitações PB** e clique em **Run workflow** para rodar a primeira varredura imediatamente.

## Testes e qualidade

Os mesmos comandos rodam no CI (`.github/workflows/ci.yml`) em todo pull request e em push na `main`:

```bash
npm run typecheck        # tipos de src/, tests/ e packages/db
npm run lint             # ESLint com regras type-checked
npm test                 # testes unitários (Vitest)
```

Os testes ficam em `tests/` e rodam com `TZ=America/Recife` e `LOG_LEVEL=error` fixos, independentemente do `.env` local.

## Banco de dados (dev)

O SaaS vai usar PostgreSQL (ver `PLANO_TRANSICAO_SAAS.md`). As migrations ficam no pacote `packages/db` (`@licita/db`, Drizzle ORM), em `packages/db/migrations`. O app atual continua no SQLite. Requer Docker para o Postgres local.

```bash
docker compose -f deploy/docker-compose.yml up -d --wait   # Postgres em 127.0.0.1:5432
npm run db:migrate       # aplica as migrations (lê DATABASE_URL do ambiente ou do .env)
npm run test:db          # testes de integração; cada arquivo usa um banco temporário
```

O `DATABASE_URL` do `.env.example` já aponta para o Postgres do compose, que usa a senha de desenvolvimento `licita_dev`. Para outra senha, exporte `POSTGRES_PASSWORD` antes de subir o compose pela primeira vez e ajuste o `DATABASE_URL`. O Postgres só lê essa senha ao criar o volume: depois disso, troque com `ALTER USER` ou recrie o volume com `docker compose -f deploy/docker-compose.yml down -v`, o que apaga os dados. O `npm test` não precisa de Postgres; o `npm run test:db` falha com uma mensagem explícita se o `DATABASE_URL` não estiver definido. No CI, o job `db` roda as migrations e o `test:db` contra um Postgres de serviço.

## Agendamento

`CRON_SCHEDULES` aceita uma lista de expressões cron separadas por vírgula, avaliadas no fuso `TZ`. O padrão `30 8 * * *,30 14 * * *` executa às 08:30 e às 14:30 (horário de Recife).

Para executar apenas uma vez por dia, use `CRON_SCHEDULES=30 8 * * *`.

## Logs

Os logs são linhas JSON no stdout (erros no stderr). Exemplo do resumo ao fim de cada varredura:

```json
{"time":"...","level":"info","message":"Varredura concluída","analisadas":1240,"candidatas":12,"novas":3,"enviadas":3,"erros":0,"duracaoMs":84211}
```

Ao final de cada execução, o log informa total analisado, candidatas, novas, enviadas e erros.

## Estrutura do projeto

```
src/
├── config/        env.ts (validação com zod) · keywords.ts (listas editáveis)
├── services/      pncp-client · filter · telegram · scanner · alert-message
├── repositories/  contratacao.repository.ts (SQLite)
├── utils/         logger · retry · format · text · sleep
├── types/         pncp.types.ts
├── jobs/          cron.ts
├── cli/           scan-now.ts
└── index.ts       entrypoint
```

## Observações

- A API de consulta do PNCP não exige autenticação, mas pode ficar indisponível ocasionalmente. Erros transitórios são repetidos com backoff exponencial (2s, 4s, 8s), e o processo não é derrubado.
- Sobre `PNCP_DATA_FINAL_DAYS`: a API usa `dataFinal` como limite do prazo de propostas. O padrão de 90 dias cobre a maioria das contratações abertas. Ajuste conforme a sua necessidade.
- O filtro considera apenas contratações com situação "Divulgada" quando o campo vier preenchido, o que descarta suspensas, revogadas e anuladas.
- Links: o alerta traz o link oficial `https://pncp.gov.br/app/editais/{cnpj}/{ano}/{sequencial}`. Quando o campo `linkSistemaOrigem` estiver preenchido, ele aparece como segundo link.
