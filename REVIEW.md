# REVIEW.md — Regras de revisão do projeto

> Regras de revisão de código deste repositório. Este arquivo tem precedência sobre o `~/.claude/REVIEW.md` global.
> Escopo do produto: SaaS B2B multi-tenant de monitoramento e qualificação de licitações do PNCP, com cobrança por plano (ver `PLANO_TRANSICAO_SAAS.md`).
> Quem usa: o `analista` para atribuir o tier de risco e dividir os PRs, o `diff-reviewer` (via `/review-diff`), o `revisor` e qualquer revisão humana.

---

## 1. Tiers de risco

O tier de um PR é o **maior** tier entre os arquivos e comportamentos que ele toca. Na dúvida entre dois tiers, use o maior.

### HIGH — testes aprovados pelo usuário antes da implementação

Um erro aqui vaza dados entre clientes, cobra errado, libera conteúdo pago, apaga dados ou derruba a produção.

| Área | Exemplos no produto |
|---|---|
| **Autenticação e sessão** | Configuração do Better Auth, cookies, recuperação de senha, verificação de e-mail, `is_platform_admin` |
| **Isolamento multi-tenant** | Qualquer query em tabelas com `workspace_id`, políticas de RLS, origem do `workspaceId` na requisição, memberships e roles |
| **Entitlements e cotas** | A matriz de permissões em `packages/core` (entitlements), o endpoint de unlock, `workspace_opportunity_unlocks`, limites de UFs, radares e usuários por plano, downgrade pós-trial |
| **Gating de payload** | Qualquer resposta que possa conter `detalhes_edital` ou um derivado dele (itens, requisitos, trechos) |
| **Billing** | Checkout, webhooks do gateway, `billing_events`, transições de status em `subscriptions`, grace period, reembolso no prazo de arrependimento |
| **Migrations destrutivas** | `DROP`, `ALTER ... TYPE`, renomear coluna, `NOT NULL` em coluna existente, backfill, mudança de RLS |
| **Infra de produção** | `docker-compose.prod.yml`, `Caddyfile`, workflow de deploy via SSH, backup do Postgres, gestão de segredos |
| **Conteúdo jurídico e IA** | Termos, Política de Privacidade, aviso de IA, templates de declaração, prompts que geram texto exibido como análise do edital |

### MEDIUM — testes no mesmo PR, revisão normal

Um erro aqui degrada o produto ou incomoda o cliente, mas não vaza dados nem dá prejuízo financeiro.

- Ingestão no worker (paginação do PNCP, retry, marcação `expired`, `scan_runs`)
- Matcher de radares e Full-Text Search (regras de inclusão/exclusão, `unaccent`, ranking)
- Envio de alertas (deduplicação em `alert_deliveries`, digests, pareamento do Telegram por token)
- **Regras do `EditalAnalyzerService`** (regex de porte e requisitos, escolha de arquivos, limites de PDF). Um falso "Exclusiva ME/EPP" leva o cliente a disputar um edital em que não pode participar
- Migrations aditivas (nova tabela, nova coluna nullable, novo índice)
- Endpoints de API fora do escopo HIGH (listagem, favoritos, CRUD de radares respeitando o tier HIGH de limites)
- Fluxos de frontend que exibem paywall, cota ou estado da assinatura
- Onboarding (consulta CNPJ na BrasilAPI, sugestão de termos, `cnae_keyword_cache`)

### LOW — revisão leve

- Estilo, layout e componentes visuais sem regra de negócio
- Copy de interface que não seja jurídica nem de preço
- Documentação, README, comentários
- Tooling (lint, format, configuração de testes) sem efeito em runtime
- Refatoração coberta por testes de caracterização que já passavam antes do PR

### Tier por marco do roadmap (referência para o `analista`)

| Marco | Tier dominante | PRs HIGH esperados |
|---|---|---|
| M1 — Fundação & Banco | MEDIUM | Schema inicial com RLS e tabelas multi-tenant |
| M2 — Worker & Matcher | MEDIUM | — |
| M3 — API, Auth & Cotas | HIGH | Auth, workspace/membership, entitlements, unlock |
| M4 — Alertas & Onboarding | MEDIUM | Pareamento Telegram (token vincula canal a workspace) |
| M5 — Frontend | LOW/MEDIUM | — (gating é do backend; o frontend só reflete) |
| M6 — Pagamentos & VPS | HIGH | Webhook, downgrade, deploy, backup, páginas legais |

---

## 2. Orçamento de tamanho de PR

Contam as linhas adicionadas + removidas, **excluindo** lockfiles, migrations e snapshots gerados pelo Drizzle, fixtures de teste (textos de edital, respostas do PNCP gravadas) e assets binários.

| Tier | Linhas alteradas | Arquivos alterados |
|---|---|---|
| HIGH | ≤ 250 | ≤ 10 |
| MEDIUM | ≤ 400 | ≤ 15 |
| LOW | ≤ 600 | ≤ 25 |

- Uma preocupação por PR. Mover código e mudar comportamento nunca no mesmo PR: primeiro o PR que move (com os testes de caracterização), depois o que altera.
- Linhas **movidas sem alteração** não contam no orçamento quando o PR é só de movimentação (renomear, mover de pasta, dividir arquivo). O revisor confere com `git diff -M -C --color-moved=zebra`: tudo o que não aparece como movido conta normalmente, inclusive ajustes de import. A descrição do PR declara "PR de movimentação" e informa as linhas não movidas.
- Arquivos renomeados ou movidos com 100% de similaridade também não contam no limite de arquivos em PR de movimentação. O revisor confere com `git diff -M --stat`.
- Se o trabalho estoura o orçamento, o `analista` divide em PRs empilhados e diz a ordem no plano.
- Exceção aceita: o PR de migração do `dashboard.html` para React pode passar do limite LOW se for só portabilidade visual sem regra nova. Isso deve ser dito na descrição do PR.

---

## 3. O que sempre sinalizar

### 3.1 Isolamento entre clientes
- `workspaceId` vindo de body, query, params ou header em vez da sessão autenticada.
- Query em tabela multi-tenant sem filtro por `workspace_id`, mesmo com RLS ativo (a RLS é a segunda barreira, não a única).
- Conexão ou transação que não define o contexto do tenant exigido pelas políticas de RLS, ou que usa um papel com `BYPASSRLS` fora do worker/admin.
- Endpoint que aceita um ID (radar, canal, favorito, unlock) sem verificar se ele pertence ao workspace da sessão. Isso é IDOR.
- Cache em memória, chave de cache ou nome de arquivo temporário sem `workspace_id` quando o dado é privado.
- Rota de admin sem checar `is_platform_admin` no servidor.

### 3.2 Conteúdo pago e cotas
- Qualquer caminho em que `detalhes_edital`, itens, requisitos ou trechos saiam na resposta sem o unlock correspondente (inclui listagem, busca, export, e-mail e Telegram).
- Checagem de cota e registro do unlock fora da mesma transação, ou sem a constraint `UNIQUE(workspace_id, opportunity_id)`. Duas requisições paralelas não podem consumir a cota duas vezes nem passar do limite.
- Reabrir um edital já desbloqueado consumindo cota de novo.
- Limites de plano (UFs, radares, usuários, análises) espalhados pelo código em vez de lidos da matriz central de entitlements.
- Decisão de permissão feita só no frontend.

### 3.3 Billing
- Webhook sem validação da assinatura/token sobre o **raw body**, ou que faz parse do JSON antes de validar.
- Webhook não idempotente: precisa registrar `event_id` em `billing_events` na mesma transação que altera `subscriptions`.
- Transição de status de assinatura fora da máquina de estados (`trialing → active → past_due → canceled/expired`) ou sem respeitar o grace period.
- Valor monetário em ponto flutuante. Use centavos inteiros ou `numeric`.
- Confiança no valor/plano enviado pelo cliente no checkout em vez do catálogo do servidor.

### 3.4 Dados e migrations
- `DELETE` físico em `opportunities` ou em qualquer dado de cliente (favoritos, anotações, histórico de unlocks). Oportunidades vencidas recebem `status = 'expired'`.
- Migration não aplicável sobre dados existentes (ex.: `NOT NULL` sem default ou backfill), ou mudança de schema sem a migration gerada e versionada.
- Mudança destrutiva sem a estratégia expand → migrar → contract em PRs separados.
- Busca textual com `LIKE '%…%'` em vez de FTS/trigram, ou nova consulta frequente sem índice que a sustente.
- Leitura de `detalhes_edital` JSONB inteiro em listagens que só precisam de colunas resumidas.

### 3.5 Segurança HTTP e entradas
- Entrada externa (body, query, params, webhook, resposta do PNCP, BrasilAPI, LLM) usada sem validação Zod na fronteira.
- Rota que muda estado sem autenticação, sem proteção CSRF/SameSite adequada ou sem rate limit quando pode disparar trabalho caro (unlock, análise de PDF, consulta CNPJ, sugestão por IA, envio de e-mail).
- Resposta de erro que vaza stack, SQL, configuração interna ou dados de outro tenant.
- HTML montado com dado externo sem escape (painel, e-mail, mensagem Telegram em `parse_mode: HTML`).
- URL externa renderizada sem sanitizar o esquema (`javascript:`).
- Token de pareamento do Telegram ou link de verificação sem expiração, reutilizável ou previsível.
- Segredo, token ou `.env` commitado, logado ou devolvido em resposta.

### 3.6 Worker, PNCP e PDFs
- Chamada ao PNCP sem o retry/backoff existente, sem delay entre páginas ou com concorrência que arrisque o WAF/429. Mudanças de concorrência precisam citar o limite medido.
- Coleta que volta a filtrar por nicho antes de persistir. A ingestão é universal e o filtro é por radar.
- Download de PDF sem limite de tamanho e timeout, ou parse de PDF no processo da API.
- Estado de trabalho (fila, progresso, dedupe) só em memória quando precisa sobreviver a restart.
- Monkey-patch global (`console.*`, protótipos) ou outro estado global mutável compartilhado entre execuções concorrentes.
- Alerta que pode ser enviado em duplicidade (dedupe fora da constraint `UNIQUE(workspace_id, opportunity_id, channel_id)` ou registro só após o envio sem idempotência).
- Data do PNCP (horário local sem fuso) convertida como se fosse UTC.

### 3.7 Analyzer e IA
- Mudança em regex de porte/requisito sem teste com fixture do texto real que motivou a mudança e sem os casos negativos já existentes.
- Novo requisito ou classificação sem `trecho` de origem.
- Texto gerado por LLM apresentado sem o aviso de conferência obrigatória e sem citação de trecho/página.
- Uso de LLM para gerar declarações jurídicas ou proposta comercial em texto livre (proibido pelo plano; os templates são determinísticos).
- Chamada a LLM sem registro de custo por documento ou fora da franquia do plano.

### 3.8 LGPD e logs
- Log com e-mail, telefone, nome de pessoa física, token, cookie ou payload completo de webhook. CNPJ e dados públicos do PNCP podem ser logados.
- Dado pessoal enviado a um terceiro (LLM, e-mail, analytics) que não está listado na Política de Privacidade.
- Log que não identifica a operação e o `workspace_id` em erros de fluxos de cliente.

### 3.9 Qualidade que vira bug
- `any`, `as unknown as`, `@ts-ignore` ou non-null assertion sem justificativa.
- Promise solta (`void` sem `.catch`) em caminho que pode falhar.
- `catch` que engole o erro sem log nem propagação.
- Arquivo acima de 600 LOC.
- Código de teste, fixture ou script temporário fora da árvore de testes.
- Dependência nova sem versão fixada ou que duplica algo que a stack já resolve.
- README não atualizado quando o PR muda setup, variáveis de ambiente ou execução.

---

## 4. O que não sinalizar

- Formatação, ordem de imports e estilo cobertos pelo lint/formatter. Se o lint passa, não comente.
- Preferências de nome sem ambiguidade real.
- Falta de comentários ou docstrings em código autoexplicativo.
- Sugestões de abstração (interface, factory, repository genérico, strategy) sem uma segunda implementação real.
- Infra de escala adiantada: Redis, BullMQ, filas, cache distribuído, microserviços, Sentry. Estão na Fase 2/3 e só entram com necessidade medida.
- Itens explicitamente adiados no plano: verificação de telefone, convite de usuários para o workspace, definição final das modalidades coletadas, benchmark de volume do FTS, telas de pipeline de favoritos.
- Otimizações sem medição ou sem caminho quente identificado.
- Problemas pré-existentes fora das linhas alteradas, exceto se forem HIGH. Esses entram como `pre_existing`.

---

## 5. Evidência e formato dos achados

Cada achado precisa de:

1. **Local**: `arquivo:linha`.
2. **Severidade**: `important` (bug introduzido ou agravado pelo PR), `pre_existing` (bug que já existia) ou `nit` (menor, não bloqueia).
3. **Cenário concreto de falha**: entrada ou estado → resultado errado. Ex.: "usuário do workspace A envia `PUT /api/radars/<id do workspace B>` → radar de B é alterado". Sem cenário, não é achado.
4. **Correção sugerida** em uma frase, quando óbvia.

Regras:
- Verifique antes de reportar: leia o chamador e o chamado. Achado especulativo vai como `PLAUSIBLE` ou não vai.
- Ordene do mais grave para o menos grave. No máximo 3 `nit` por revisão.
- Achados HIGH bloqueiam o merge até serem resolvidos ou recusados com justificativa escrita no PR.
- O `revisor` valida a Definition of Done com a saída real dos comandos (testes, typecheck, build). "Deve funcionar" não é evidência.

### Descrição do PR (obrigatória)

O topo da descrição do PR carrega, nesta ordem e literalmente como o `/review-diff` gerou:

1. A linha `Risk: HIGH | MEDIUM | LOW — <motivo em uma frase>`.
2. O **Human review guide**: os 3 a 5 pontos onde o humano deve olhar primeiro, com `arquivo:linha`, começando pelos itens das seções 3.1 a 3.4.
3. Os comandos de verificação executados e o resultado.

---

## 6. Testes exigidos por área

| Área | Teste mínimo no PR |
|---|---|
| Isolamento multi-tenant | Teste de integração com dois workspaces provando que A não lê nem altera B, inclusive com a RLS ativa |
| Cotas e unlock | Esgotar a cota → `403 QUOTA_EXCEEDED`; reabrir edital já liberado não consome cota; duas requisições concorrentes não ultrapassam o limite |
| Gating de payload | Resposta sem unlock não contém `detalhes_edital` nem derivados (asserção no JSON serializado) |
| Webhook de billing | Assinatura inválida → rejeitado; mesmo `event_id` duas vezes → um único efeito |
| Analyzer | Fixture de texto real por regra alterada, com casos positivos e negativos |
| Alertas | Mesmo match processado duas vezes → uma única entrega por canal |
| Migrations | Aplicar do zero e sobre o schema anterior no Postgres de teste |
