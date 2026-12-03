# Plano de Transição para SaaS Comercial

> Documento consolidado de auditoria técnica, modelo de negócio, arquitetura multi-tenant, compliance e roadmap de execução para transformar o projeto **Radar Licitações PB** em um SaaS B2B nacional multissegmento.

---

## Sumário

1. [Visão Geral & Posicionamento](#1-vis%C3%A3o-geral--posicionamento)
2. [Auditoria do Código Atual](#2-auditoria-do-c%C3%B3digo-atual)
3. [Modelo de Negócio, Planos e Precificação](#3-modelo-de-neg%C3%B3cio-planos-e-precifica%C3%A7%C3%A3o)
4. [Estratégia de IA e Onboarding](#4-estrat%C3%A9gia-de-ia-e-onboarding)
5. [Arquitetura Técnica & Multi-Tenancy](#5-arquitetura-t%C3%A9cnica--multi-tenancy)
6. [Modelagem do Banco, Permissões e Contratos de API](#6-modelagem-do-banco-permiss%C3%B5es-e-contratos-de-api)
7. [Compliance e Requisitos Jurídicos](#7-compliance-e-requisitos-jur%C3%ADdicos)
8. [Roadmap de Execução](#8-roadmap-de-execu%C3%A7%C3%A3o)

---

## 1. Visão Geral & Posicionamento

### Transição de Produto
- **Estado atual**: ferramenta pessoal single-user focada em licitações de **TI** na **Paraíba (PB)**, com filtros fixos em código, SQLite local, alerta único no Telegram e exportação estática para GitHub Pages.
- **Estado alvo**: **SaaS B2B nacional multissegmento** para monitoramento e qualificação de licitações públicas para **MEI, ME, EPP e pequenas/médias empresas** de qualquer ramo no Brasil, onde cada empresa define o escopo do que procura.
- **Posicionamento**: *"Monitoramento e qualificação de licitações para pequenas e médias empresas."* (sem restrição a "TI" ou "Paraíba").

### Candidatos a Nome Comercial (pendente checagem INPI e domínio)
1. **LicitaRadar** — direto, memorável, abrangência nacional.
2. **Olho no Edital** — comunica vigilância e confiança.
3. **Certame** — curto, técnico, transmite credibilidade.
4. **Editalis** — nome próprio forte para marca digital.
5. **PregãoVivo** — forte para pregão, porém restringe percepção de outras modalidades.

### Ativos Existentes que Serão Reaproveitados
- **`PncpClient`** (`src/services/pncp-client.ts`): paginação na API pública do PNCP, headers anti-WAF, retry com backoff exponencial e download de anexos em PDF (incluindo retry para HTTP 422 transitório).
- **`EditalAnalyzerService`** (`src/services/edital-analyzer.service.ts`): **principal diferencial competitivo** — combina metadados e itens do PNCP com leitura automática dos PDFs (Edital e Termo de Referência) para extrair:
  - Enquadramento de porte (`EXCLUSIVA_MEI`, `EXCLUSIVA_ME_EPP`, `COTA_RESERVADA_ME_EPP`, `SUBCONTRATACAO_ME_EPP`, `AMPLA_COM_PREFERENCIA_ME_EPP`, `AMPLA_CONCORRENCIA`);
  - Requisitos e alertas (atestados de capacidade técnica, balanço patrimonial, garantias, CNAE compatível, vistoria obrigatória, vedação a consórcio/subcontratação/MEI, prazos);
  - Lista de itens licitados (descrição, quantidade, unidade, valores).
- **Utilitários e identidade visual**: `ufs.ts`, `retry.ts`, `format.ts`, `text.ts` e o design editorial do `dashboard.html`.

---

## 2. Auditoria do Código Atual

### A. Itens *Hardcoded* e Acoplamentos Pessoais

| Item | Onde está hoje | Ação na transição |
|---|---|---|
| **Repositório duplicado** | `radar-licitacoes-pb/` e `radar-licitacoes-estados/` têm o mesmo `src/`, `Dockerfile`, `docker-compose.yml` e workflow | Consolidar em uma única base limpa (monorepo) antes de evoluir. |
| **URLs e créditos pessoais** | `src/config/env.ts` (`talinpk.github.io`, `github.com/talinpk`), `src/utils/site-meta.ts` (`Thalyson Demetrio · IFPB · João Pessoa, PB`), `src/web/dashboard.html` (links GitHub/Actions, texto "Código aberto", rodapé pessoal) | Remover completamente; parametrizar marca/domínio via `APP_NAME` e variáveis de ambiente. |
| **Domínio localhost em meta-arquivos** | `src/web/server.ts` (`/robots.txt`, `/sitemap.xml`, `/llms.txt` emitem `http://localhost:${port}`) | Usar `APP_BASE_URL` de produção (e manter landing separada para SEO). |
| **Nicho fixo de TI** | `src/config/keywords.ts` (`INCLUDE_KEYWORDS`, `EXCLUDE_KEYWORDS`) e `src/services/filter.service.ts` (`HARDWARE_PURCHASE_PATTERNS` descartando notebooks/equipamentos) | Substituir por coleta universal no PNCP + filtros/radares configuráveis por cliente no banco. |
| **Destino único de alerta** | `src/services/telegram.service.ts` (`TELEGRAM_CHAT_ID` global no `.env`) e `src/services/alert-message.ts` (título fixo `"Nova oportunidade de TI"`) | Bot único da plataforma com pareamento por workspace (`/start <token>`) e mensagem dinâmica por radar. |
| **Escopo geográfico e agenda fixos** | `src/config/env.ts` (`PNCP_UF=PB`, `PNCP_MODALIDADES=6,8`, `TZ=America/Recife`, `SCAN_MAX_PAGES_PER_MODALITY=10`) | Coleta nacional (todas as UFs) configurada para ingestão contínua sem teto artificial baixo em estados grandes. |
| **Bugs de containerização** | `Dockerfile` copia apenas `/app/dist` (não copia `dashboard.html`, quebrando `resolveDashboardPath()`) e instala `python3 make g++` sem uso; `docker-compose.yml` não expõe `ports` | Corrigir `Dockerfile` multi-stage por app do monorepo e configurar `docker-compose.prod.yml` com Caddy. |

### B. Falhas de Segurança, Gargalos e Acoplamentos Single-User

1. **Rotas administrativas/críticas sem autenticação**:
   - `POST /api/scan`, `POST /api/scan/cancel` e `POST /api/contratacoes/reanalisar` em `src/web/server.ts` estão abertas ao público — qualquer usuário pode disparar varreduras globais, cancelar jobs ou forçar download/parse de PDFs de 20 MB (risco de DoS e bloqueio de IP no WAF do PNCP).
2. **Hardening HTTP ausente**:
   - Sem rate limiting, sem Helmet/CSP/`X-Frame-Options`/`HSTS`, sem proteção CSRF. `GET /api/status` expõe configurações e metadados operacionais internos.
3. **Deploy estático incompatível com SaaS**:
   - `.github/workflows/radar.yml` e `src/cli/export-static.ts` exportam toda a base como JSON público no GitHub Pages e sobrescrevem o `radar.db` via `git push --force` na branch `radar-state`. Impossível isolar clientes ou controlar acesso pago nesse modelo.
4. **SQLite síncrono + Full Table Scan**:
   - `node:sqlite` (`DatabaseSync`) bloqueia o event loop do Node.
   - `buildWhereClause` em `src/repositories/contratacao.repository.ts` executa `LIKE '%...%'` em 7 colunas (incluindo o JSON inteiro `detalhes_edital`) com apenas 1 índice (`idx_contratacoes_uf`).
5. **Deleção física destrutiva**:
   - `pruneStaleData()` e `reconcileWithFilter()` apagam registros fisicamente do banco. Em um SaaS, isso destruiria favoritos, histórico de análises e anotações comerciais dos clientes.
6. **Processo monolítico e estado em memória**:
   - Web server, cron e `pdf-parse` (pesado em CPU/RAM) rodam no mesmo processo; fila/progresso ficam em RAM (`ScannerService`) e se perdem no restart.
   - `parsePdfQuietly` em `src/services/edital-analyzer.service.ts` faz monkey-patch global em `console.warn` (race condition sob concorrência).
   - `GET /` em `src/web/server.ts` executa `fs.readFileSync(dashboardPath)` a cada requisição.
7. **Acoplamento Coleta ↔ Filtro ↔ Alerta**:
   - O `ScannerService` filtra antes de persistir e envia Telegram dentro do loop de coleta. Replicar isso por cliente multiplicaria chamadas à API do PNCP e quebraria por rate limit.

---

## 3. Modelo de Negócio, Planos e Precificação

### Estrutura de Planos (3 Planos no Lançamento)

> Estratégia: **limitar análises completas e UFs/alertas, não a visibilidade dos matches**. Mostrar a lista de oportunidades é barato e gera o "efeito uau"; a análise completa (PDF + checklist/IA) é o gatilho natural de upgrade.

| Recurso / Permissão | **Essencial** *(Entrada)* | **Profissional** *(Principal)* | **Estratégico** *(Topo)* |
|---|---|---|---|
| **Preço Mensal (sugestão)** | **~R$ 19,90/mês** | **~R$ 69 a R$ 89/mês** | **~R$ 149 a R$ 199/mês** |
| **Preço Anual (~15–20% desc.)** | **~R$ 179/ano** *(reduz impacto da taxa Pix)* | ~20% de desconto | ~20% de desconto |
| **Estados (UFs)** | **1 UF** *(a do CNPJ cadastrado)* | **Até 5 UFs** | **Todas as 27 UFs (Brasil)** |
| **Lista de matches no painel** | ✅ Ilimitada (título, órgão, valor, prazo) | ✅ Ilimitada | ✅ Ilimitada |
| **Análises completas de edital (PDF)** | **5 / mês** *(bloqueia excedente exibindo prévia)* | **Ilimitada** *(com fair-use)* | **Ilimitada** |
| **Radares salvos** | 1 radar | Até 5 radares | Até 20 radares |
| **Alertas automáticos** | **E-mail** *(digest diário ou semanal)* | **E-mail + Telegram** | **E-mail + Telegram** *(+ WhatsApp na Fase 2/3)* |
| **Usuários no workspace** | 1 | 1 | **Até 5 usuários** |
| **IA de documentos de apoio** | ❌ | ❌ | ✅ **Fase 1.5** *(10–20 docs/mês)* |

### Regras do Trial de 7 Dias Grátis (sem cartão no cadastro)
- **O que libera no trial**: acesso ao nível **Profissional** com limite rígido de **3 análises completas no total** durante os 7 dias (evita custo alto de processamento/LLM por lead que não converte).
- **Dia 8 sem assinatura**: **downgrade automático para Modo Consulta** (não bloqueio total). O usuário continua vendo os matches da UF do CNPJ, sem análises completas e sem alertas, mantendo o retorno ao produto e o upgrade a 1 clique.
- **Anti-abuso**: como CNPJ é dado público, combinar:
  1. 1 trial por **CNPJ único com situação cadastral ativa**;
  2. Verificação obrigatória de **e-mail**;
  3. Verificação de **telefone (WhatsApp ou SMS)**;
  4. Limite de cadastros por **IP / dispositivo**.

### Pagamentos e Gateway
- **Fluxo escolhido**: iniciar com **Pix** (assinatura mensal e anual) e habilitar **Cartão de Crédito** posteriormente na mesma integração.
- **Gateway padrão**: **Asaas** (comparar tarifas atuais com **Mercado Pago** e **Efí** antes de fechar a tabela final).
- **Ponto crítico a validar antes do go-live**: confirmar se o gateway já suporta **Pix Automático** (recorrência com autorização prévia). Caso contrário, o Pix gera cobrança avulsa mensal (o que torna o plano anual de ~R$ 179 ainda mais importante no Essencial para reduzir churn e diluir a taxa fixa de ~R$ 1,99/cobrança).

---

## 4. Estratégia de IA e Onboarding

### Recurso de IA no Plano Estratégico (Lançamento na Fase 1.5)

**Regra de segurança jurídica inegociável**: **NÃO gerar declarações jurídicas livres com IA.** Erros em declarações assinadas pelo representante legal podem desclassificar a empresa ou gerar responsabilidade.

**Escopo aprovado (em ordem de prioridade)**:
1. **Resumo executivo do edital**: objeto, prazos, valor estimado, modalidade, enquadramento de porte e alertas principais — sempre com **citação do trecho/página** e aviso de conferência obrigatória.
2. **Checklist de habilitação por porte** (MEI, ME, EPP, ampla): empacotamento estruturado do que o `EditalAnalyzerService` já extrai, com status marcável pelo usuário.
3. **Planilha / rascunho de proposta com os itens do PNCP**: **100% determinístico** (puxando descrição, quantidade e unidade direto dos itens do PNCP, deixando o campo de preço unitário para preenchimento) — sem geração de texto livre de proposta comercial.
4. **Modelos de declarações pré-preenchidos**: **templates fixos** preenchidos deterministicamente com os dados do CNPJ do workspace, sem LLM e com aviso de revisão obrigatória pelo responsável legal.

**Governança de custo**:
- Lançar primeiro **Essencial + Profissional** na Fase 1 para validar vendas com 10–20 empresas reais antes de construir a IA completa na Fase 1.5.
- Franquia inicial de **10 a 20 documentos/mês** no plano Estratégico (excedente via pacote avulso), usando modelo LLM de baixo custo (linha *mini/flash*) como padrão e reservando modelos maiores apenas para casos complexos, medindo o custo real por documento nas primeiras semanas.

### Onboarding Assistido (CNPJ → CNAE → Palavras-chave)
- **Fluxo**:
  1. Usuário informa **CNPJ** → backend consulta **BrasilAPI** → valida situação cadastral ativa e preenche Razão Social, UF, Município, Porte e CNAE principal.
  2. Usuário escreve em **uma frase curta** o que a empresa vende/presta.
  3. IA sugere listas de termos de **inclusão** e **exclusão** (com **cache por CNAE** na tabela `cnae_keyword_cache` para reduzir custo de LLM).
  4. **Revisão humana obrigatória**: usuário edita e confirma os termos antes de ativar o radar (evita ruído de palavras genéricas como *"serviço"* ou *"manutenção"*).
- **Nota técnica sobre CATMAT/CATSER**: o endpoint de listagem do PNCP (`/contratacoes/proposta`) não retorna os itens individuais (que exigem 1 request extra por compra em `/itens`). Na Fase 1, o matching opera sobre `objeto + informacao_complementar + orgao` via PostgreSQL Full-Text Search; o uso de códigos CATMAT/CATSER fica como evolução futura a investigar.

---

## 5. Arquitetura Técnica & Multi-Tenancy

### Modelo Híbrido no PostgreSQL
Licitações do PNCP são **dados públicos compartilhados**, enquanto radares, desbloqueios, alertas e assinaturas são **dados privados por empresa**.

1. **Camada Global (Catálogo Compartilhado — escrita apenas pelo Worker/Analyzer)**:
   - O worker coleta **todas** as licitações abertas do PNCP no Brasil **sem filtro de nicho**, gravando metadados leves e indexando com Full-Text Search em português (`unaccent` + `portuguese`).
   - O `EditalAnalyzerService` baixa e analisa PDFs **apenas sob demanda** (quando o edital casa com algum radar ativo ou quando um usuário clica em *"Analisar Edital"*), salvando o resultado em **cache global** (`detalhes_edital JSONB`).
   - Registros vencidos não são deletados: recebem `status = 'expired'`.
2. **Camada Multi-Tenant (Isolada por `workspace_id`)**:
   - **CNPJ fica no `workspace`, não no login**:
     - `users`: autenticação por e-mail + senha (não exige que o e-mail seja o mesmo da Receita Federal).
     - `workspaces`: `cnpj` único no sistema (`UNIQUE`). Um CNPJ só pode ter 1 workspace ativo (se outro usuário tentar cadastrar o mesmo CNPJ, deve pedir convite ao `owner`).
     - `memberships`: `user_id`, `workspace_id`, `role ('owner' | 'admin' | 'member')`. Permite que no futuro um contador atenda várias empresas ou uma empresa adicione funcionários sem migração de schema.
   - Isolamento reforçado na aplicação (`workspaceId` sempre extraído da sessão autenticada) e com **Row Level Security (RLS)** no PostgreSQL.

### Stack Definida para VPS Própria
- **Backend API**: Node.js 26 LTS + TypeScript + **Fastify** + Zod (substituindo `node:http` manual).
- **Worker**: Processo Node.js separado rodando coleta PNCP, análise de PDFs, matching de radares e disparo de alertas.
- **Banco de Dados & Auth**: **PostgreSQL** (`unaccent`, `pg_trgm`, FTS `portuguese`) + **Drizzle ORM** + **Better Auth** rodando na própria VPS (zero vendor lock-in).
- **Frontend**: **React + Vite + TypeScript + Tailwind** (migrando do `dashboard.html` de ~3.000 linhas antes de adicionar multi-tenancy). **Landing page separada** em HTML estático/site à parte para SEO sem complexidade de SSR.
- **Notificações**: **Resend** (e-mail transacional e digests) + **Telegram Bot API** (bot único do produto).
- **Infraestrutura & CI/CD**:
  - **Docker Compose** (API + Worker + PostgreSQL + **Caddy** como proxy reverso com HTTPS automático).
  - **GitHub Actions** em repositório **privado**: validação de código (typecheck, lint, testes, build) e deploy automático via **SSH** para a VPS.
  - **Confiabilidade**: backup diário automatizado do PostgreSQL enviado para armazenamento externo + monitoramento básico de uptime.

### Estrutura Alvo do Monorepo
```text
apps/
  api/        → Fastify + Better Auth + Zod + rotas multi-tenant + webhooks (Asaas / Telegram)
  worker/     → Coleta PNCP (todos os nichos) + Matcher de Radares + Envio E-mail & Telegram
  web/        → React + Vite + TypeScript + Tailwind (app autenticado)
packages/
  core/       → PncpClient, EditalAnalyzerService, UFs, entitlements, formatadores
  db/         → Schema Drizzle ORM + migrations PostgreSQL (unaccent + pg_trgm + FTS)
deploy/
  docker-compose.yml       → Dev local (PostgreSQL)
  docker-compose.prod.yml  → Produção na VPS (PostgreSQL + API + Worker + Caddy)
  Caddyfile
.github/
  workflows/ci-deploy.yml  → CI + Deploy via SSH na VPS
```

---

## 6. Modelagem do Banco, Permissões e Contratos de API

### Tabelas Principais (PostgreSQL)

#### Camada Global
- **`opportunities`**:
  - `numero_controle_pncp` (PK), `modalidade`, `modalidade_nome`, `orgao`, `cnpj_orgao`, `municipio`, `uf`, `objeto`, `informacao_complementar`, `valor_estimado`, `data_publicacao`, `data_encerramento`, `status` (`'open' | 'expired'`), `link_pncp`, `link_origem`, `porte_codigo`, `porte_rotulo`, `exclusivo_me_epp`, `aceita_mei`, `detalhes_edital` (`JSONB`), `detalhes_atualizado_em`, `search_vector` (`tsvector GENERATED` com índice `GIN`).
- **`scan_runs`**: histórico técnico de execuções do worker por UF (visível apenas para `platform_admin`).
- **`cnae_keyword_cache`**: `cnae` (PK), `suggested_include` (`text[]`), `suggested_exclude` (`text[]`), `updated_at`.

#### Camada Multi-Tenant
- **`users`**, **`sessions`**, **`accounts`**, **`verifications`**: gerenciadas pelo Better Auth (com `is_platform_admin` e `phone_verified_at`).
- **`workspaces`**: `id` (UUID PK), `cnpj` (`UNIQUE`, 14 dígitos), `razao_social`, `nome_fantasia`, `uf`, `municipio`, `porte`, `cnae_principal`, `situacao_cadastral`, `created_at`.
- **`memberships`**: `id`, `user_id` (FK), `workspace_id` (FK), `role` (`'owner' | 'admin' | 'member'`), `UNIQUE(user_id, workspace_id)`.
- **`subscriptions`**: `id`, `workspace_id` (FK `UNIQUE`), `plan_code` (`'free_readonly' | 'trial' | 'essencial' | 'profissional' | 'estrategico'`), `billing_cycle` (`'monthly' | 'yearly'`), `status` (`'trialing' | 'active' | 'past_due' | 'canceled' | 'expired'`), `gateway_customer_id`, `gateway_subscription_id`, `trial_ends_at`, `current_period_start`, `current_period_end`.
- **`billing_events`**: `event_id` (PK), `provider`, `event_type`, `payload` (`JSONB`), `processed_at` *(garante idempotência dos webhooks)*.
- **`radars`**: `id`, `workspace_id` (FK), `name`, `ufs` (`text[]`), `modalidades` (`int[]`), `include_keywords` (`text[]`), `exclude_keywords` (`text[]`), `porte_filter`, `min_value`, `max_value`, `active`.
- **`notification_channels`**: `id`, `workspace_id` (FK), `type` (`'email' | 'telegram'`), `destination`, `frequency` (`'realtime' | 'daily_digest' | 'weekly_digest'`), `verified_at`, `link_token`, `active`.
- **`alert_deliveries`**: `id`, `workspace_id` (FK), `radar_id` (FK), `opportunity_id` (FK), `channel_id` (FK), `status`, `sent_at`, `UNIQUE(workspace_id, opportunity_id, channel_id)` *(substitui o campo global `enviado_telegram`)*.
- **`workspace_opportunity_unlocks`**: `id`, `workspace_id` (FK), `opportunity_id` (FK), `period_key` (ex.: `'2026-12'` ou `'trial'`), `unlocked_at`, `UNIQUE(workspace_id, opportunity_id)` *(controla cota real de análises sem cobrar de novo ao reabrir um edital já desbloqueado)*.
- **`saved_opportunities`**: `id`, `workspace_id` (FK), `opportunity_id` (FK), `stage` (`'salva' | 'analisando' | 'participando' | 'ganha' | 'perdida'`), `notes`, `UNIQUE(workspace_id, opportunity_id)`.

> **Segurança de Payload**: quando o workspace não possui o unlock do edital (ou está sem cota/em modo consulta), a API **nunca** envia `detalhes_edital` no JSON — retorna apenas `analysisLocked: true` e contadores básicos (ex.: `totalItens`, `requisitosCount`) para renderizar o paywall com segurança.

### Matriz Central de Permissões (`packages/core/entitlements.ts`)

| Capacidade | Modo Consulta *(Dia 8+)* | Trial *(7 dias)* | Essencial | Profissional | Estratégico |
|---|---|---|---|---|---|
| **UFs permitidas** | 1 *(UF do CNPJ)* | Até 5 | 1 *(UF do CNPJ)* | Até 5 | Todas (27) |
| **Listagem de matches** | ✅ Ilimitada | ✅ Ilimitada | ✅ Ilimitada | ✅ Ilimitada | ✅ Ilimitada |
| **Análises completas (PDF)** | `0` | `3` *(total no trial)* | `5 / mês` | Ilimitada *(fair-use)* | Ilimitada |
| **Radares ativos** | 1 | Até 5 | 1 | Até 5 | Até 20 |
| **Alertas E-mail** | ❌ | ✅ Diário | ✅ Diário/Semanal | ✅ Tempo real / Diário | ✅ Tempo real |
| **Alertas Telegram** | ❌ | ✅ | ❌ | ✅ | ✅ |
| **Usuários no workspace** | 1 | 1 | 1 | 1 | Até 5 |
| **Documentos IA** *(Fase 1.5)* | ❌ | ❌ | ❌ | ❌ | `10–20 / mês` |

### Contratos Principais da API (`apps/api`)
- **Auth (Better Auth)**: `/api/auth/*` (cadastro, login, logout, verificação de e-mail, recuperação de senha).
- **Onboarding & Workspace**:
  - `GET /api/cnpj/:cnpj` → consulta BrasilAPI, valida situação cadastral ativa e verifica se já existe workspace para esse CNPJ.
  - `POST /api/workspaces` → cria workspace + `membership (owner)` + inicia `subscription (trial 7 dias)`.
  - `POST /api/onboarding/suggest-keywords` → gera/retorna do cache sugestões editáveis por CNAE + descrição curta.
- **Oportunidades & Cotas**:
  - `GET /api/opportunities` → busca paginada com FTS respeitando UFs do plano; retorna `isUnlocked` e `analysisLocked`.
  - `POST /api/opportunities/:id/unlock` → verifica cota do período, registra em `workspace_opportunity_unlocks`, executa `EditalAnalyzerService` se não houver cache global e devolve `detalhesEdital`.
  - `GET /api/opportunities/saved` e `PUT /api/opportunities/:id/save` → favoritos, estágio e notas.
- **Radares & Canais**:
  - `CRUD /api/radars` (validando limites de UFs e quantidade do plano).
  - `GET /api/channels` · `POST /api/channels/telegram/link-token` (gera deep-link `t.me/SeuBot?start=<token>`) · `POST /api/webhooks/telegram`.
- **Assinatura & Billing**:
  - `GET /api/billing/status` (plano atual, uso da cota de análises, dias restantes do trial).
  - `POST /api/billing/checkout` (cria assinatura/cobrança Pix no gateway).
  - `POST /api/webhooks/billing` (valida assinatura HMAC/token no *raw body*, garante idempotência via `billing_events` e atualiza `subscriptions` com *grace period* de 3 dias em `past_due`).
- **Admin (`is_platform_admin`)**: `POST /api/admin/scan`, `GET /api/admin/runs`.

---

## 7. Compliance e Requisitos Jurídicos

1. **Termos de Uso**: escopo do serviço como ferramenta de apoio/monitoramento, responsabilidade exclusiva do usuário pela conferência dos editais e envio de documentos nos portais oficiais, limitação de responsabilidade e regras de cancelamento.
2. **Política de Privacidade (LGPD)**: identificação do controlador, canal do encarregado (DPO), bases legais de tratamento, lista de operadores terceiros (gateway de pagamento, provedor de e-mail, Telegram, hospedagem, provedor de LLM) e menção à transferência internacional de dados caso o LLM seja estrangeiro.
3. **Aviso de Uso de IA / Análise Automatizada**: deixar explícito na interface e nos documentos exportados que resumos e checklists são apoio automatizado, não substituem assessoria jurídica ou contábil, e devem ser conferidos no edital oficial pelo responsável legal (sempre exibindo o trecho/página de origem).
4. **Direito de Arrependimento (7 dias)**: oferecer cancelamento com reembolso integral nos primeiros 7 dias após a contratação para reduzir disputas e estornos.
5. **Dados do PNCP**: respeitar termos de uso e limites de requisição da API pública do PNCP e exibir sempre a fonte oficial pública (`pncp.gov.br`).

---

## 8. Roadmap de Execução

### Pré-requisitos de Negócio (Antes/Em Paralelo ao Marco 6)
- [ ] Comparar tarifas (Pix e Cartão) e confirmar suporte a **Pix Automático** entre **Asaas**, **Mercado Pago** e **Efí**.
- [ ] Definir o nome comercial definitivo após consulta de disponibilidade no **INPI** e registro de domínio `.com.br`.

### Fase 1 — Obrigatório para Cobrar o Primeiro Cliente (6 Marcos)

| Marco | Escopo | Critério de Pronto |
|---|---|---|
| **M1 — Fundação & Banco** | Consolidar código em monorepo único, extrair `packages/core` (reaproveitando `PncpClient` e `EditalAnalyzerService` sem monkey-patch de `console.warn`), criar `packages/db` (Drizzle + Postgres + `unaccent`/`pg_trgm`/FTS) e `docker-compose.yml` dev. | `docker compose up` sobe Postgres, migrations rodam, `typecheck` e testes unitários passam. |
| **M2 — Worker Global & Matcher** | Worker de ingestão PNCP para todos os segmentos do Brasil (sem filtro fixo de TI), marcação `status = 'expired'` (sem `DELETE`), análise sob demanda com cache global e matcher de `radars`. | Worker coleta UFs no Postgres e consultas FTS retornam matches em < 50 ms. |
| **M3 — API, Auth & Cotas** | Servidor Fastify + Better Auth + consulta CNPJ (BrasilAPI) + criação de `workspace`/`membership`/trial 7 dias + `entitlements.ts` + endpoint `/unlock` com trava real de cota e verificação de e-mail. | Cadastro com CNPJ cria workspace/trial e a 4ª análise no trial retorna `403 QUOTA_EXCEEDED`. |
| **M4 — Alertas & Onboarding** | Bot único Telegram (`/start <token>`), e-mail via Resend (tempo real + digest diário/semanal), deduplicação em `alert_deliveries` e onboarding com sugestão editável de termos por CNAE (`cnae_keyword_cache`). | Nova licitação no worker dispara alerta no Telegram/E-mail certo sem duplicar. |
| **M5 — Frontend React + Vite** | Migrar `dashboard.html` para React + Vite + TS mantendo a identidade visual editorial + telas de Login/Cadastro CNPJ, Onboarding de Radar, Busca + Modal de Análise (com paywall de cota), Radares, Canais e Planos. | Fluxo ponta a ponta no navegador do cadastro ao desbloqueio de edital e upgrade. |
| **M6 — Pagamentos, Hardening & VPS** | Integração Asaas (Pix + pronto para Cartão) com webhook idempotente, job diário de downgrade pós-trial/reconciliação, rate-limit, páginas legais (Termos/LGPD/Aviso IA), `Caddyfile` HTTPS, backup diário do Postgres e GitHub Actions CI/CD via SSH. | Webhook sandbox ativa/cancela assinatura automaticamente e pipeline CI valida build/testes. |

### Adiado para depois da Fase 1 (decisão de 2026-12-03)
- **Verificação de telefone** (WhatsApp/SMS) no anti-abuso do trial: exige provedor ainda não escolhido. Na Fase 1, o anti-abuso usa CNPJ ativo único, e-mail verificado e limite por IP.
- **Convite de usuários ao workspace** (até 5 no Estratégico): o schema de `memberships` já comporta, mas o fluxo de convite fica fora da Fase 1.
- **Modalidades da coleta nacional**: a Fase 1 mantém as modalidades configuráveis por ambiente (padrão atual: 6 e 8). A lista definitiva sai depois de medir o volume.
- **Benchmark do FTS**: a meta de < 50 ms da M2 terá o volume de referência definido depois da primeira coleta nacional.
- **Telas de pipeline de favoritos** (`saved_opportunities`): a API existe na Fase 1, mas as telas de estágio e notas ficam para depois.

### Fase 1.5 — Plano Estratégico com IA (Após Validar Primeiras Vendas)
- Validar o plano **Essencial** e **Profissional** com **10 a 20 empresas reais** primeiro.
- Implementar no plano **Estratégico**:
  - Resumo executivo via LLM de baixo custo (*mini/flash*) com citação de trecho/página e medição de custo por documento;
  - Checklist interativo por porte (MEI/ME/EPP);
  - Planilha/rascunho determinístico de proposta com os itens do PNCP;
  - Templates fixos de declarações pré-preenchidos com dados do CNPJ (sem LLM);
  - Controle de franquia mensal (10–20 docs/mês) + venda de pacotes excedentes.

### Fase 2 / 3 — Escala, Retenção e Expansão
- **Filas assíncronas**: BullMQ + Redis para separar ingestão PNCP, parsing de PDF em workers isolados e fan-out de alertas.
- **WhatsApp**: integração de alertas (Evolution API ou API oficial do WhatsApp Business).
- **Retenção (CRM)**: pipeline completo de licitações com lembretes automáticos (ex.: 48h antes do encerramento).
- **Novos portais & OCR**: leitura por OCR/LLM sob demanda para PDFs digitalizados sem texto selecionável; integração com outros portais (ComprasNet, BLL, BNC); investigação de códigos CATMAT/CATSER.
- **Observabilidade**: Sentry para rastreamento de erros e alertas de saúde do scraper.
