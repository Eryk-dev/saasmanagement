# Cockpit — contexto de trabalho

Conferido em **13/09/2026**, com base nos documentos do repositório e no código
versionado até `4b6d25c`. Este guia orienta a retomada de trabalho; não é um
backlog nem prova de qual versão está em produção. Mudanças locais de outras
tarefas devem ser examinadas separadamente e preservadas.

## Produto e decisões

O Cockpit centraliza a operação comercial e a gestão dos produtos: captação,
qualificação, WhatsApp, calls, propostas, fechamento, integração do cliente,
retenção, tarefas, marketing e financeiro. A API é a fonte da verdade para a
interface, integrações e agentes.

A origem era um painel de portfólio; a operação LeverAds orienta muitas regras,
mas o código já suporta um **workspace global por produto**, incluindo fluxos
específicos de UniqueKids/Elo. Preservar a separação por `saas`; não presumir que
o primeiro item de `SAAS` é sempre o produto em uso.

Decisões registradas no plano: funis e campos configuráveis por produto,
formulários e propostas nativos com identidade da marca, billing controlado pelo
Cockpit, Mercado Pago como integração de pagamento e lead scoring cortado.
Não reintroduzir scoring, Stripe ou uma mudança de arquitetura como parte de
uma tarefa que não pede isso. Valores comerciais e preços antigos dos documentos
não devem virar defaults novos sem conferir o catálogo vigente.

## Leitura por necessidade

| Referência | Uso |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | Acordo de trabalho, commit, push e verificação de produção. |
| [Plano do rework](PLANO-REWORK.md) | Histórico detalhado de decisões, contratos e evolução dos módulos. Os estados de entrega e comandos de retomada envelheceram. |
| [README](../README.md) | Arquitetura, ambiente local com Supabase no Docker, deploy, API e MCP (revisado em 14/09/2026). |
| [Portfólio](../PORTFOLIO.md) | Histórico da simplificação para um produto; a proposta de alternador global já foi implementada. |
| [Playbook SDR](SDR-PLAYBOOK-LEVERADS.md) | GERADO de `packages/api/src/sdr/sdr-rules.js` (`node src/sdr/sdr-rules.js --write`): as regras vigentes do robô, com id R-nnn, origem, estados, camada e exceções. |
| [Mineração SDR](SDR-MINERACAO-2026-08.md) | Histórico: tom, objeções e fluxo minerados das conversas de julho/agosto de 2026; contém táticas depois revogadas, não é regra. |
| [Revisão de UI](../.claude/skills/cockpit-ui-review/SKILL.md) | Procedimento específico já existente para o cockpit. |
| [Design system](../.claude/skills/cockpit-ui-review/references/design-system.md) | Tokens, componentes e decisões visuais; conferir os componentes atuais ao aplicar. |
| [Checklist visual](../.claude/skills/cockpit-ui-review/references/checklist.md) | Revisão de uma tela ou componente. |

Os planos em `docs/superpowers/` detalham uma implementação de proposta editável
de junho de 2026. Consultá-los quando a tarefa envolver esse comportamento,
sem assumir que representam todo o renderer atual.

## Referência visual vigente

O layout aprovado em 20/09/2026 é o **CRM final**, versionado em
[design/crm-final/IMPLEMENTACAO.md](../design/crm-final/IMPLEMENTACAO.md), com o
mapa das 30 telas. `support.js` é apenas referência do editor; a aplicação não
depende dele. `chrome.css` concentra a moldura compartilhada e `capsule.css`
aplica as superfícies comuns. O grupo da rota atual permanece expandido;
as preferências dos demais grupos continuam persistidas. A prévia `responsive.html?width=390&screen=overview` (também 1440/1920)
usa mocks locais, sem API/banco; `&prototype=1` abre a prancha na mesma
largura para comparação visual. A revisão de conteúdo por página está registrada no inventário da skill.
Para reproduzir Visão geral com dados fixos e testes no navegador, usar
`npm run test:review:overview -w packages/web`; para Atividades,
`npm run test:review:today -w packages/web`; para Treinamentos,
`npm run test:review:training -w packages/web`; para Pipeline,
`npm run test:review:pipeline -w packages/web`; para Clientes,
`npm run test:review:customers -w packages/web`; para Propostas,
`npm run test:review:proposals -w packages/web`; para Links de pagamento,
`npm run test:review:offers -w packages/web`; para Contratos,
`npm run test:review:contracts -w packages/web`; para Formulário de Integração,
`npm run test:review:intform -w packages/web`; para Agenda,
`npm run test:review:agenda -w packages/web` e
`npm run test:review:agenda-drag -w packages/web` (arrastar) e
`npm run test:review:agenda-people -w packages/web` (filtro de pessoas),
`npm run test:review:agenda-timezone -w packages/web` (relógio de Brasília em
outros fusos), `npm run test:review:agenda-lead-phone -w packages/web`
(telefone no card) e `npm run test:review:agenda-booking-hold -w packages/web`
(pré-bloqueio da marcação pelo link); para Inbox,
`npm run test:review:whatsapp -w packages/web`; para Tickets,
`npm run test:review:tickets -w packages/web`; para Carteira (e o
acompanhamento de CS na fila de Atividades),
`npm run test:review:carteira -w packages/web`; para Guias (e o "como fazer"
no checklist da integração), `npm run test:review:guides -w packages/web`; para
Respostas rápidas,
`npm run test:review:quick-replies -w packages/web`; para Configurações de SLA,
`npm run test:review:sla -w packages/web`; para Redes sociais,
`npm run test:review:social -w packages/web`; para Publicidade,
`npm run test:review:metrics -w packages/web`; para Formulários,
`npm run test:review:forms -w packages/web`; para Canvas,
`npm run test:review:creative -w packages/web`; para Disparos,
`npm run test:review:disparos -w packages/web`; para Blog,
`npm run test:review:blog -w packages/web`; para Análise de Pace,
`npm run test:review:analise -w packages/web`; para Análise de Pitches,
`npm run test:review:calls -w packages/web`; para Análise de Integração,
`npm run test:review:integrations -w packages/web`; para Análise de Desempenho,
`npm run test:review:desempenho -w packages/web`; para Tarefas,
`npm run test:review:tasks -w packages/web`; para Mapas mentais,
`npm run test:review:mindmaps -w packages/web`; para Metas,
`npm run test:review:metas -w packages/web`; para Remuneração,
`npm run test:review:remuneracao -w packages/web`; para Financeiro,
`npm run test:review:expenses -w packages/web`; para Configurações,
`npm run test:review:settings -w packages/web` (Chromium do Playwright instalado
com `npx playwright install chromium`, se necessário). O comando sobe só Vite
com mocks, sem API/banco, e grava medidas/capturas em `.review-artifacts` do web.
Na ficha de formulário, respostas enviadas continuam lendo `doc.sections`
(snapshot). A prévia e os pedidos pendentes consultam as perguntas atuais por
`GET /api/integration-forms/questions?kind=`, através de `lib/api.js`.
Atividades abre o roteiro lateral no desktop
e em modal até 1100px, preservando os mesmos handlers e estado.
Treinamentos mantém a sessão comum dentro do card principal; o modo foco
continua usando tela cheia e áudio. Edição básica é inline, com editor avançado
para imagem/cloze/oclusão e salvamento explícito da base.
Pipeline compartilha filtros entre Kanban/Lista/Análise; a esteira usa os
helpers e o endpoint existentes de pace. A ficha compacta é uma variante de
LeadDetail usada nesta rota; os handlers e a ficha das demais rotas permanecem.
Filtro de **Segmento** (06/10/2026, `web/src/lib/segments.js`): lê `lead.niche`
(resposta dos forms, também texto livre do robô/outbound), casa com as opções
da pergunta `niche` do produto e manda texto livre de autopeças e lead OEM
(`formProduct: "oem"`, cujo form não pergunta o nicho) para a opção de
autopeças. Só no navegador, sem campo novo nem migração; some em produto sem
segmento. Fatia colunas e totais como o filtro de pessoa
(`cockpit_pipeline_segment`). Tags em lead ainda não existem.
O modal de pagamento usa o `Modal` compartilhado para controlar foco/teclado.
Clientes usa a ficha lateral de 420px com contrato, marcos e dinheiro. Edição,
upsell, churn e gestão de cobranças abrem os formulários existentes em modal;
a apresentação compacta recebe os mesmos totais/status da tabela. Leituras
financeiras têm estado local de carregamento/erro e nova tentativa.
Seletores que usam `Popover` abrem em portal no `document.body`, mantendo
menus e folhas mobile acima da página e do botão flutuante de feedback.

## Arquitetura confirmada

Monorepo npm workspaces, JavaScript ESM, Node >=20; a imagem de produção usa
Node 20. Os comandos oficiais estão nos `package.json` da raiz e dos pacotes.

| Camada | Tecnologia e entrada | Contrato principal |
| --- | --- | --- |
| API | Fastify 5; `packages/api/src/index.js`, `routes.js`, `domains.js` e as pastas de domínio (`billing/`, `support/`, `whatsapp/`…) | REST na porta 8787; registro dos módulos, autenticação, migrações e automações. |
| Dados | `pg`; `packages/api/src/platform/db.js`, `seed-data.js`, `migrations.js` | Postgres/Supabase via `COCKPIT_DB_URL`; schema `cockpit`, tabelas com `id`, `json` JSONB e `updated_at`. |
| Web | React 18 + Vite 6; `packages/web/src/main.jsx`, `app.jsx` | SPA na porta 5173 em desenvolvimento; navegação por hash, como `#pipeline`. |
| Estado web | `data.jsx`, `lib/api.js`, `lib/workspace.js` | Bootstrap em `window.SEED`, `DataContext`, workspace persistido e atualizações via SSE em `/api/events`. |
| MCP do projeto | SDK MCP + Express; `packages/mcp/src/index.js`, `tools.js`, `apiClient.js` | Streamable HTTP na porta 8788; ferramentas de consulta, escrita e documentação, todas pela API REST. |
| Produção | `Dockerfile.allinone`, `deploy/start.sh`, `deploy/nginx.allinone.conf` | API + MCP + nginx no mesmo container, porta pública 80; banco externo. |

A API é organizada por domínio em `packages/api/src/`: `platform/` (banco, seed,
migrações, cache, status HTTP), `shared/` (módulos puros que a SPA também importa;
sem API do Node), `auth/`, `crm/`, `sdr/`, `whatsapp/`, `calls/`, `google/`,
`forms/`, `proposals/`, `billing/`, `payments/`, `customers/`, `support/`, `tasks/`,
`training/`, `marketing/`, `blog/`, `metrics/`, `comp/`, `events/` e `integrations/`
(clientes externos transversais). Ficam na raiz `index.js`, `routes.js`,
`domains.js` e `build-info.js`; `assets/` guarda as imagens servidas. Arquivo novo
entra na pasta do domínio dele.

Cada domínio com rota tem um `index.js` com `register(app, repo, ctx)` e, quando
tem rotina em segundo plano, `start(repo, { clients, log, stops })`. O `routes.js`
monta os clientes de base (IA, Meta, Mercado Pago, Discord) num `ctx` e chama o
`register` de cada domínio na ordem de `domains.js`; os domínios acrescentam ao
`ctx` o que criam (Google e mailer, WhatsApp, SDR, motor do blog). A ordem só
importa para esses clientes: google antes de quem usa Meet/mailer, whatsapp
antes de SDR e clientes, CRM por último. Depois do listen, o `index.js` chama
`startDomains`, que sobe o `start` de cada domínio. Rotina nova entra no `start`
do domínio dela, atrás de `jobOn("nome")`, não no `index.js` (o teste de
fronteiras recusa rotina sem `jobOn`).

Um `routes.<x>.js` só registra endpoints: lógica, helper usado por outro módulo
e rotina em segundo plano moram num módulo do domínio (ex.:
`metrics/pipeline-pace.js` ao lado de `metrics/routes.pipeline-pace.js`). Só o
`index.js` do próprio domínio importa um `routes.<x>.js`, só o `domains.js`
importa o `index.js` de um domínio, só o `index.js` da raiz importa o
`routes.js`, e `shared/` só importa da própria pasta.
`api/test/fronteiras-dominio.test.js` garante essas regras.

`COLLECTIONS` define as coleções conhecidas e a criação de tabelas. O CRUD tem
exceções para coleções privadas (`PRIVATE` em `crm/routes.crud.js`), defaults, hooks e
rotas próprias. **Adicionar uma coleção não garante exposição automática no
bootstrap, no MCP ou na interface**: conferir cada contrato e os aliases do MCP.

O repositório usa cache de listagem com invalidação e `listWhere` para filtros
no Postgres. Em tabelas volumosas, procurar os acessos existentes antes de
adicionar um `list()` completo ou carregar registros no bootstrap.

Na Visão Geral, `metrics-reader.js` compartilha leituras apenas dentro de um
cálculo do placar/pace/meta. Atividades são filtradas por produto; mensagens
mantêm os registros legados sem `saas`, mas trafegam sem texto/mídia. Propostas
levam só os campos usados no contador. Não reutilizar esse leitor em CRUD ou
entre requisições. A meta de uma janela compartilha o cálculo do ticket com o
pace, sem recalcular todo o funil. A regressão de custo e equivalência está em
`api/test/overview-loading.test.js`.

A entrada usa `AppStartup`: busca o SEED antes de importar o App e mantém o
splash até a primeira tela concluir suas leituras. `ScreenTransition` cobre só
o conteúdo nas mudanças de rota/produto; menu e topo permanecem disponíveis.
`lib/navigation-loading.js` acompanha os GETs iniciais de `lib/api.js`, incluindo
parse/erro e consultas encadeadas, com uma janela de estabilização de 80ms.
Depois de revelar a tela, polling/SSE não reabre o splash nem remonta formulários.
Uma espera acima de 12s oferece ação de saída; não há percentual fictício ou
liberação automática que esconda uma consulta pendente. A referência original
está em `design/splash-loading-crm/`; seu runtime de editor não é executado no app.
`npm test` no web roda os testes do ciclo de navegação/cliente REST e o smoke SSR.
Prévia isolada: `npm run preview:tela -- --port 5202` em `packages/web`, URL
`/?shell&splash&delay=1500#overview`; `fail=scoreboard` e `hang=scoreboard` simulam
falha e espera longa sem banco/API.

O nginx do container comprime JSON, JavaScript, CSS e outros textos com gzip,
com `Vary: Accept-Encoding`. Streams SSE não entram nos tipos comprimidos e
o MCP mantém compressão desabilitada. A validação de produção dessa melhoria
deve conferir `Content-Encoding: gzip` no bootstrap com `Accept-Encoding: gzip`,
além do hash da API: só o hash não comprova a configuração do nginx.

`proposals` é a maior coleção (snapshots de ~28 kB por proposta, dezenas de MB)
e fica acima do teto do cache de `list()`: rota quente lê propostas **só** por
`listWhere` (índice `proposals_saas_created_idx`). Os cálculos caros (pace em
`routes.pipeline-pace.js`, placar em `routes.scoreboard.js`) passam por
`compute-cache.js`: resultado memoizado por chave, válido até a próxima escrita
no repo (`repo.writeRev()`) ou 60 s; `?fresh=1` pula o cache.

## Mapa para encontrar a mudança

Os caminhos abaixo são relativos a `packages/`.

| Área | Onde começar |
| --- | --- |
| Navegação, workspace e acesso | `web/src/app.jsx`, `chrome.jsx`, `lib/workspace.js`, `lib/users.js`; `api/src/auth/auth.js`, `auth/screens.js`. |
| Pipeline, cadência e histórico | `api/src/crm/stages.js`, `crm/lead-flow.js`, `shared/followup-contacts.js` (CRUD de activities em `crm/routes.crud.js`); `web/src/screens/pipeline.jsx`, `deal.jsx`, `today.jsx`, `lib/funnel.js`. |
| Formulários e propostas | `api/src/forms/` (`routes.forms.js`, `forms.js`, `form-page.js`) e `api/src/proposals/` (`routes.proposals.js`, `proposal.js`, `proposal-page.js`, `proposal-slides-page.js`); telas `forms.jsx` e `proposals.jsx`. |
| Integração e entrega ao cliente | `api/src/forms/routes.integration-forms.js`, `customers/routes.integrations.js`, `calls/integration-brief.js`, `customers/client-pending.js`; telas `integration-forms.jsx` e `integrations.jsx`. |
| Clientes, receita e pagamentos | `api/src/billing/` (`billing.js`, `churn.js`, `routes.billing.js`), `payments/` (`routes.mp.js`, `routes.fin.js`) e `metrics/metrics-core.js`; telas `customers.jsx`, `subscriptions.jsx`, `offers.jsx`, `expenses.jsx`. |
| Planos, plano do cliente e acesso | `api/src/shared/plan-cycles.js`, `shared/plan-resources.js`, `billing/plan-catalog.js`, `billing/plan-history.js`, `billing/entitlements.js`, `billing/leverads-access.js`; `web/src/screens/plans.jsx`, `components/plan-editor.jsx`, `customer-plan.jsx`; testes `plan-cycles`, `plan-catalog`, `plan-history`, `entitlements`, `leverads-access`. |
| WhatsApp e SDR | `api/src/whatsapp/` (`routes.whatsapp.js`, módulos `wa-*`) e `api/src/sdr/` (`sdr-rules.js` é o rulebook, `sdr-brain.js` a conversa com IA, `sdr-flow.js` o poller, `sdr-templates.leverads.js`); telas `whatsapp.jsx`, `calls.jsx`. |
| Métricas e marketing | `api/src/metrics/` (`routes.metrics.js`, `routes.funnel-metrics.js`, `routes.scoreboard.js`, `routes.pipeline-pace.js`) e `marketing/routes.marketing.js`; telas `metrics.jsx`, `analise.jsx`, `desempenho.jsx`. |
| Agenda, Google e consultas | `api/src/google/routes.google.js`, `calls/routes.consultations.js`; telas `agenda.jsx`, `agenda-grid.jsx`, `consultas.jsx`. |
| Treinamentos | `api/src/training/` (`routes.flashcards.js`, `fsrs.js`); telas `training.jsx`, `training.css`, `training-focus.jsx`; testes `api/test/routes.flashcards.test.js`. |
| Tarefas | `api/src/tasks/routes.tasks.js`; `web/src/screens/tasks/` (quadro, lista, calendário, drawer, filtros e estado). |
| Carteira (status do cliente) | `api/src/customers/customer-status.js` (`GET /api/customers/status`), `lifecycle.js`, `health.js`, `cs-followups.js`; telas `screens/carteira.jsx` e a fila de `today.jsx` (`CS_FOLLOWUPS` do bootstrap); testes `customer-status`, smoke `carteira-*` e `test:review:carteira`. |
| Guias (base de conhecimento) | `api/src/guides/` (`guides.js`, `guide-starter.js`, `guide-pack.js` + `pack/`, `routes.guides.js`) e o vínculo `item.guide` em `customers/onboarding-templates.js`/`onboardings.js`; telas `screens/guides.jsx`, `components/guide-viewer.jsx` e o checklist de `components/onboarding-card.jsx`; testes `guides.test.js`/`guide-pack.test.js`, smoke `guias`/`guia-passo` e `test:review:guides`. |
| Suporte (tickets) | `api/src/support/` (`tickets-core.js`, `tickets-sla.js`, `routes.tickets.js`, `quick-replies.js`, `ticket-sla-runner.js`, `routes.support-portal.js`, `support-page.js`, `customer-history.js`) e `auth/support-scope.js`; histórico de suporte por empresa em `GET /api/tickets/by-customer/:customerId` (tickets de todos os cadastros da mesma org — `orgId`, `leveradsOrgId` ou `leverpriceOrgId` — nos produtos do escopo do atendente, com resumo; 404 fora do escopo), que a aba **Clientes** da tela Tickets (`screens/tickets/customers-view.jsx`, ao lado de Kanban e Lista) abre por cliente: a aba agrupa os tickets do produto ativo vinculados a cliente e o modal `CustomerSupportHistory` (`components/customer-tickets.jsx`, estilos em `components/customer-history.css`) mostra a empresa inteira; espelho com o Linear em `support/linear.js`, `ticket-linear.js`, `ticket-linear-runner.js` e a rota `/api/webhooks/linear` (`marketing/routes.webhooks.js`); Hermes (agente de correção no Linear) em `support/ticket-hermes.js`, `hermes-actions.js`, `routes.hermes.js` e `shared/hermes-phase.js`; `web/src/screens/tickets/`, `support-settings.jsx`, `quick-replies.jsx`, `lib/tickets.js`, `components/customer-tickets.jsx`; testes `routes.tickets`, `routes.quick-replies`, `tickets-sla`, `ticket-sla-runner`, `routes.support-portal`, `ticket-linear`, `ticket-hermes`, `customer-support-history`. |
| Conteúdo e redes sociais | `api/src/blog/` (`routes.blog.js`, `routes.blog-public.js`) e `marketing/routes.social.js`; telas `blog.jsx` e `social.jsx`. |
| Componentes e visual | `web/src/tokens.css`, `atoms.jsx`, `components/viz.jsx`, `components/lead-blocks.jsx`, `lib/ui.js`. |
| Kanban compartilhado | `web/src/components/kanban/` (`KanbanBoard`/`KanbanColumn` + `useBoardDnd`): quadro, coluna, soltar, placeholder, corte "+N" e coluna recolhida. Tarefas, Tickets e Pipeline montam só o card e o que é do domínio em cima dela; layout `scroll` (colunas fixas que rolam sozinhas) ou `fill` (grid de colunas iguais, Pipeline). |
| Testes da API | `api/test/*.test.js`; repositório em memória em `api/test/helpers/mem-repo.js`. |

## Regras que precisam sobreviver às mudanças

**Agenda do SDR (20/09/2026):** a oferta automática usa `sdr-agenda.js`, com
S/A/B para Leonardo/Jonan/Jonathan e C/D/E (ou sem nota) primeiro para Vitor.
A seleção é nominal no workspace LeverAds, independente de `compLevel`;
Vitor também é elegível quando cadastrado como integrador. Se Vitor não tiver
horário no dia consultado, C/D/E usa a equipe de S/A/B nesse mesmo dia; S/A/B
nunca desce para Vitor. A oferta espontânea fica somente no próximo dia útil
(sexta/sábado/domingo → segunda), sem ampliar a janela quando lota. Outro dia
depende de pedido do cliente por texto ou áudio transcrito; o pedido persiste
na escolha da hora, mas não libera datas fora do período solicitado. Conversa,
resgate de no-show e replay usam a mesma política. Horário comercial, almoço,
ocupação e reservas continuam valendo. A rota manual `/api/agenda/free-slots`
mantém sua régua existente. `GET /api/sdr/agenda?saas=&lead=&from=AAAA-MM-DD&days=`
devolve, só para leitura, a agenda como o robô a enxerga (times por nota, janela
de oferta, almoço, feriado e reservas de outro lead fora), sem o corte de 30
horários: é a consulta do agente SDR que roda fora do cockpit (OpenBot, em
sombra desde 25/11/2026). Testes: `sdr-agenda.test.js`, `sdr-agenda-route.test.js`,
`sdr-brain.test.js`, `sdr-flow.test.js` e `sdr-humanizacao.test.js`.

**Agente SDR externo (OpenBot, 26/11/2026).** A conversa de um lead pode ser
entregue a um agente que roda fora do cockpit: `product.sdrBot.agentSince`
(instante ISO) passa ao agente os leads criados dali em diante, e
`sdrBot.agentLeads` (ids) serve pra teste. Nesses leads (`agentOwns`, em
`sdr-flow.js`) o cérebro nativo (`sdr-brain.js`) fica calado; o fluxo
determinístico (1º toque, lembretes, resgate) segue igual. As mãos do agente são
as rotas `POST /api/sdr/agent/leads/:id/{send,hold,book,cancel,handoff,opt-out,callback}`
(`sdr/sdr-agent.js`, só chave mestre ou admin), que reusam `bookCall`,
`cancelCall`, a reserva de oferta, o Meet e o alerta do Inbox; a agenda ele lê em
`GET /api/sdr/agenda`. Toda ação recusa lead que não é do agente
(`not_agent_lead`) e lead com "parar robô" (`paused`); `send` também recusa
resposta que nasceu velha (`superseded`, `human_answered`, `window_closed`).
As cercas do cérebro nativo valem pro agente: fora da região do SDR
(`out_of_region`: etapa de closer, desqualificado, ganho) e na pausa de humano
ativo (`human_active`, a mesma `humanMuteHours`) nenhuma ação sai; a positiva ao
lembrete da call continua da régua da call (`reminder_confirmed`, o link vai
pelo fluxo 2c). A 1ª resposta do agente carimba `sdrLog.firstTouchAt` (via
`agent`), e o 1º toque do fluxo espera 10 min quando o lead do agente já
escreveu, pra não chegar junto com a resposta.
No `handoff` de tipo `sala` (lead na sala sem especialista), além de quem cuida
do lead, é avisado quem do mesmo time de closers está com a agenda livre nos
próximos 45 min, e o alerta do Inbox diz quem é.
A ação `confirm` grava a presença confirmada na conversa, só no dia da
demonstração, com a mesma marca da régua (`callConfirmed` + `confirmLog.confirmed`):
o link sai pelo fluxo e o aviso de confirmados do time (grupo interno do
WhatsApp, script na VPS do Hermes) lê essa marca.
Ligar, desligar e voltar pro robô nativo é PATCH no `sdrBot` do produto, sem
deploy. Testes em `sdr-agent.test.js`.

**SDR proativo: toques do relógio (27/11/2026).** Com `sdrBot.agentTouch: true`
(ou o lead em `sdrBot.agentTouchLeads`, pra teste) o agente também toma a
iniciativa nos leads dele (`touchOn`, em `sdr-flow.js`): confirmação às 8h do
dia, segunda mensagem 2h depois pra quem não respondeu (nunca a menos de 1h da
reunião), case 2h antes pra quem confirmou (reunião de manhã: logo depois da
confirmação), link 10 min antes; reunião antes das 10h confirma às 19h da
véspera, com o case, e de novo 1h antes; quem recebeu os horários do agente e
sumiu ganha a reativação com case na manhã útil seguinte, um template de
encerramento dois dias úteis depois e, 48h sem resposta, Nutrição. Quem decide a
hora é `sdr/sdr-agent-touch.js` (seção 0 do motor, antes das outras frentes):
cada toque vira uma linha em `sdr_touches` (estado `pedido`, PRIVATE; é também o
registro que o Analista lê), a porta do agente entrega e o agente devolve em
`POST /api/sdr/agent/leads/:id/touch` (texto e, no case, o print em base64, até
4 MB). O toque que substitui um lembrete fixo (manhã, 2h, 10 min) reserva o
passo no `confirmLog` com o prazo do agente (`agente:ate:<iso>`): o fixo espera;
entregue, o passo fica carimbado; vencido o prazo, ou com a chave desligada, o
passo volta e o fixo sai dali em diante (`releaseAgentClaims`). Janela de 24h
fechada: o toque nem é pedido e o fixo (template) segue. Nos leads do proativo o
link fixo depois da positiva (2c) não sai, `send` não recusa a positiva
(`reminder_confirmed`) e a reativação em curso cala o 2º toque, a escada e a
cobrança da oferta. `hold` carimba `sdrLog.agentOfferAt`, a âncora da
reativação. Desligada, o motor é o de antes. Testes em `sdr-agent-touch.test.js`.

**Time de SDR e o robô (07/12/2026, R-125 a R-130).** Com
`sdrBot.teamHours: true` as SDRs agendam de seg a qui das 8h às 22h e na sex
das 8h às 17h; noite, fim de semana e feriado nacional são do robô. A regra mora
em `sdr/sdr-team.js` (leitura pura, a mesma pro motor, pro agente e pro
cérebro daqui):
- **O robô enxerga o CRM novo.** O WhatsApp delas, o discador e o "Eu ligo" do
  Aeroporto moram no CRM novo; a ponte do OpenBot (VPS2) lê lá e grava aqui
  pela rota `POST /api/sdr/agent/team` (`{ events: [{ leadId, kind:
  out|dial|talk|claim, at, by }] }`, `by` = `users.id`) em `lead.sdrTeam`: o
  último de cada tipo e `window` (a dona do lead por 7 dias úteis, aberta pela
  primeira pessoa que escreveu ou falou com ele no ciclo; o ciclo recomeça na
  chegada, no `cadenciaDesde`, no no-show passado às SDRs e na resposta da
  sexta). Gravação silenciosa (sem acordar o tempo real). A ponte grava
  sempre; os leitores só olham `sdrTeam` com `teamHours` ligado. Ligação em que
  a pessoa falou com o lead (`talk`) conta como fala, igual à mensagem.
- **A agenda bloqueada no CRM novo (08/12/2026, R-131).** Bloqueio e
  compromisso que a equipe cria na Agenda do CRM novo não vêm pro
  `agenda_blocks` daqui, e o robô marcava call por cima. A mesma ponte manda as
  ocorrências dos próximos 60 dias, já aberta a repetição, em `POST
  /api/sdr/agent/blocks` (`{ blocks: [{ user, date, allDay, fromHour, toHour }]
  }`, `user` = `users.id`; a lista troca a anterior inteira e item torto recusa
  o lote). Ficam em `app_config/agenda_blocks_crm_novo`, fora do
  `agenda_blocks` (o Espelho o copia de volta pro CRM novo e o bloqueio
  apareceria duas vezes lá). `slotsForLead` (`crm/agenda-slots.js`) soma os
  dois: vale pro agente, pro robô daqui e pra grade de horários livres.
  Desde 09/12 a lista traz também a reunião que o cliente marca pelo link de
  agendamento da pessoa e a reunião marcada no CRM novo (integração, reunião de
  cliente, call): o robô marcou o Jonathan às 10h em cima de reunião de cliente.
- **"Parar robô" do CRM novo (09/12/2026, R-132).** O botão da conversa no CRM
  novo só parava os robôs de lá, e o robô daqui seguia mandando. A ponte manda
  a lista de leads parados em `POST /api/sdr/agent/stops` (`{ stops: [{ leadId,
  at, by }] }`; a lista troca a anterior inteira): quem entrou ganha
  `sdrOff: true` e `sdrOffVia: { from: "crm-novo", at, by }`; quem saiu, e foi
  parado por esta rota, volta (`sdrOff: false`). Robô parado aqui, à mão ou
  pelo cérebro, a ponte não religa.
- **Espera (`teamHold`).** No horário delas: lead novo espera 10 min por uma
  pessoa (o 1º toque espera 3); lead com dona espera 30 min pela resposta dela
  a cada mensagem e, passado isso, o robô responde e segue até ela voltar a
  escrever; a espera acaba no fim do expediente. O agente recusa com
  `team_hold` (`why`, `until`, `by`) e a fila da porta pergunta antes em `POST
  /api/sdr/agent/holds` (`{ leadIds }` → `holds` e `answered`, os leads que uma
  pessoa já respondeu). `send` recusa `human_answered` também quando a SDR
  respondeu pelo CRM novo. Com o cérebro daqui no comando, a decisão vira
  `team-hold`, sem carimbo, e a varredura (`resumeStalled`) volta nela.
- **Motor (`sdr-flow.js`).** 1h: retomada diária por template a partir das 9h
  nos dias úteis da dona (`dailyRetomada`, revezando
  `templates.dailyRetomada`); o 2º toque, a escada e a campanha do backlog não
  tocam lead com dona, e a escada pega quem venceu os 7 dias sem call. 3c: o
  no-show fica com o robô enquanto ele remarca e passa às SDRs depois de um dia
  sem resposta (`noshowHandoffHours`), no lugar da 2ª tentativa (3b). 5:
  reativação de sexta (`fridayReactivation`, até 300 leads parados, uma vez por
  mês por lead; resposta até 17h volta pro Novo lead). `campaignBlocked` é a
  saúde do número e o disjuntor das duas campanhas.
- **Dono da call:** a call que o robô marca na janela da dona fica no nome dela
  (`applyStageMove`).
Sem `teamHours`, nada disso age e o robô é o de antes. Testes em `sdr-team.test.js`.

**Cancelamento do SDR (21/09/2026):** quando o lead cancela ou avisa que não
poderá comparecer, `sdr-brain.js` cancela a call pelo fluxo canônico, libera
reservas e pergunta se ele gostaria de remarcar, sem oferecer horários nesse
turno. O estado `sdrLog.reschedule` persiste a espera pelo consentimento. Um
"sim" oferece horários atuais; somente a escolha posterior permite agendar.
Recusa ou resposta ambígua não libera agenda. Datas e ofertas anteriores ao
cancelamento não valem como pedido para a nova call. Áudio transcrito segue
a mesma regra; os testes ficam em `sdr-brain.test.js`.

**Cadência de 7 dias no funil (06/11/2026):** com `app_config/cadencia_dias`
ligado, o lead anda Novo lead → Dia 2 … Dia 7 pelo relógio
(`crm/cadencia-runner.js`, conta de `cadenciaDesde || createdAt`) e só vai pra
Qualificando no 8º dia. Nem o toque do SDR nem a mensagem do lead (inclusive a
pronta do formulário) tiram o card da esteira; só uma pessoa ou o robô ao
marcar a call. Voltar pro Novo lead (`applyStageMove` ou a reabertura R-090)
grava `cadenciaDesde` e recomeça a contagem. O robô manda o 2º toque e a
cobrança da oferta também nas colunas de dia; a escada (R-102) roda em Novo
lead e Qualificando, e o corte vai pra etapa nomeada Nutrição (o kind
`contato` também é do Dia 2 e do No show). Levantamento que motivou a mudança:
`docs/SDR-ETAPAS-LEVANTAMENTO-2026-11.md`. Testes: `cadencia-stages.test.js`,
`sdr-ladder.test.js`, `sdr-second-touch.test.js`.

**Venda de parceiro (26/11/2026):** a Segunda Venda também vende o LeverPrice
(vendido no produto `leverads`, linha `price` do catálogo). O lead guarda
`partner` (id de `product.partners`, `[{ id, label }]` no mesmo formato de
`lossReasons`) e `partnerSeller` (nome do vendedor externo); vazio = venda do
time. O CRM novo copia esses dois nomes pelo espelho: não renomear. O POST/PATCH
do lead valida em `crm/lead-partner.js` (parceiro fora da lista → 400, vendedor
sem parceiro → 400, tirar o parceiro limpa o vendedor). Com parceiro, o card
não passa pelo handoff pro closer (`moveGate`; só a call segue pedindo closer),
o follow-up do Próximo passo não exige closer e o fechamento (gate e "A venda"
da Integração, `components/partner-sale.jsx`) tem o controle "Venda de
parceiro". O ganho cria cliente, assinatura e integração iguais e entra no
caixa, ARR e MRR. `isPartnerSaleLead` (metrics-core, espelho em
`web/src/lib/funnel.js`) tira a venda da meta do mês, do ticket médio, do placar
(SDR, closer, time) e da remuneração pela mesma porta da conta grande; ela vence
a conta grande (um balde só) e volta em `team.partnerSale`, `partnerSale` do
pace/janela/histórico e `partnerWon`/`partnerRevenue` por pessoa. A semente
`ensurePartnersSeed` (marcador `partnersSeedV1`) põe a Segunda Venda só no
`leverads`; a lista é editada em Ajustes do produto → Parceiros de venda.
**Pagamento pendente:** a venda de parceiro pode fechar sem meio de pagamento
(`lead.paymentPending: true`, também no contrato do espelho; só com `partner`,
senão 400 `invalid_partner`). O gate e o Próximo passo têm a opção "Pagamento
pendente", que esconde modo de pagamento e parcelas. No fechamento, cliente,
assinatura e integração nascem iguais, o cliente fica sem `paymentMethod` e a
fatura inicial da assinatura (ou a avulsa do serviço único) nasce ABERTA, como
a condição personalizada, nunca presumida paga (`createClosedSubscription` /
`ensureOneOffInvoice` com `paymentPending`). `saleValuer` conta da venda
pendente só o que entrou (`partnerSale.pending` diz quantas). Definir
`paymentMethod` depois (ficha → ✎ editar → Pagamento) põe `paymentPending:
false` no servidor e re-espelha no cliente; a fatura aberta continua aberta até o
MP casar ou alguém dar baixa. Tirar o parceiro também limpa a marca. Testes:
`venda-de-parceiro.test.js` (API), `web/test/partner-sale.test.js` e o caso
`venda-de-parceiro` do smoke.

**Rulebook do robô SDR (15/10/2026):** toda regra de comportamento do robô é
uma entrada em `packages/api/src/sdr/sdr-rules.js` com id estável (R-nnn),
origem (data, quem pediu, PR ou print), enunciado, estados da conversa e
roteiro em que vale, camada que a executa, exceções explícitas e status
(ativa ou revogada). `docs/SDR-PLAYBOOK-LEVERADS.md` é gerado dele
(`node src/sdr/sdr-rules.js --write` em `packages/api`) e o meta-teste
`sdr-rulebook.test.js` recusa playbook desatualizado, exige teste ou cena
com a tag `#R-nnn` no título pra toda regra ativa e só aceita regra sem
cobertura listada em `PENDING_COVERAGE` com o PR que vai cobrir. Ajuste novo
no robô = regra no rulebook + teste com a tag; conflito entre duas decisões
(ex.: duração da conversa × roteiro OEM) é registrado em `except`/`conflicts`,
nunca resolvido por acidente de roteamento. `sdr-acoplamento.test.js` faz
gritar os acoplamentos por string (PITCH_RX × copy do 1º toque, dica do
computador).

**Estado e intenção em sombra (PR2, 15/10/2026):** `sdr-state.js` (`stateOf`:
estado da conversa por precedência, handoff → janela_da_call → call_marcada →
pos_call → remarcacao_pendente → remarcacao_oferecida → oferta_feita → engajado
→ descoberta → novo, mais os fatos `engaged`, `slotsOffered`, `demoOffered`,
`firstReply`, `canGreet`, `inCallWindow`, `priceStep`…, só de `lead.sdrLog` +
mensagens) e `sdr-intents.js` (`classifyInbound`: lista fechada de intenções
em ordem de precedência + co-rótulos; todas as regex do lado do lead moram
lá, cada uma com a forma de texto em que roda). O cérebro ainda faz a conta
própria; `stateOf` e `classifyInbound` só vão pro carimbo `thread.brain`
(`state`, `intent`, `facts`) e qualquer divergência vira `factsDiff` no
carimbo, log e `shadowStats` (os testes de cena asseveram vazio). Tabelas:
`sdr-state.test.js` (uma linha por estado) e `sdr-intents.test.js` (uma linha
por frase real).

**Validador único em sombra (PR3, 15/10/2026):** `sdr-guards.js` tem os 15
validadores de saída como funções puras (`check`/`fix` + efeitos), na ordem da
cadeia legada do bloco `responder`, mais três só de auditoria (palavra "call",
mais de uma pergunta, orçamento de balões); `sdr-offer.js` é o único lugar que
escreve a frase da oferta (`offerLine`, estilos consigo/lotou/fica-melhor/
tenho-agenda/desculpa). No cérebro, TODO texto que sai (IA, roteiro, confirmação,
transição pra humano, trava) passa por `validateDraft(..., {mode:"audit"})`
dentro do `send()`, com `kind` e `path` por caminho; no caminho da IA o texto
cru também passa em `enforce` e o resultado é comparado com a cadeia legada
(`thread.brain.shadow.same`). Carimbo `thread.brain.audit/shadow`, doc diário
`app_config sdr_audit_<saas>_<dia>` (byRule, exemptByRule, byPath, byPathRule,
shadowDiff, samples ≤ 200) e `GET /api/sdr/audit?days=7`. Exceção declarada:
a M3 do roteiro OEM/Price diz "30/40 minutos" (R-070) e conta como `exempt`.
As cenas de brain/humanizacao asseveram `shadowStats.shadowDiff` vazio; a troca
pra enforce (PR5) é por `product.sdrBot.guardsMode` depois de 7 dias de sombra
em produção. Corpus de cenas: `test/sdr-corpus/*.scene.js` + runner
`sdr-corpus.test.js` sobre `test/helpers/sdr-world.js`.

**Contrato v2 da IA (PR4, 15/10/2026):** `sdr-prompt.js` define o schema v2
(`acao`, `partes` sem dia/hora, `oferecer`, `slotIds` com enum dos ids da lista,
`email`, `motivoHumano`), a lista de horários com ids (`s1..sN`) e
`draftFromAi`, que normaliza v1 e v2 no mesmo shape (`horario` vem do id
escolhido). `sdrDecide` aceita `contract`; o cérebro passa
`product.sdrBot.offerContract` ("v1" por padrão) e, em v2, escreve a oferta
no fim da resposta pelo `offerLine` (ids escolhidos ou o par sugerido), antes
da cadeia de travas, que continua valendo igual. A reserva de 30 min passa a
ser dos horários realmente enviados e `sdrLog.lastOffer` guarda o que foi
oferecido. Todas as cópias da frase da oferta no cérebro viraram `offerLine`.
Troca pra v2 por PATCH na config depois do replay A/B (v1 × v2, mesmo conjunto
de conversas, `invalidSlotPicks` → 0); rollback é o mesmo PATCH.

**Enforce do validador (PR5, 15/10/2026):** `product.sdrBot.guardsMode`
("audit" por padrão, "enforce" por PATCH): em enforce o validador manda no
caminho da IA (texto final + desfecho + efeitos aplicados depois do envio), com
a MESMA semântica da cadeia legada (`sdr-enforce.test.js` roda as cenas nos
dois modos e exige texto, desfecho e carimbos iguais); a cadeia legada só sai
do código depois de duas semanas em enforce. Textos fixos do motor que violavam
regras do Leo corrigidos: a explicação de preço (2ª vez) não diz "call" nem
"horários que te passei" (repesca com os horários ofertados, R-006/R-025); o
"não" repetido na remarcação cala em vez de repetir a frase (R-009); o aviso
de handoff rotula `desinteresse`. `PERIOD_ASK_RX` ganhou os lookbehinds do
parser ("boa tarde" e "amanhã" não são período), então a saudação não desliga
mais "mais cedo primeiro" (R-032/R-022). Critério pra ligar enforce em produção:
7 dias de sombra com `shadowDiff` < 3% das decisões (GET /api/sdr/audit).

**Prompt v2 por estado (PR6, 15/10/2026):** `product.sdrBot.promptVersion`
("v1" por padrão, "v2" por PATCH; implica o contrato v2). Em v2 o system é o
NÚCLEO estável de `sdr-prompt.js` (`buildCoreV2`: identidade, pitches,
estoque, foco pela dor, tom da Manuela, exemplos no contrato v2, FAQ de
objeções, as regras universais do rulebook renderizadas de `prompt` e o
contrato de saída; byte a byte igual em toda chamada, cacheável) e o turno do
usuário é `buildUserV2`: fatos, `VOCÊ ESTÁ EM: <estado>` + `promptBlockFor`
(só as regras do estado/roteiro, ≤ 500 palavras), agenda com ids e a conversa.
Cada regra de prompt do rulebook tem o campo `prompt` (frase curta pra IA);
regras universais vão no núcleo, específicas no bloco do estado. As 10
contradições do v1 foram resolvidas (duração e copy do roteiro fora, exemplo
sem valor, frase-reflexo fora, saudação liberada em `novo`, remarcação pendente
sem agenda, preço do OEM é do sistema, dia sem hora corrigido, ponte + oferta
em 2 balões). O meta-teste do rulebook exige `prompt` em toda regra de prompt,
bloco ≤ 500 palavras, núcleo estável e nenhuma frase de `FORBIDDEN_IN_PROMPT`.
Replay: `promptVersion`, `contract`, `threadIds` (mesma amostra), métricas de
estilo (`style`) e decisões por estado (`byState`). Troca pra v2: replay A/B
(v1 × v2, mesmo conjunto, mesmo modelo) sem regra pior + canário nos leads
internos; depois a comparação de modelos com o mesmo conjunto.

1. **Receita de produto:** `rollupProduct` deriva clientes, ARR e MRR de
   `customers`, excluindo os churnados segundo `churn.js`. Não usar os números
   crus do produto. `syncCustomerArr` reconcilia assinaturas e preserva o
   histórico do cliente encerrado. Referência: `routes.rollup.test.js`.
2. **Contrato, receita reconhecida e caixa são medidas diferentes.** As regras
   atuais de pagamentos faturados, PIX parcelado e cartão recorrente passam por
   `metrics-core.js`; não somar `lead.amount` indiscriminadamente nas metas.
   Referências: `revenue-on-receipt.test.js` e `metrics-consistency.test.js`.
   **Caixa tem UMA régua (12/10/2026): `cashIn` em `metrics/metrics-core.js`.**
   Recebido = pagamento de CLIENTE aprovado no espelho do MP (`isMpSale`:
   `kind` venda/maquininha, não ignorado) pela data da aprovação + fatura paga
   com prova (`paidProof.kind` mp/manual/manual_legacy) pela data da baixa.
   Uma fatura baixada por um pagamento do espelho conta uma vez; estorno no MP
   prevalece sobre a baixa. A fatura que NASCE paga no fechamento à vista
   (`paidProof.kind: "closing"`) é PRESUMIDA: fica em balde próprio até o MP
   casar (`settleTarget` aceita presumida de valor exato) ou alguém confirmar
   (`POST /api/invoices/:id/confirm`). Consomem a mesma função: `GET /api/fin`
   (recebido, fluxo, DRE), `/api/billing/received` (acumulado por cliente),
   `/api/billing/cash` (janela), `/api/plans/stats` e a base `received` do
   `/api/expenses/summary`. Referências: `cash-in.test.js`,
   `fin-rulers-agree.test.js` (confronta os endpoints), `customer-cash.test.js`.
   Metas e placar (`saleValuer`, `cashBucketsIn`) NÃO mudaram.
   - **Espelho do MP classificado** (`payments/mp-classify.js`): todo doc tem
     `kind` venda | maquininha | interna | saida | ruido e `direction`, pela
     `operation_type` + `collector_id` + `payer.id` da API (id da conta via
     `GET /users/me`, carimbado em `app_config.mp_account`; env
     `MERCADOPAGO_COLLECTOR_ID` sobrescreve). Só venda/maquininha casa, baixa
     fatura e soma. O CNPJ do próprio MP nunca é documento de pagador
     (`payerDocMp`). Regra de conciliação por documento/e-mail da casa ou do
     MP não nasce (`fin-rules.js`). Referência: `mp-classify.test.js`.
   - **Baixa manual exige prova:** `POST /api/invoices/:id/pay` com
     `{ at, method, note }`, carimba `paidProof.manual` com o autor. Link com
     fatura delega a baixa pra fatura; link de cliente sem fatura cria a fatura
     avulsa paga (`routes.offers.js`). Referência: `invoice-pay-proof.test.js`.
   - **`GET /api/fin` não escreve nada.** Recorrentes materializam no tick do
     billing e no `POST /api/fin/:saas/materialize` (id determinístico
     `pay_<template>_<mês>`, `payments/payables.js`); regras aplicam no ingest,
     na criação da regra e no `POST /api/fin/:saas/rules/apply`; sync único em
     `POST /api/fin/:saas/sync`. Referência: `fin-readonly.test.js`.
   - **Serviço único não é ARR** (`unico` com fator 0 em `plan-cycles.js`): o
     valor vira fatura avulsa (`ensureOneOffInvoice`), presumida no à vista.
     Condição personalizada = `paymentMethod: "custom"` + `paymentTerms`.
     Referências: `one-off-not-arr.test.js`, `payment-method-custom.test.js`.
   - **Folha pela Remuneração** (`comp/payroll.js`, 12/10/2026): botão "gerar
     folha" em A pagar → Folha calcula por pessoa fixo (nível/regime do plano
     ou `payrollFixed`) + duas pernas pelo carimbo `comp_months` + bônus de
     time + VR/VT (padrão da casa R$ 30 e R$ 12 POR DIA ÚTIL seg–sex,
     `PAYROLL_DEFAULTS` × `businessDaysIn(mês)`) e acordos recorrentes da FICHA
     (`payroll_profiles`, id = uid: regime, fixo da pessoa, benefits on/off,
     vrDay/vtDay, vr/vt mensal fechado, extras benefício/acordo/desconto) ± ajustes
     do mês (`payroll_adjustments`), e cria/atualiza a conta
     `pay_folha_<saas>_<mês>_<uid>` (vence dia 1 do mês seguinte); paga não
     muda, `amountManual` é respeitado. Papel e nível ficam no usuário
     (`payrollRole` sdr|closer|cs|social|manual|none, `compLevel`; seed
     confirmado pelo Leo em `migrations-fin.js`). A aba Folha do Financeiro é a
     folha salarial: ficha por pessoa, ajustes do mês, histórico de pagamentos
     por pessoa; sócios (`manual`) aparecem na mesma lista pra registrar
     retirada (linha zerada não vira conta). **O Financeiro inteiro é só de
     admin** (`ADMIN_ONLY_SCREENS` em `auth/screens.js`; nem lista em branco nem
     tela concedida abrem; nav `adminStrict`). Plano numa fonte só: `shared/comp-plan-defaults.js`
     (a tela Remuneração importa de lá). Saída do MP com o mesmo valor até 5
     dias do vencimento e candidata única dá baixa sozinha
     (`payments/outflow-match.js`, no sync). Referências: `payroll.test.js`,
     `outflow-match.test.js`.
   - **Custo de checkout = taxa real do MP** (base `taxa_real`, `mpFeesIn`:
     bruto − líquido por pagamento de cliente); saídas da conta (settlement
     report com sinal + `kind: saida` do espelho) entram no fluxo
     (`fin-outflow-in-flow.test.js`). Migrações de higiene (idempotentes) em
     `platform/migrations-fin.js`.
3. **Estágio é semântico:** usar `funnel[].kind` e os helpers de `stages.js` /
   `web/src/lib/funnel.js`, em vez de comparar nomes visíveis. Reusar
   `applyStageMove` para preservar histórico, `stageSince`, cadência e efeitos
   do fechamento. Conferir o comportamento de `lead-flow.js` e seus testes.
4. **Autorização vive também no servidor:** autenticação própria com scrypt e
   sessões, além da chave de integração. Sem `COCKPIT_API_KEY` a API **não**
   abre: só vale a sessão. Não há admin com senha fixa; banco vazio ganha o
   admin de `BOOTSTRAP_ADMIN_USER`/`PASSWORD`, e senha nova exige 8+
   caracteres. Criar, editar, resetar senha e remover usuário
   (`/api/auth/users`, fora o GET) exige a etiqueta `admin` ou a key mestre
   (`screens.js`); sem ela, Ajustes → Equipe fica só leitura. CORS das rotas privadas só para as origens do cockpit
   (`cors-policy.js`); rotas abertas aceitam qualquer origem. A migração para a
   identidade central está em `docs/PLANO-AUTH.md`; `AUTH_MODE=dual|gotrue`
   (`auth-jwt.js`) aceita o JWT ES256 do GoTrue, validado pelo JWKS, só de
   staff do time (`is_staff` com o papel `team`) ligado a um usuário por
   `users.authUserId`; o `org_id` do token não conta, porque o super admin do
   LeverAds usa a mesma conta com a org de origem ativa. Telas, papel
   e `supportSaas` continuam vindo de `cockpit.users`. No SPA, `VITE_AUTH_URL` liga o
   login pelo LeverId (`lib/identity.js`, `@supabase/auth-js`): o JWT vai em
   `Authorization: Bearer`, é renovado sozinho, e um 401 "Unauthorized" no meio
   do uso renova uma vez e, se persistir, apaga a credencial e volta ao login.
   Vínculo do LeverId (`identity-admin.js`, `IDENTITY_*`): Ajustes → Equipe
   liga pelo e-mail (reusa conta existente, senão cria com `password_pending`),
   a senha do login antigo migra no primeiro login depois do vínculo (nunca
   sobrescreve senha já definida) e as etiquetas viram papéis de staff
   (`team`, `admin`, `support`) na identidade. O e-mail de definir/redefinir senha
   (admin na Equipe ou "esqueci minha senha" no login) volta ao cockpit com
   `#…type=recovery`, tratado no `main.jsx` antes do boot. Com
   `VITE_TURNSTILE_SITE_KEY` no build, as três chamadas de senha que o SPA faz
   ao GoTrue (entrar, "esqueci minha senha" e confirmar a atual em Trocar
   senha) levam o token do Cloudflare Turnstile (`lib/turnstile.js`,
   `components/turnstile.jsx`), exigido quando o captcha do LeverId está
   ligado (`CAPTCHA_ENABLED`); cada token vale uma chamada, e o widget é
   redesenhado depois de cada uma. O que a API chama no GoTrue (vínculo,
   e-mail de definir senha, migração da senha) vai com a chave de serviço,
   que o captcha dispensa. Sem a chave, nenhum script da Cloudflare carrega. Na tela Clientes, a
   badge de LeverId (`components/leverid-badge.jsx`) marca o cliente cuja org já
   tem conta na identidade: `GET /api/customers/leverid?orgs=` (domínio
   `customers/`, `leverid-accounts.js`, cache de 60 s por org) chama a RPC
   `identity_api.org_accounts` com a chave `svc_cockpit` e devolve, por org,
   papel, último acesso, e-mail confirmado e 2FA, nunca hash ou segredo. A org é
   `customer.orgId` ou, enquanto ele não existe, `customer.leveradsOrgId` (a
   carga preserva os ids). Sem `IDENTITY_*` a rota responde `configured: false`
   e a badge some; identidade fora do ar vira 424. Contas do LeverAds: o
   cadastro no produto não vira lead nem cliente (decisão do time); a cada 10
   min o job `leveradsOrgMirror` (`customers/leverads-orgs.js`) espelha as orgs
   em `leverads_orgs` (PRIVATE e SILENT, com os e-mails das contas vindos do
   LeverId quando configurado). A aba Gratuitas da tela Clientes lista as orgs
   sem cliente (gratuitas e pagantes sem cliente); elas **não** são
   `customers`, então não entram em KPI, churn, MRR, placar nem réguas. O
   vínculo `customer.leveradsOrgId` vem do **convite** (a ficha gera o "Link de
   cadastro" `LEVERADS_APP_URL/signup?convite=cvt_…` em
   `POST /api/customers/:id/leverads-invite`, guardado em
   `customer.signupInvite`; o cadastro do LeverAds grava o convite em
   `orgs.cockpit_invite` e avisa `POST /public/leverads/org-created` com
   `X-Cockpit-Service-Key` = `LEVERADS_SERVICE_KEY`, que relê as orgs, vincula
   com `orgLink.via = "convite"` e roda o sync de acesso na hora — vale mesmo com
   outro e-mail), da ficha (bloco "conta LeverId", botão "Vincular", as mais
   novas primeiro, para o integrador que cria a conta com o cliente na call),
   do cadastro, ou sozinho pelo e-mail quando o e-mail do cliente ou do lead é
   exatamente o da org ou de uma conta dela e o par é único
   (`orgLink.via = "email"`); desfazer guarda a org em `orgLinkRejected` para o
   automático não religar. Vinculado (qualquer via), o cliente guarda o nome
   da org em `leveradsOrgName`. As buscas ⌘K e de Clientes leem esse campo.
   Se o nome do cliente ainda é o da pessoa (vazio, igual ao contato ou ao
   lead, ou o primeiro nome deles), ele vira o nome da empresa, a pessoa vai
   para o contato e fica o carimbo `nameFrom`. O nome que veio da org
   acompanha a renomeação no LeverAds. O lead da venda sem empresa ganha a da
   org (`orgNamePatches`, 22/10/2026; caso Luciana → Via Original). Nome de
   empresa dado à mão não muda. A conta do LeverPrice segue a mesma regra
   (`customers/leverprice-names.js`, 06/11/2026; caso Max → JOIAS) com o nome
   que o cadastro do LeverPrice informou (`leverpriceOrgLink.orgName`): campo
   `leverpriceOrgName` (as buscas leem), `nameFrom.via = "leverprice_org"`.
   Aplica no vínculo e a cada passada do ciclo de vida (`crmLifecycle`, que
   pega os vínculos manuais); com conta do LeverAds, o nome segue a do
   LeverAds e o LeverPrice só preenche o campo da busca. Sem espelho de orgs do
   LeverPrice, renomear a org lá não chega aqui. Rotas em `/api/customers/leverads-orgs` e
   `/api/customers/:id/leverads-org`. `screens.js` controla permissões por
   tela, exceções e acessos administrativos; `lib/users.js` espelha a UI.
   `roles` já participa de regras de acesso — não assumir que é só etiqueta.
   Credenciais e tokens não entram no CRUD/JSON público nem no guia.
   Nos cards do Negócio e da Integração (produto leverads), o badge do LeverId
   aparece ao lado do nome quando o cliente já tem conta
   (`CustomerLeverIdBadge`); sem conta, só o botão "Link de cadastro"
   (`SignupInviteLink`), para o integrador mandar ao cliente. O link é um por
   produto do negócio (28/10/2026): `shared/signup-products.js`
   (`signupProductsOf`) diz se o negócio inclui LeverAds e/ou LeverPrice
   (`customer.products`; sem eles, a união de `planSnapshot`, dos itens do
   lead e de `planCode`/`dealProduct`, pelo plano do catálogo ou pelo prefixo
   `price_`; sem dado, LeverAds; Mentoria não tem link). Exceção datada
   (08/12/2026, decisão do dono): sem `customer.products`, o link, a ficha e o
   vínculo do LeverPrice por e-mail também leem o NOME do plano
   (`customer.plan`, `customer.dealProduct`, `lead.dealProduct`, por
   `productsOfName`: minúsculas sem acento, `(lever)price` = LeverPrice,
   `oem|ads|leverads|full|fulloem|parcial…|avulso` = LeverAds, `mentoria`; a
   mesma régua do CRM novo). Caso: cliente antigo com "OEM + Price Essencial ·
   Anual" sem código ganhava só o link do LeverAds. A decisão "acesso e
   cobrança não leem o nome do plano" continua: `dealProductsOf` sem `byName`
   (liberação do LeverPrice pago em `billing/leverprice-access.js`, Carteira,
   Resultados) segue só com código, catálogo e `products`; cliente com o
   LeverPrice só no nome é vinculado, mas a liberação fica à mão. O convite é o mesmo;
   `POST /api/customers/:id/signup-invite` (alias antigo `.../leverads-invite`)
   devolve `links: [{ product, label, url }]` e `url` = o primeiro. LeverPrice
   = `LEVERPRICE_APP_URL/cadastro?convite=…`. O botão do LeverAds some com a
   org do LeverAds; o do LeverPrice, com `leverpriceOrgId`. O cadastro do
   LeverPrice avisa `POST /public/leverprice/org-created` (`X-Cockpit-Service-Key`
   = `LEVERPRICE_SERVICE_KEY`, chave própria; 202 na hora), e
   `customers/leverprice-orgs.js` grava `leverpriceOrgId` +
   `leverpriceOrgLink` (`via` convite ou e-mail, `coreOrgId` do LeverId só como
   informação) pelo convite ou pelo e-mail 1 × 1 de cliente com LeverPrice no
   negócio, ativo e sem org; org já vinculada não regrava e `leveradsOrgId`/`orgId`
   não mudam. Ausência do badge
   é o "sem conta": não há linha escrita. Cliente só do LeverPrice ganha o
   badge pela org do LeverId do vínculo (`leverpriceOrgLink.coreOrgId`; o
   `leverpriceOrgId` não serve, nas orgs antigas do LeverPrice o id local é
   outro), e o bloco "conta LeverId" da ficha tem uma linha por produto do
   negócio (a do LeverPrice só mostra a conta vinculada). Vincular e desfazer
   só no card do cliente. No card da Integração, escolher o integrador mostra o link da
   agenda dele (`BookingLinkActions`, o mesmo do gate de Integração); com
   negócio de origem, a marcação cai nele. A régua de marcos do card do cliente
   é uma barra por marco + o próximo com "✓ feito" (`milestone-strip.jsx`);
   a lista completa abre em "ver todos".
5. **Atualização não pode apagar edição em curso:** o app atual preserva as
   telas durante refresh (sem `key={dataVersion}`) e contém proteções para quem
   está digitando. Estado que deve sobreviver segue os stores e padrões
   existentes. Não adicionar polling por aba quando SSE ou automação no servidor
   já cobrem a atualização.
6. **UI segue o sistema existente:** CSS custom properties + componentes
   próprios; tema claro padrão e suporte a escuro. Preferir `atoms.jsx`,
   `components/viz.jsx` e blocos compartilhados. Consultar as regras recentes
   do design system sobre filtros, métricas, prioridade das ações e mobile.
7. **Integrações têm efeitos reais:** pagamentos, mensagens, convites, anúncios
   e rotinas devem ser testados com clients injetados/mocks quando possível.
   A análise do código não autoriza disparar essas operações em produção.

## Como validar e entregar

Antes de editar: `git status --short --branch`, ler o diff relevante e localizar
o teste do domínio. A árvore pode estar sendo alterada por outra sessão;
conferir novamente antes de stage/commit e incluir somente os caminhos da tarefa.

Comandos disponíveis, executados na raiz:

```sh
npm ci
npm test -w packages/api
npm run test:sdr
node --test packages/api/test/routes.rollup.test.js
npm test -w packages/web
npm run build
```

`npm run test:sdr` (menos de 1 s) é obrigatório antes de qualquer merge na `main`
que toque `packages/api/src/sdr` ou `packages/api/src/integrations/anthropic.js`,
porque push na `main` dispara o deploy (AGENTS.md); o `npm test` completo
continua valendo.

Instalar com `npm ci` quando for necessário preparar as dependências. A API usa
`node:test` e testes com repositório em memória/Fastify inject; o teste web é
`packages/web/scripts/smoke-ssr.mjs`, sem necessidade de subir a API. Escolher os
testes de domínio conforme a mudança; executar a suíte da API quando o alcance
ou o contrato compartilhado justificar. Smoke SSR e build não comprovam
interações no navegador: alterações visuais/interativas também exigem conferir
a tela. Documentação isolada pede revisão dos links, comandos e diff.

`npm run dev` inicia API, web e MCP. **Antes de usá-lo, confirmar banco de
desenvolvimento isolado**: o plano registra uso do mesmo Supabase de produção,
e `index.js` executa migrações e inicia automações. A presença de um `.env` não
comprova isolamento. Desde 25/09/2026 a API lê `APP_ENV` (`local`, `dev`,
`production`; vazio = `production` na imagem Docker e `local` fora dela) e,
fora de produção, **recusa subir** com banco (`COCKPIT_DB_URL`,
`LEVERCOPY_DB_URL`, `ELO_DB_URL`) ou API do LeverAds de produção
(`app-env.js`). Fora de produção os jobs de fundo nascem desligados:
`JOBS_ENABLED=1` liga todos e `JOBS=nome,nome` só os da lista (nomes nos
`jobOn("…")` do `start` de cada domínio, `<domínio>/index.js`, e da migração
pós-listen no `index.js`); `JOBS_ENABLED=0` desliga todos até em produção.
O `.env` local aponta para o `levercopy-dev` (host `levercopy-dev.invalid`,
ainda não provisionado); a API só sobe localmente quando esse banco existir ou
com o Postgres do `infra/local`. Não copiar seus valores para logs, documentação ou commits.
`seed:clear` apaga dados e não é passo de preparação de ambiente.

Banco isolado disponível: `docker compose -f infra/local/docker-compose.yml up -d`
sobe só a infraestrutura (Postgres do Supabase em `localhost:54322`, Studio em
`http://localhost:54323`); os pacotes rodam fora do Docker. O `.env.example` já
aponta `COCKPIT_DB_URL` para esse banco. Integrações ficam vazias no `.env`
local, porque as rotinas do boot usam credenciais reais se existirem. Em
14/09/2026, a API subiu nesse banco (77 tabelas, migrações, login, criação de
produto e `seed:leverads-questions`); o único aviso esperado é
`[leverads-results]`, pois a função do Levercopy não existe localmente.

Após a validação, seguir a autorização do Leonardo: verificar `origin/main`,
commitar os arquivos da tarefa na branch de trabalho, fazer push, abrir e
mesclar o PR para `main`, sem force-push nem mudanças alheias.

**Produção desde 19/10/2026: Coolify** na VPS `187.127.50.132`
(`https://levermoney.com.br`), banco `cockpit` no Postgres `leverads-db` da
mesma VPS (`docs/PLANO-MIGRACAO-COCKPIT-VPS.md`). Push na `main` não sobe: o
deploy é manual, `python3 /opt/cockpit-migracao/cockpit-coolify.py deploy` na
VPS (~80 s), e leva junto tudo que estiver na `main`. Cada deploy reinicia o
processo; decisão do robô em curso é retomada pela varredura (`sdrBrainSweep`).
Memória: container com 4 GB (`limits_memory` no Coolify) e heap da API em 3 GB
(`--max-old-space-size` em `deploy/start.sh`), desde 29/10/2026. Com 2 GB e o
heap padrão (~1 GB) a API morria por memória a cada ~10 min; quem mudar um dos
dois ajusta o outro. Coleção grande (proposals, wa_messages, leads) em rota
quente ou rotina: ler por `listWhere` com `fields`, não `list()`.
Backup: `/usr/local/sbin/leverads-backup.sh` (cron 07:00 UTC) faz `pg_dump`
dos bancos `postgres` e `cockpit` (este só desde 22/10/2026; antes ficou fora)
em `/opt/backups`, com 7 dias de retenção e sem cópia fora da VPS.

**EasyPanel aposentado (incidente de 21/10/2026):** o serviço
`extrator_mp_saasmngmnt` (VPS `82.25.70.107`) fica com 0 réplicas e ainda
aponta para o Supabase Cloud com as rotinas ligadas. O webhook de deploy dele
foi disparado por engano e o container antigo rodou 9 minutos em paralelo,
mandando 34 retomadas do robô com dados de 19/10 (copiadas depois para o
histórico da produção, marcadas `importedFrom: "easypanel-2026-10-21"`). Nunca
disparar deploy, escalar ou reconstruir esse serviço. Desde então a API se
recusa a subir com `COCKPIT_DB_URL` no Supabase Cloud em qualquer ambiente
(`retiredCockpitDb` em `app-env.js`, teste em `app-env.test.js`); Levercopy e
Elo continuam lá e não entram nessa trava.

```sh
curl --fail --silent --show-error --max-time 20 https://levermoney.com.br/api/health
node packages/api/src/build-info.js
```

O health retorna `ok`, `service` e `build`. `build-info.js` calcula a impressão
do **conteúdo local de `packages/api/src`**; o hash calculado no Windows não
bate com o da produção, então conferir o deploy pelo commit publicado no
Coolify e pelo `Last-Modified` do `index.html` mais um texto novo no chunk da
tela em `/assets/`. HTTP 200 sozinho não comprova atualização, e o hash da API
não comprova o build web. Mudança apenas documental não altera esse hash; mudança de UI também pede
verificação da página/assets correspondentes. Reportar qualquer divergência ou
falha de deploy com a evidência, conforme o acordo de trabalho.

## Correções de contexto e ferramentas

- **Pizza do Financeiro (16/09/2026):** `GastosCard` usa
  `fin.receber.recebidosMes` como 100%; as categorias da DRE (incluindo IA e
  WhatsApp) mostram custo ÷ recebido e o restante aparece como saldo. A base
  acompanha produto/mês e é a mesma do indicador "recebido no mês". Sem receita,
  não há percentual; com déficit, a legenda preserva os percentuais reais e
  mostra o excedente sem desenhar uma pizza ou normalizar pelo total de custos.

- **Múltiplas contas Meta por produto (16/09/2026):** `metaAdAccount` continua
  sendo a conta principal para criação de criativos e automações de veiculação.
  `metaAdAccounts` é uma lista adicional de IDs para leitura, configurável pelo
  PATCH do produto; `meta-accounts.js` normaliza `act_` e deduplica a união.
  Sync manual/automático, catálogo de atribuição, objetos de anúncio e
  posicionamentos leem todas as contas do produto. Insights guardam `accountId`
  e preservam o upsert por produto+anúncio+dia. Falha parcial retorna `ok:false`
  e relatório por conta; mantém dados da conta indisponível e não atualiza o
  horário de sincronização completa. Posicionamentos só mostram o total quando
  todas responderam. Cache inclui a lista de contas. Não altera permissões Meta,
  orçamentos nem as contas de outros produtos. Testes em
  `api/test/routes.marketing-accounts.test.js`.

- **Formulários por linha (16/09/2026):** a decisão é usar 100% dos novos
  formulários: `[OEM]` → `fo_oem_v2`, `[ADS]` e dores legadas A–E → `fo_ads_v2`,
  `[PRICE]` → `fo_price_v2`. A entrada antiga sem origem usa Ads; links diretos
  dos novos sem origem preservam a linha. `form_ab` continua sendo a configuração
  operacional, com `pct: 100` independente de cookie/fbclid. A migração
  `ensureFormsV2FullRouting` ativa uma vez, quando os três destinos já estiverem
  publicados, e preserva ajustes posteriores pelo marcador `fullRoutingV1`.
  O roteamento em `/f/:id` mantém a URL/UTMs e serve a definição do destino;
  eventos e envios ficam no formulário servido. `formProduct` vem dessa
  definição e acompanha o lead/classificação. Anúncio ausente dos insights
  resolve o nome na Meta (anúncio → conjunto → campanha), com cache limitado,
  prazo de 2,5 s e sem retentativas demoradas. Falha usa o destino padrão.
  Não criar insights fictícios para resolver atribuição. Testes específicos:
  `form-ab.test.js` e `routes.form-routing.test.js`.

- **Calls realizadas nos formulários (15/09/2026):** `/api/forms/:id/funnel`
  retorna `callsShown`: leads únicos dos envios externos do período que
  compareceram à call, pela regra de `callOutcome`/`callWitness`. A janela
  seleciona os envios; o desfecho acompanha o lead, como nos ganhos do form.
  A lista mostra envios → calls realizadas → clientes; `variants[].calls`
  continua medindo agendamentos do teste A/B.

- **Cases da apresentação C (14/09/2026):** os quatro cases do painel usam o
  acumulado de cada cliente em `org_revenue_generated`, com valores brutos e
  data de apuração guardados em `cases.evidence`. São snapshots conferidos,
  sem extrapolar a janela de 30 dias. Pedidos substituem crescimento mensal;
  tempo e custo mantêm 10 minutos por anúncio e R$ 3.000 / 220 horas.
  `ensurePanelCases` atualiza esses registros uma vez por marcador, preservando
  autorização e publicação. Propostas já geradas guardam cópias em `data.cases`:
  atualizar o case central não altera essas cópias; correções nelas passam pela
  API REST e preservam `state`, preços e demais dados da proposta.
  A sincronização dos dados do lead ao abrir o modo closer preserva os demais
  campos de `data`, incluindo `cases`; o compartilhamento copia esse snapshot
  para o mesmo link do cliente. Cobertura: `proposal-slides.test.js`.

- **Resumo vivo da apresentação C (15/09/2026):** o texto abaixo dos cases
  recebe `leveradsPresentationResults()` ao servir o HTML, inclusive em
  propostas antigas e no preview. Faturamento, receita da Lever e percentual
  usam juntos `since_gmv` / `since_leverads` do `dashboard_portfolio`, com a
  mesma cobertura por cliente e a operação interna excluída. O all-time de
  `org_revenue_generated` não é o numerador dessa comparação. A página mostra
  a data inicial da base e a data da consulta; não afirma receita incremental
  causal. O servidor aquece e renova o cache a cada seis horas. Falhas mantêm
  o último resumo bom com sua data; cache frio mostra indisponibilidade, sem
  os antigos valores fixos. Estado comercial e preços congelados continuam
  iguais. Testes: `api/test/leverads-results.test.js`.
  Novas apresentações C e o preview de LeverAds escolhem apenas cases
  publicados e autorizados de autopeças. Os outros decks mantêm sua seleção
  por nicho; cópias de cases em apresentações antigas ainda exigem atualização
  explícita via REST.

- **Handoff de design (14/09/2026):** referência em
  [design/handoff-cockpit](../design/handoff-cockpit/README.md), com índice em
  [MAPA-ESTRUTURAL.md](../design/handoff-cockpit/MAPA-ESTRUTURAL.md). A entrega
  inicial foi a moldura: sidebar, topbar, conta, workspace, busca
  e notificações. A adaptação do conteúdo avançou para Visão Geral, Minhas
  Atividades e Treinamentos; as próximas telas seguem em etapas acompanhadas
  pelo usuário. Treinamentos mantém a fila e os intervalos da API, abre estudo
  e prova em modal e permite estudar um baralho, consultar a equipe e editar
  a base oficial (admin). O preview local `/?shell=1#overview` usa o App
  real com API fictícia; iniciar com `node node_modules/vite/bin/vite.js
  --config packages/web/vite.preview.config.js` (porta padrão 5199).
  Treinamentos usa `/?shell=1#training`; `/?shell=1&exam=1#training` inclui uma
  prova pendente fictícia. Os dados ficam em `preview/training-mock.js` e não
  entram no build de produção.
  O desempenho do time usa `/?shell=1&team=1#overview`, com oito pessoas
  fictícias em `preview/team-mock.js`: SDR, closer, CS, mídia, metas zeradas,
  ausentes e acima de 100%. Aceita `&theme=dark` para conferir os cards;
  a fixture também fica restrita ao preview.

- **Cards de leads (14/09/2026):** a ficha global `LeadDetail` usa `Drawer` de
  520px seguindo o protótipo: próximo passo, ação e histórico antes dos dados
  complementares. `components/lead-card.jsx`/`lead-card.css` fornecem superfícies,
  expansão e marcador de qualificação. `lead-blocks.jsx` mantém a compilação dos
  dados e os blocos de resumo/roteiro compartilhados por ficha, Minhas Atividades
  e inbox. A abertura pelas outras telas continua no `openLead` global; movimentos
  e agendamentos usam os mesmos handlers e gates existentes.

- **Marketing — handoff (14/09/2026):** as telas Redes sociais, Publicidade,
  Formulários, Landing pages, Canvas, Disparos e Blog usam a estrutura do
  protótipo sobre `screens/marketing.css`. O Canvas mantém o renderer e as
  marcas existentes, com templates por formato, conteúdo e fonte por slide,
  elementos adicionais e exportação PNG. Disparos organiza público, mensagem
  e conferência em três passos e preserva o envio assistido e as sequências.
  A prévia `/?shell=1&marketing=1#blog` carrega `preview/marketing-mock.js`;
  aceita `&theme=dark` e `&product=elo#landingpages`. Os cenários são fictícios
  e não executam anúncios, publicações ou mensagens reais. O preview não entra
  no build de produção. A navegação saindo de Publicidade foi conferida após
  corrigir o cleanup do efeito de `DeliveryRulesCard`.

- **Suporte — tickets (14/09/2026):** grupo novo "Suporte" no menu com Tickets
  (Kanban por status, com Resolvido e Fechado juntos na coluna Concluídos,
  Aguardando cliente e Em espera juntos em Aguardando, o círculo de concluir e
  menu do clique direito no card, e o nome do cliente cadastrado — vinculado ou
  reconhecido por e-mail/telefone/nome — abrindo o cartão do cliente; e Lista
  agrupada pelo SLA; detalhe em modal `#tickets/<id>`) e
  Configurações de SLA. Invariantes: (1) o **escopo de produto é ACL no
  servidor** — sessão sem etiqueta `admin` só alcança os produtos de
  `user.supportSaas` (lista vazia = nenhum ticket; ticket fora do escopo
  responde 404, criar responde 403). A etiqueta `support` sozinha não libera
  nada: a lista é editada em Ajustes → Equipe (coluna "Atende (suporte)",
  `PATCH /api/auth/users/:id`) ou, por quem já atende o produto, em
  Configurações de SLA → Atendentes (`PUT /api/support/agents/:id`). As quatro coleções (`tickets`,
  `ticket_events`, `ticket_assets`, `ticket_settings`) são `PRIVATE` no CRUD
  genérico. (2) Status tem semântica fixa (`kind` open/waiting/done). (3) SLA
  por prioridade em minutos úteis (expediente do produto, relógio de
  Brasília): prazos e instantes de aviso ficam gravados no ticket, então fila,
  contador do menu e `ticket-sla-runner.js` concordam; mudar a configuração vale
  para tickets abertos ou alterados depois. Ticket que segue concluído não é
  reavaliado: editar assunto, prioridade ou passar de Resolvido a Fechado mantém
  prazos e estouros da conclusão (`nextSla`; reparo único dos já afetados em
  `repairDoneTicketSla`, 29/09/2026). (4) **Nota interna nunca sai pelo
  portal** — `/s/:token` e `/public/support/*` só usam `publicTicket`. Portal de
  abertura `/s/new/:saas` nasce desligado; aviso ao cliente por e-mail só com o
  toggle do produto e o Gmail conectado. Prévia: `/?shell=1#tickets`,
  `&ticketsView=list`, `#tickets/tk5`, `#support_settings` (dados em
  `preview/tickets-mock.js`). Fora desta entrega: ticket a partir de
  WhatsApp/e-mail recebido, CSAT e relatórios.
- **Suporte — respostas rápidas (14/09/2026):** página no grupo Suporte e uso no
  chat do ticket (botão ou `/atalho`). Coleção `quick_replies` (PRIVATE):
  `shared` por produto, editada por quem tem `support_settings`; `personal`
  só do dono (`saas` vazio = todos os produtos que ele atende). Variáveis
  automáticas (`{{cliente.primeiro_nome}}`, `{{ticket.link}}`…) e do produto
  em `ticket_settings.variables`; o texto é SEMPRE resolvido no servidor
  (`variableValues` + `renderTemplate`), prévia e chat usam a mesma função.
  Embutida sem ponto precisa constar em `RESERVED_VARIABLE_KEYS`.
- **Suporte — espelho com o Linear (17/09/2026):** ligado por produto em
  Configurações de SLA → Linear (time + projeto do Linear). Com o espelho
  ligado, TODO ticket do produto vira issue no projeto escolhido e cada mensagem
  vira comentário; de volta, a coluna da issue move o status e o comentário do
  dev vira **aviso** (evento `linear_comment` + sino), sem cópia do texto no
  ticket — quem mostra a conversa da issue é a aba Linear, que lê ao vivo.
  Invariantes: (1) **conversa de engenharia nunca chega ao cliente** —
  `publicTicket` segue sendo a única porta do portal, e o texto do comentário
  nem entra no doc; o dedupe do que já foi anunciado mora em
  `ticket.linear.seenComments` (não na mensagem, que pode ser apagada); (2) **anti-ping-pong**: o
  que entra do Linear é gravado com o ator `linear` (`ACTOR_LINEAR`) e o gancho
  de saída (`setTicketSink` em `tickets-core.js`) ignora esse ator; o espelho do
  que já subiu mora em `ticket.linear.mirror`, então só a diferença real é
  enviada; (3) o espelho é **calculado pelo doc do ticket**, não por evento — a
  fila `linear_outbox` (PRIVATE) só marca "sujo", com backoff e desistência após
  10 tentativas (o erro fica em `ticket.linear.error`); (4) a volta chega por
  `POST /api/webhooks/linear` com assinatura HMAC conferida
  (`LINEAR_WEBHOOK_SECRET`; sem segredo a rota recusa) e pela **reconciliação**
  de 10 em 10 minutos, que repõe entrega perdida — comentário repetido não
  duplica (dedupe por id em `message.source.commentId` e `linear.posted`);
  (5) no detalhe do ticket, **Conversa é só o atendimento** (pedido, respostas e
  notas da equipe) e o que é da issue vive na aba **Linear** (descrição e
  comentários lidos na hora por `GET /api/tickets/:id/linear`, com queda para o
  que está gravado quando o Linear não responde) — o filtro é a origem
  `message.source.type === "linear"`;
  (6) ligar o espelho enfileira só os tickets **abertos** do produto, e
  desvincular nunca apaga issue no Linear;
  (7) **card aberto direto no Linear vira ticket (22/09/2026):** issue sem
  ticket no projeto configurado de um produto com o espelho ligado entra pelo
  webhook e pela reconciliação (`importLinearIssue`): ticket já vinculado e
  `adopted`, ator `linear` e comentários existentes em `seenComments`. Cliente
  (`ticketFromIssue`, sempre com par único no produto, sem chute): a linha
  `**Org <saas>:** \`<id>\`` que o Hermes escreve na descrição, casada com
  `customer.<saas>OrgId` (ou `orgId`); senão o `[Cliente]` do título do CS
  (ignorando `[WhatsApp]`); senão a linha `**Cliente:**` da descrição sem o
  produto ("Safehouse <> LeverAds" → "Safehouse"). Etiqueta `WhatsApp` (ou o
  título antigo `[WhatsApp]…`) faz o canal `whatsapp`. Projeto dividido entre
  produtos (o Hermes abre LeverAds e LeverPrice no mesmo "CS - Suporte"): a
  etiqueta com o id ou o nome do produto decide (`productForIssue`, também na
  reconciliação); sem ela, o primeiro produto. Desde 27/10/2026 o Hermes
  (repo `yudi-leverads/Hermes-VPS`) abre o card com o título só com o resumo e
  as etiquetas `WhatsApp` e `LeverAds`/`LeverPrice`. A issue que o próprio espelho criou
  é reconhecida pelo cabeçalho da descrição (`isCockpitIssue`) e nunca vira
  segundo ticket. O que é anterior ao cursor da reconciliação entra pelo script
  `packages/api/scripts/2026-09-21-importar-cs-suporte-linear.mjs` (dry-run
  por padrão, mesma função; rodado em produção em 23/09/2026, 38 tickets).
  Desde 23/09 o ticket importado nasce **sem descrição** (o relato fica na aba
  Linear; descrição do ticket aparece na Conversa como pedido do cliente) e com
  **categoria pela combinação de etiquetas** do CS (`categoryFromLabels`:
  `Código · Bug/Feature/Improvement`, `Operação · Produção`, `Operação`; o
  resto, como a data `DD.MM`, vira tag; a combinação entra na lista de
  categorias do produto). Na volta (`applyLinearIssue`), ticket **sem**
  categoria ganha a das etiquetas postas depois, e issue `started` (In
  Progress/In Review) tira o ticket do **Novo** para Em atendimento — o
  `stateBack` não cobre isso porque os dois são o mesmo kind. Os scripts
  `2026-09-23-*-importados-linear.mjs` acertaram os tickets de antes disso.
  **Grupos de WhatsApp (04/11/2026, `support/whatsapp-groups.js`):** só 36%
  dos cards do Hermes tinham a org (o vínculo de empresa é manual e por
  produto) e o nome do grupo quase nunca bate com o do cliente. O Hermes
  (`cockpit_groups.py`, de hora em hora) manda em `POST
  /public/hermes/whatsapp-groups` (`X-Cockpit-Service-Key` =
  `HERMES_SERVICE_KEY`) cada grupo que lê, com os telefones dos clientes nele
  (a equipe fica de fora). A coleção `whatsapp_groups` (PRIVATE) liga o grupo
  ao cliente cujo telefone (cadastro, contatos ou lead) está no grupo, só com
  par único (`linkedBy: "telefone"`); `PATCH /api/support/whatsapp-groups/:jid`
  escolhe à mão (`"manual"`, vale até voltar com `customerId: ""`) e `GET`
  lista sem os telefones. O card traz `**Grupo:** \`<jid>\``; o
  `ticketFromIssue` usa, depois da org, o cliente do grupo (pelo jid ou, em
  card antigo, pelo nome exato do grupo) e o ticket guarda `whatsappGroup`.
  Ligar um grupo preenche os tickets do Linear ainda sem cliente
  (`fillGroupTickets`). Isso só escolhe o cliente do ticket: o vínculo de
  empresa do Hermes, que dá acesso aos dados da conta, não muda. Medição de
  04/11: 139 de 167 grupos ligam por telefone. Testes em `whatsapp-groups`.
  (8) **responsável espelhado nos dois sentidos (24/09/2026, `syncAssignee`,
  ligado por padrão):** de-para de pessoas em `linearIdForUser` /
  `userIdForLinear` — ajuste manual em `linear.people` (`{ usuário: idLinear |
  "none" }`, tela "Quem é quem no Linear"), depois e-mail (`u.email` ou a conta
  Google conectada `u.google.account` × `users` do Linear), depois nome único.
  Sem par, o espelho **não mexe** no outro lado (e a atividade registra quem
  pegou a issue). O retrato guarda `mirror.assignee` (responsável do ticket no
  último sync: só troca **daqui** sobe) e `mirror.assigneeId` (assignee da issue
  visto por último: só troca **de lá** desce); retrato antigo sem os campos só
  vira linha de base. O webhook de issue traz `assigneeId`; o e-mail vem da
  lista de pessoas do Linear (cache de 10 min). O número da issue (`LEV-873`)
  aparece ao lado do `#número` na lista, no quadro e no detalhe, e a busca da
  fila acha por ele — o Linear numera por time e não deixa escolher o número,
  então os dois convivem.
  `LINEAR_API_KEY` vazia deixa tudo
  dormente. `ticket.linearIssueId` fica no topo do doc (índice
  `tickets_linear_issue_idx`) porque é por ele que o webhook acha o ticket.
  Fora desta entrega: anexo do ticket virar anexo da issue e ferramenta de MCP
  própria.
- **Suporte — Hermes (08/10/2026):** o Hermes (repo Hermes-VPS) corrige bug de
  cliente no Linear, seguindo o "Tutorial-Hermes" (23/09/2026): etiqueta
  `Hermes`, colunas Validar / Aguardando resposta / Aprovado e comandos em
  comentário. **O Linear segue como fonte da verdade e não existe "ticket do
  Hermes":** o ticket é o mesmo, e `ticket.hermes` (MANAGED, ator `linear`) é o
  retrato do card. Ele guarda `labeled`, `active` (etiqueta e ninguém do time
  atribuído), `holding`, `phase`, `needsHuman` (validar/pergunta), `history`,
  `version`, `handoff`, `requested` e `lastAction`. Ligado por produto em
  `ticket_settings.linear.hermes` (Configurações de SLA → Linear → Hermes).
  Invariantes: (1) a fase vem do **nome** da coluna (`shared/hermes-phase.js`,
  a mesma régua na SPA) ou do de-para manual por id, porque o tipo do Linear
  não distingue Validar de Aprovado; (2) o texto do Hermes **nunca** entra no
  doc: o card de validação, a pergunta e o rascunho são lidos ao vivo em
  `GET /api/tickets/:id/linear` (`hermesView`), e `publicTicket` não conhece
  o campo; (3) o espelho de saída **não mudou**: atribuir o ticket a alguém
  com par no Linear tira o caso do Hermes ("Melhor uma pessoa fazer") e
  concluir leva o card a Done. A tela só confirma antes (`confirmHermes`);
  (4) as ações (`POST /api/tickets/:id/hermes`: aprovar, ajuste, recusar,
  responder, revisao, perguntar, desistir, reverter, passar_time, entregar) saem pela
  **chave única** do Linear, com o comando na 1ª linha e o rodapé
  "— nome, via Cockpit". O id do comentário entra em `linear.posted`. Quem
  decide são os `approvers` do produto, **só admin edita** essa lista
  (403 `hermes_approvers_admin`), e entregar vale para quem atende o produto.
  Aprovar relê o card e recusa versão diferente da lida (409
  `version_changed`). Tudo depende de `hermes.actions` ligado; (5) "Entregar ao
  Hermes" tira o assignee da issue e comenta `hermes: assumir`. Esse comando
  ainda precisa ser implementado no Hermes-VPS, assim como aceitar o dono da
  chave e o rodapé. Até lá, deixar `actions` desligado. O aceite chega pela
  etiqueta posta no card. Aviso no sino só aos aprovadores do escopo, ao entrar
  em Validar/Aguardando resposta, e `COUNTERS.ticketsHermes` acende o badge de
  Tickets. Ligar o Hermes (ou trocar etiqueta, usuário ou de-para) relê em
  segundo plano os cards dos tickets abertos (`backfillHermes`): o retrato só
  nasceria quando o card mudasse. Da releitura, só o último card de validação
  e o último "no ar" viram evento, e repetir não duplica. A mesma releitura
  roda sob demanda (`POST /api/support/settings/:saas/hermes/reread`, link
  "reler os cards do Hermes agora"). (6) **Parado ≠ pergunta (08/10):** o
  Hermes também deixa o card em "Aguardando resposta" quando para por falha
  da bancada ("Parei…", "bancada instável", "falha de infraestrutura"). Esse
  comentário é `kind: "stalled"` e grava `hermes.stalled` (motivo e data). O
  chip vira "Hermes · Parado" e a aba Linear mostra o motivo e quem destrava.
  A parada some quando o card sai de "Aguardando resposta" ou quando chega
  outro comentário do Hermes. (7) **Enviar para revisão** (`revisao`, só na
  fase pergunta) move o card para a coluna de revisão e comenta
  `revisão: seguir sem a resposta da pergunta`. Se o Hermes achar dúvida nova,
  ele devolve o card para "Aguardando resposta" e a fase acompanha a coluna.
  O Hermes-VPS precisa reconhecer esse comando, como o `hermes: assumir`.
  A pergunta na aba Linear mostra só os pedidos de "Precisa de:" (a API manda
  o comentário inteiro, que segue em Comentários). As amostras de comentário dos testes seguem o PDF e devem ser
  trocadas pelas reais. Testes em `ticket-hermes.test.js` (Linear falso
  compartilhado em `test/helpers/fake-linear.js`). Prévia com
  `/?shell=1&hermes#tickets` e `&hermes&linear#support_settings`.
- **Inbox (14/09/2026):** `whatsapp.jsx` + `whatsapp.css` seguem a prancha do
  handoff, com lista/chat/card responsivos. O filtro “Sem resposta” usa
  `lastDir === "in"`, como `awaiting` da API; “Aguardando cliente” guarda a
  fila de saída. Cadastro e vínculo usam o CRUD de leads e `waLinkThread`
  existentes. Preview fictício: `/?shell=1&inbox=1#whatsapp`; acrescente
  `&empty=1` para vazio ou `&dark=1` para tema escuro. O smoke inclui Inbox
  e mensagens do robô; envio e navegação também pedem conferência no browser.

- **README (revisado em 14/09/2026):** as descrições antigas (SQLite, leitura
  aberta, MCP só como manual, seed demo) foram substituídas. Pendência registrada
  lá: o `packages/web/nginx.conf` do `docker-compose.yml` não faz proxy das rotas
  públicas (`/f`, `/p`, `/public`…); o caminho de produção mantido é o
  `Dockerfile.allinone`.
- **Plano do rework:** referências a ausência de Git, entregas apenas locais,
  contagens de testes, senhas em produção e indisponibilidade de deploy são
  registros datados, não diagnóstico atual. Não repetir os passos antigos de
  retomada nem experimentar credenciais registradas ali.
- **PORTFOLIO.md:** o alternador global já existe em `lib/workspace.js` e é usado
  pelo app. Conferir a cobertura da tela afetada antes de propor outro.
- **Ferramentas:** para desenvolvimento local, terminal/Git, testes existentes e
  Browser já cobrem o fluxo. Há orientações de Supabase disponíveis para tarefas
  de banco e uma skill de UI já versionada no projeto. Esta análise não exigiu
  instalar extensão, trocar stack ou criar um segundo design system.
- **MCP do Cockpit:** o servidor existir no código não comprova que esteja
  conectado a esta sessão. Conectá-lo só quando uma tarefa de operação via API
  justificar; o acesso a dados não é necessário para ler e melhorar o código.

Atualizar este guia quando uma decisão nova substituir uma das regras acima;
manter o histórico detalhado nos documentos do domínio e no Git.

## Verificação desta preparação

Em 13/09/2026, passaram 57 testes selecionados (`routes.rollup`, `stages`,
`lead-flow`, `revenue-on-receipt`, `build-info`), o smoke SSR web e o build.
Os links locais deste guia também foram conferidos. Isso não representa uma
execução da suíte completa nem teste de integrações externas; houve trabalho
concorrente em outros arquivos durante a análise.

O build emitiu avisos preexistentes de `className` duplicado em `settings.jsx`
e de chunk acima de 500 kB. São achados para eventual tarefa própria, sem
alteração funcional nesta preparação.

## Classificação por faturamento (21/09/2026)

- `api/src/shared/lead-grade.js` é a régua pura compartilhada com a SPA. LeverAds com
  faixas válidas de `orders` e `ticket` usa a estimativa mensal (100/350/750/1500/3000
  pedidos × R$ 50/110/225/450/800): S ≥1 milhão; A ≥500 mil; B ≥200 mil;
  C ≥100 mil; D ≥50 mil; E abaixo de 50 mil. ICP mantém S/A/B (≥200 mil).
- Sem as duas respostas válidas, a nota anterior de contas × anúncios/volume
  permanece e o badge mostra `L` (Legado). Sem nenhum dado, não inventa nota.
  Intenção e MQL continuam separados do porte. Outros produtos não migram.
- `ensureRevenueClassification` atualiza snapshots elegíveis e o texto do ICP
  no boot, com versão por lead/produto, sem mover etapas, agenda ou responsáveis.
  Formulários, CRUD e reenvios recalculam ao receber respostas novas.
- Os Dockerfiles de build web copiam a pasta `api/src/shared/` (módulos puros que a SPA importa).
  Validar limites, preservação do legado, migração idempotente e paridade API/SPA
  em `revenue-grade.test.js`, além da suíte API, smoke web e build.
- Preview isolado dos badges e ICP: `/?shell=1&review=pipeline&revenueGrades=1#pipeline`
  no Vite preview; inclui S–E, dois legados e um lead sem qualificação.
- **E-mail e segredos (22/10/2026, `docs/PLANO-DISPAROS.md` fases 0–1):** o mailer mora no
  domínio `email` e envia pelo Resend quando configurado em Configurações → Integrações (chave
  na coleção privada `integration_secrets`, nunca devolvida à tela), senão pelo Gmail da conta do
  sistema. `app_config/google_oauth` não sai mais pelo CRUD com o token nem aceita escrita por ele.
  Fases 2–4: modelos oficiais da Meta geridos em Disparos → Modelos (`wa-template-manager.jsx`),
  broadcast de WhatsApp pela API oficial com modelo aprovado e fila no servidor
  (`marketing/broadcast-wa.js`, `jobOn("waBroadcasts")`), tela de Disparos com abas Broadcasts ·
  Sequências · Fila do WhatsApp · Modelos, menus em `SelectPopover` (nenhum `<select>` nativo).
  Fase 5 (23/10/2026): passo de sequência com modelo oficial sai sozinho; webhook do Resend em
  `/api/webhooks/resend` (devolução → `emailInvalid`, spam → `emailOptOut`); inscrição manual na tela. Na API a coleção segue `campaigns`.
  Broadcast de e-mail também em fila no servidor (`marketing/broadcast-email.js`, `jobOn("emailBroadcasts")`);
  um broadcast pode sair pelos dois canais (`channel: "both"`).
- **Callface (29/10/2026):** telefonia com IA pras SDRs ligarem de dentro do cockpit. Não há API
  de click-to-call: o botão Ligar do card (`components/callface-button.jsx`, ficha do lead nos dois
  layouts e ficha do cliente) abre o discador `app.callface.ai/calls?call_to=<DDD+número>&deal_id=<lead>`
  (`shared/callface-dial.js`, número nacional sem o 55), na aba fixa "Callface"; cada pessoa precisa
  estar logada lá no mesmo navegador, com o mesmo e-mail do cockpit. O clique não registra nada: a
  ligação encerrada volta pelo webhook de saída `POST /api/webhooks/callface` (`calls/callface.js`,
  secret `CALLFACE_WEBHOOK_SECRET` conferido no header `X-Callface-Signature`, aceita o valor puro ou
  HMAC do corpo), casa o lead por `deal_id` ou telefone, vira toque `call` com `meta.provider: "callface"`
  (resumo da IA, áudio, duração, quem ligou) e passa por `onActivityCreated`. Tudo que chega fica na
  coleção privada `callface_calls` (com a transcrição), mesmo sem lead. Estado em Configurações → Integrações.
  Falha de entrega e reenvio (23/10/2026):
  - O aceite da Meta grava `waStatus: "sent"`. A recusa que chega depois pelo
    webhook (`markBroadcastDeliveryFailed`) vira `waStatus: "failed"`, com o
    motivo em português (`waFailText`).
  - `GET /api/campaigns/:id/progress` reconcilia os antigos
    (`reconcileBroadcastDelivery`) e devolve o mapa por lead em `byLead`, porque
    `sent` ali é a contagem.
  - `waReceived` não conta falha, então o lead pode ser reenviado.
  - O editor grava o público escolhido em `audience` e reabre com ele.
  - Canal e mensagem travam quando alguém recebeu; o público só trava durante
    o envio. Broadcast concluído mostra "Reenviar".
  - Seleção em massa (todos, lista filtrada, caixa do cabeçalho, limpar, só os
    que falharam), filtro Todos/Selecionados/Não selecionados/Falharam e o
    mesmo selecionar/limpar no "Inscrever leads".
  - Pausado é editável: lead na fila não trava a mensagem (a situação mostra
    "na fila"). "Salvar alterações" tira da fila quem saiu do público
    (`POST /api/campaigns/:id/unqueue` com `keep`, recusado em envio).
    "Retomar envio (N)" salva, ajusta a fila, enfileira quem entrou e retoma.
  - Alerta de conta antigo (23/10/2026): o webhook só grava o último evento de
    conta em `wa_health.account`, e um ACCOUNT_VIOLATION de 12/08, já
    resolvido na Meta, pausava todo broadcast. Antes de pausar broadcast ou
    sequência, e ao montar o banner (bootstrap e insights),
    `reconcileAccountAlert` (`wa-health.js`) consulta o `health_status` dos
    números dos produtos (no máximo a cada 10 min). Com WABA e business
    `AVAILABLE`, o alerta sai e vai para `accountCleared`. O aviso mostra
    "desde DD/MM". Teste: `wa-health-account.test.js`.
  - Apagar: vale para rascunho, enviado, pausado e o antigo. Em envio, o CRUD
    recusa com 409 e a tela pede para pausar antes. O que já saiu não volta; o
    histórico na timeline e no Inbox continua.
  - Testes: `broadcast-wa.test.js` e `test:review:disparos`.
- **Régua configurável (22/10/2026, fase 1 de `docs/PLANO-ICP-CONFIGURAVEL.md`):** a nota
  e o ICP saem de `leadGradeInfo(lead, rules)`; `gradeRulesOf(product)` lê `product.icp.rules`
  e, sem ela, usa `defaultRules(saas)` (LeverAds: pedidos × ticket e depois a matriz legada;
  outros produtos: só a matriz). Quem tem o produto passa a régua (placar, Publicidade,
  Formulários, agenda do sênior, SDR); a SPA registra a régua dos produtos no `hydrateSeed`
  (`web/src/lib/grade-rules.js`). `list.filter(isIcpLead)` continua seguro: só objeto é régua.
  Fase 2 (22/10/2026): API em `crm/routes.icp.js` (ler, prévia, gravar com versão e histórico
  `icp_versions`) e recálculo da classificação gravada só de quem mudou de nota (`crm/icp.js`).
  Editar exige a etiqueta admin ou a permissão `icp` marcada na mão (`canEditIcp`); a lista em
  branco não basta e o CRUD genérico recusa `icp` em `products`.
  Fase 3 (22/10/2026): a permissão é a etiqueta `icp` ("Editor de ICP" na Equipe), não uma tela;
  a tela é Configurações → ICP & nota (`screens/settings-icp.jsx`), com prévia obrigatória antes
  de salvar a régua. Revisão: bloco ICP de `scripts/review/settings.mjs`.
  Fase 4 (22/10/2026): a régua também define a ação do SDR (nota × intenção) e o corte de MQL
  (`actions`, `mql`; padrões = os de antes); `GET …/icp/trend` dá a evolução; as métricas expõem
  `gradeBasis` (de qual método veio cada nota). Fase 5: Elo sem leads no Cockpit; UniqueKids com
  proposta de régua por pontos no plano, ainda não aplicada (decisão do time).
  Testes: `icp-rules.test.js`, `icp-edit.test.js`.

- **Card de Minhas atividades (21/09/2026):** segue o desenho “Atalhos.pdf”: atalhos
  em largura inteira, apresentação/respostas lado a lado, histórico e próximo
  passo. O roteiro saiu do card; sua prévia em Ajustes → Scripts permanece.
  Desde 06/10/2026 a configuração do deck de SLIDES é desenhada pelo próprio
  cockpit (`components/presentation-config.jsx`: `.inp`, `SelectPopover`,
  `Checkbox`, `Choice`), lida e gravada por `GET`/`PUT
  /api/leads/:id/proposal-config` (mesmo `state.deckC` e mesma regra do PATCH
  público, `deckConfigState`/`saveDeckConfig` em `proposals/proposal.js`). A
  conta e os planos escolhíveis vêm de `api/src/shared/deck-offer.js`
  (`calcOferta`, `deckChoices`), a mesma fonte injetada na página do deck:
  todo produto `<linha>_<pacote>` do catálogo vira opção com o nome do plano,
  sem lista fixa de Essencial/Escala. Deck OEM e proposta de fora seguem no
  iframe `GET /p/:id?embed=config&k=…`. **Catálogo vivo:** a proposta de
  trabalho do closer (slides, com `editKey`) recebe a tabela atual do template
  (`syncProposalCatalog`) ao abrir a tela zero, no PATCH, nas ofertas e no
  envio; o link do cliente continua com a oferta congelada no envio e sem
  tabela. **Desconto:** `deckC.vistaPct` é o desconto da negociação (o nome é
  de quando valia só no à vista): baixa a parcela, em reais inteiros, e o
  total é parcela × nº de parcelas; o pacote de OEM avulso fica fora.
  `deckConfig` trava em 15%. Até 90% só com o cadeado da tela zero: `POST
  /public/proposals/:id/discount-unlock` confere o `editKey` e a senha
  (scrypt local) de qualquer usuário com a etiqueta `admin`, no máximo 5
  tentativas por proposta a cada 10 min, e grava `state.descontoLiberado`
  fora do `deckC`. **Plano só anual (27/11/2026):** plano sem preço semestral
  (o Lever Price · Start) no que foi montado leva o período pro anual:
  `deckPeriodo`/`deckSoAnual` (`shared/deck-offer.js`) valem em `calcOferta`,
  no saneamento do `deckConfig` e nas duas telas zero (o "Semestral" fica
  desligado com o aviso). O pacote do Price que a tela zero abre sozinha nunca
  é o Start (`deckPricePadrao`). **Deck só de Price:** com a plataforma
  desmarcada, `deckConfigState` grava `state.product = price_<pacote>` (o
  pacote que veio no `deckC`), e o valor do card segue esse plano. Validação:
  `test/proposal-deck-config.test.js` e
  `cd packages/web && node scripts/review/today-card.mjs` (API fictícia).

- **Atalhos do lead (21/09/2026):** `components/lead-send-actions.jsx` reúne os
  botões e as operações de gerar apresentação/enviar oferta principal usados
  no pipeline e nas atividades. O envio continua preparando a oferta de cliente
  via `shareProposal`, sem compartilhar a chave de edição do closer. Atividades
  usa pagamento e proposta no WhatsApp em linha, com o mesmo modal de pagamento;
  geração explícita e menu ⋯ ficam apenas no pipeline.
  Revisão isolada: `cd packages/web && node scripts/review/today-shortcuts.mjs`.

### Resumo rápido no follow-up — 21/09/2026

Nas atividades, cartões de kind `followup` mostram a última activity
`call_summary` de venda (`meta.kind = call`, ou ausente no legado), entre os
blocos de apresentação/perguntas e o histórico. Resumos de integração não
substituem esse contexto. Novos resumos gerados por `anthropic.js` incluem
`summary.retomada` com `combinado`, `objecoes` e `beneficios`: uma frase curta
por campo, apenas informações explícitas da transcrição. Resumos antigos usam
`compromissos` e `objecoes`; benefícios ausentes são sinalizados como não
registrados. Abrir o cartão só consulta a REST, sem gerar resumo nem enviar
mensagem. Validação de navegador: `node scripts/review/followup-summary.mjs`
em `packages/web`.

### Agenda no relógio de Brasília — 09/10/2026

A Agenda desenha, compara e grava em hora de Brasília qualquer que seja o fuso
do navegador. `lib/format.js` tem `brtMs` (valor sem fuso = Brasília, offset
fixo -03:00 como o `brtToIso` do servidor) e `bizWall`/`bizNow`, que devolvem
uma Date cujos campos locais são os de Brasília. A grade converte cada
compromisso, o "hoje", a linha do agora e o padrão do "Criar compromisso" por
eles; a tela usa o mesmo relógio nos avisos, na conferência de conflito e no
"já passou" do arrasto, e o `slotVal` grava a hora de Brasília. A régua de
ocupado de `today.jsx` (`callBusyKeys`, `integBusyKeys`, consultas do
`busyView`, `useGoogleBusy`) passou a ler os horários por `bizWall`; no
navegador em Brasília o resultado é o mesmo de antes. Comparar "já aconteceu"
continua por instante real (`Date.now()`). Outras telas (Minhas atividades,
SlotGrid, campos de data do card) ainda usam o relógio do navegador.

### Telefone no topo do card — 09/10/2026

O card do lead no layout padrão (o que a Agenda e as demais telas abrem; o
painel compacto do Pipeline não mudou) mostra o telefone ao lado do nome, sem
borda, centrado opticamente no nome (meio dos dígitos na altura do meio das
letras, com ou sem selo de nota; desce pra linha de baixo só quando não cabe), com cursor de link, formatado por `phoneLabel` (`lib/ui.js`, mesmo desenho da Inbox). Um clique
copia o número formatado (`LeadPhoneCopy` em `deal.jsx`), com "copiado" no
botão e aviso; se o navegador bloquear, o aviso diz isso sem diálogo nativo.
Lead sem telefone não mostra o botão.

### Filtro de pessoas na Agenda — 09/10/2026

"Agenda de" escolhe VÁRIAS pessoas da equipe (closers e integradores do
produto ativo); lista vazia = todos. É sempre um seletor (botão no formato
pílula que abre o `UserPicker` de seleção múltipla, com "todos" na primeira
linha via `allLabel`), pra caber na barra com qualquer tamanho de equipe; o
tipo de evento ao lado usa o `SelectPopover`, sem `<select>` nativo. A grade
(`personIds`) mostra só
as faixas, eventos e bloqueios dessas pessoas; compromisso de várias pessoas
aparece se alguma participante estiver no filtro, mas só abre faixa das
filtradas. Com uma pessoa só, o fato do período continua falando dos buracos
da agenda dela. A escolha fica no navegador, por pessoa e produto, em
`cockpit_agenda_people:<usuário>:<produto>` (JSON, mesma régua de
`tasks/prefs.js`); não vai para o servidor, então não acompanha a pessoa em
outro computador. O valor antigo de uma pessoa (`cockpit_agenda_person`) vira
a lista na primeira abertura, e id fora da equipe do produto é ignorado.

### Arrastar na Agenda — 09/10/2026

Na grade da Agenda (Dia, Semana e Equipe; o Mês não tem horas) dá pra
arrastar call e integração futuras e compromisso/bloqueio com horário. O
destino anda em passos de 30 min; no Dia e na Equipe a coluna em que o item
cai troca a pessoa (call → `closer`, exige papel closer; integração →
`integrator`, exige papel integrador; compromisso troca só a participante
daquela faixa). Na Semana a pessoa fica. `agenda-grid.jsx` só informa o
destino (`move.check`/`move.apply`); `agenda.jsx` confere com a régua da
SlotGrid (`callBusyKeys`/`integBusyKeys`: agenda ocupada, bloqueios, consultas
e horário de atendimento), recusa horário passado e mostra o motivo em
vermelho durante o arrasto. Call/integração pedem confirmação num balão
ancorado no destino (`Popover`, nunca o `window.confirm`; o Meet move e o
convidado recebe o e-mail do Google) e gravam pelo PATCH de leads
(`callAt`/`integrationAt`, confirmação zerada, `closer`/`integrator` quando
troca); bloqueio pontual vai direto para `agenda_blocks`, o recorrente pede
confirmação no mesmo balão e muda todas as semanas. O que arrasta mostra o
cursor de mão (`grab`/`grabbing`). Call passada, consulta 1:1, follow-up e toque não
arrastam. O hook `useBoardDnd` do Kanban mede índice em lista e não serve à
grade de horas; o arrasto segue só as convenções dele (HTML5 nativo, `setData`,
`.is-dragging`).

### Horário de atendimento — 07/10/2026

`users.workHours` (`[{ weekday 0-6, from, to }]`, horas em passos de meia
hora; `[]` = agenda aberta 7h–21h) é o expediente de cada pessoa, editado em
Ajustes → Equipe → ⋯ → Horário de atendimento (`PATCH /api/auth/users/:id`).
Ele espelha o link de convite do Google, cujas regras a API do Google não
expõe. A régua mora em `api/src/shared/work-hours.js` (`offWorkHours`): a meia
hora fora de uma faixa conta como ocupada no `busyView` do SPA (grades de
call, follow-up, integração e remarcar) e no `busyOf` do servidor (oferta do
SDR automático). A conferência de conflito ao salvar (`integration-slot.js`)
não olha o expediente, e a tela Agenda não sombreia o fora do horário. A grade
semanal da integração (`WeekSlotGrid`, só hora cheia) esconde o horário
ocupado ou passado e tira a hora sem vaga em nenhum dia.

### Follow-up em 4 contatos, por dia — 05/10/2026

Follow-up marca só o **dia** e nunca ocupa a agenda: `lead.followupAt` é
`"YYYY-MM-DD"` (valor com hora, legado ou ISO, é truncado para o dia de
Brasília em `canonWhen`), e o GPS (`nextActionAt`) fica em 00:00 de Brasília
desse dia. `busyOf`, `callBusyKeys` e a Agenda não tratam follow-up como
horário; na Agenda ele aparece na faixa "dia" do topo da coluna.

A sequência tem 4 contatos explícitos. `lead.followupStep` (0–4) conta os
contatos registrados na passagem atual pela etapa; entrar no follow-up zera o
passo e marca o Contato 1 no dia escolhido (ou hoje + prazo do Contato 1). Só a
activity de toque com `meta.followupContact: N` avança: o próximo contato cai
`prazoDias` úteis depois do dia do registro. Depois do 4º, `followupAt` fica
vazio e o card espera na fila de hoje o destino que o operador escolher; nada
se move sozinho. Outros toques na etapa (Inbox, robô, ligação avulsa) não
mexem no dia nem no passo. O chip "retomar" saiu do follow-up.

Mensagens e prazos são **uma configuração global** em
`app_config/followup_contacts`, editada em Geral → Configurações → Follow-up
(`GET`/`PUT /api/followup-contacts`; escrita exige a tela `settings`, inclusive
pelo CRUD de `app_config`) e enviada em `CONFIG.followupContacts` no bootstrap.
A régua pura é `api/src/shared/followup-contacts.js`, importada pela SPA (copiada nos
dois Dockerfiles de build web). Os roteiros `followup1/2/3` viraram o roteiro
único `followup` (postura); `nextSteps.followup1..3` salvos não valem mais.
Cada contato pode ter uma **imagem** opcional (`imagem`, só o caminho
`/public/followup/fua_…`; outro valor vira vazio na normalização). O upload é
`POST /api/followup-contacts/image` (PNG/JPG/GIF/WebP até 3MB, mesma permissão
de escrita da tela `settings`), guardado em `followup_assets` (privada no CRUD)
e servido pela rota aberta `/public/followup/:id`. A imagem só vale ao salvar a
configuração; ao trocar ou remover, o arquivo antigo é apagado. No painel do
contato aparece a miniatura e "Copiar imagem", que põe um PNG na área de
transferência (outros formatos passam por canvas).
`migrateFollowupDays` (marcador `app_config/followup_days_v1`) truncou os
`followupAt` com hora e estimou o passo de quem já estava na etapa pelo
contador de toques (máximo 3). No placar, "follow-up em dia" compara o dia.
Testes: `api/test/followup-contacts.test.js`, `lead-flow.test.js`,
`routes.when-canon.test.js`, `routes.scoreboard.test.js`; no navegador,
`node scripts/review/followup-contacts.mjs` e
`node scripts/review/agenda-followup.mjs` em `packages/web`.

### Reuniões com o cliente — 05/10/2026

A reunião com cliente mora no lead dele (`customer.leadId`), nos campos da
integração (`integrationAt`, `integrationCallUrl`, `integrationMeetEventId`),
e é resumida pelo mesmo poller de `call-summaries.js` (`kind: "integracao"`).
`POST /api/customers/:id/meeting` marca a próxima: se a anterior já aconteceu,
tenta resumi-la, solta a sala e cria Meet novo (título "Reunião"); se ainda vai
acontecer, só remarca. Sala reaproveitada não ganha resumo novo, porque o dedup
compara `integrationSummaryFor` com o id do evento. Transcrição antiga ainda
pendente devolve 409 `previous_without_summary` e só segue com `force`.
`POST /api/customers/:id/meeting-summary` gera o resumo pela permissão de
Clientes. Na ficha lateral, a seção Reuniões mostra próxima reunião, último
resumo e o motivo quando ele não sai; ⋯ → "Histórico e resumos" abre a vista
própria (`components/customer-history.jsx`): reuniões, resumo escolhido e timeline. Testes: `packages/api/test/customer-meeting.test.js`.
Correção junto: `repo.listWhere` (db.js) mandava a chave de uma faixa sem
limite como parâmetro sem placeholder, e o Postgres recusava a consulta; desde
`6aa068f5` (17/09) `GET /api/activities?lead=` sem `since` voltava 500 e toda
timeline de lead (Pipeline, Atividades, Clientes) aparecia vazia, com os
resumos de call. O SQL agora sai de `listWhereSql`, testado em
`db-listwhere.test.js`.

### Alvos progressivos da Visão Geral — 21/09/2026

O card da meta avança o alvo visual para 120%, 140%, 160% etc. assim que o
resultado atinge o alvo anterior, apenas em períodos não encerrados. A meta
cadastrada e o percentual realizado sobre ela são preservados. `goal-milestone.js`
centraliza o alvo, o valor faltante, a diferença para o pace e o ritmo diário
necessário. Termômetro e comparação da projeção usam o mesmo alvo. Períodos
encerrados conservam a meta original; sem dias restantes não há divisão.
Testes: `test/goal-milestone.test.js` e `scripts/review/goal-milestones.mjs`
em `packages/web`.

## Planos, plano do cliente e acesso (02/10/2026)

**Catálogo único.** A coleção `plans` (docs com `v: 2` e `code`) é a fonte do
que se vende: linha, pacote, preço por ciclo, limites, entregáveis e o produto
em que o plano libera acesso (`access.product`: `leverads` | `leverprice` |
vazio). O id é determinístico (`plan_<saas>_<code>`) e o código é o mesmo de
`lead.dealProduct`. O `calc.catalog` de `pt_leverads` / `pt_leverads_slides` e o
`calc.mentoria.products` de `pt_mentoria` são PROJEÇÃO dos planos
(`syncPlanCatalogProjection`, a cada escrita de plano e a cada boot); o renderer
das propostas não mudou e a projeção não regrava proposta gerada. A exceção é a
proposta de trabalho do deck de slides, que copia a tabela do template quando o
closer a abre (`syncProposalCatalog`, ver o card de Minhas atividades). Linhas, régua
contas → pacote e adicionais moram em `app_config/plan_catalog_<saas>`. A
semente (`ensurePlansCatalog`, marcador `app_config/plans_catalog_v1`) nasce do
catálogo que está no BANCO. `migrateCatalogPricing` / `pricingV` ficaram
congelados: reprecificar é editar o plano, que sobe `priceVersion` e guarda o
`priceLog`. Doc de `plans` sem `code` é o cadastro antigo e segue o CRUD
genérico sem regra. Sem planos semeados, o bootstrap e a edição de template
seguem pelo caminho antigo.

**Lever Price · Start (27/11/2026).** `price_start` é o pacote de entrada do
Lever Price: só anual (12× R$ 350), 1 conta conectada e teto de anúncios
(`PRICE_START_LISTINGS` em `shared/plan-resources.js`, que só vale até o plano
nascer). Nasce por `ensurePriceStartPlan` (boot, como o teste grátis: só cria
se faltar, nunca regrava) e vai aos templates pela projeção. A régua não o
sugere (`priceTier` pula `PRICE_TIERS_MANUAIS`); o closer escolhe na tela
zero. O limite `accounts` passou a valer também em plano do LeverPrice
(`planLimitsOf`), só como dado comercial: plano do Price sem a chave segue sem
limite de contas e nada dele vira campo da org do LeverAds. Testes:
`plan-catalog.test.js`, `lever-price-start.test.js`.

**Teste grátis (28/10 e 30/11/2026).** São dois planos com `trial.days`:
`price_teste` e, desde 30/11, `ads_teste` (`ensureAdsTrialPlan`, nascido do Ads
Essencial, só cria se faltar). Fecham com `planClosed: "teste"` e R$ 0. O lead
em teste é ganho para o fluxo (`isWonLead`: cliente, integração, robôs), mas
**não é venda**: conta de venda usa `isSoldLead` (`crm/stages.js`) ou
`winsIn`, que já o exclui (meta, placar, remuneração, Financeiro, marketing). A
call dele é "realizada" e a indicação paga só a reunião. Vale também para os
testes antigos. Na conversão (`convertTrial`, em `syncWonLeadDeal`), o `wonAt`
passa para o dia dela, e o Purchase da Meta, que não sai mais no começo do
teste, sai com o valor (marca `customer.purchasePending`; teste de antes de
30/11 não tem a marca e não manda outro). Testes: `trial-close.test.js`.

Invariantes: (1) **só admin escreve plano v2, a configuração do catálogo e a
tabela de preço pelo template** (403 no servidor; a key mestre passa);
(2) plano em uso não se apaga (409), arquiva; (3) ciclos e planos de fechamento
têm uma fonte só, `plan-cycles.js`, importada também pela SPA (os dois
Dockerfiles de build web copiam o arquivo, como o `lead-grade.js`); (4) a régua
contas → pacote (`pkgOf`) aplica o mapa do banco POR CIMA do padrão do código,
então faixa nova do form não cai em Essencial calada.

**Plano do cliente.** `customers` e `subscriptions` guardam `planCode`,
`planCustom` (venda fora do catálogo), `planCycle` (cliente) e `planSnapshot`
(retrato do plano na venda: preço de tabela, versão, limites, produto de
acesso). `customer.plan` continua sendo o mesmo rótulo de texto, derivado.
Nenhuma régua de receita lê esses campos. `plan_changes` (PRIVATE, append-only)
registra início, reedição do fechamento, upgrade, troca agendada/aplicada,
upsell, churn e edição manual; leitura por `GET /api/customers/:id/plan-history`
e `GET /api/plan-changes`. O backfill (`backfillCustomerPlans`, marcador
`app_config/customer_plans_v1`) não inventa preço de tabela histórico e não toca
arr, preço, ciclo nem rótulo.

**Mais de um produto por cliente (02/10/2026).** O plano vive na ASSINATURA:
um cliente pode ter o LeverAds num plano e o LeverPrice em outro, cada um com a
sua assinatura (no máximo uma viva por produto; do mesmo produto é troca de
plano). `POST /api/customers/:id/subscriptions` abre a assinatura de um produto
novo (1ª fatura em aberto, ARR somado por `syncCustomerArr`). O cadastro do
cliente espelha a assinatura PRINCIPAL (a mais antiga viva com plano) em
`planCode`/`planSnapshot`/rótulo e lista todos em `customer.products`
(`syncCustomerPlanFromSub`). Os direitos saem por produto (um por grupo de
assinaturas), e os números da tela Planos contam o cliente em cada plano com o
valor da assinatura dele; o caixa, que é por cliente, é repartido na proporção
do contratado. Na ficha, tudo fica em Gerenciar cobranças: "Produtos
contratados" (Mudar plano, Adicionar produto) e "Contrato" (status do
pagamento, valor anual, cliente desde, churn). Teste: `multi-product.test.js`.

**Produtos ativos e vigência no card do cliente (26/10/2026).** O card (peek) da
tela Clientes lista as assinaturas vivas (`active`/`past_due`) com plano, "em
dia"/"em atraso" e vigência (`components/customer-active-products.jsx`). Não
existe campo de vigência gravado: `shared/contract-terms.js` a deriva (início =
`startedAt`/criação da assinatura, a principal considera `customer.startedAt`;
duração = contrato vendido no `planSnapshot`/`planCycle`; fim = `periodEnd`
quando o ciclo de cobrança cobre o contrato, senão início + N× o contrato). Plano
anual cobrado por boleto/PIX parcelado tem ciclo `monthly` só para cobrar, então
`periodEnd` sozinho mostraria o fim do mês. O mesmo bloco aparece no card do lead
em Integração (`LeadActiveProducts` em `deal.jsx`), que acha o cliente por
`GET /api/customers?lead=<id>` e some se o lead ainda não virou cliente. Teste:
`contract-terms.test.js`.

**Card da Integração com a implantação já marcada (26/10/2026).** A integração da
implantação inicial vive no lead (`integrationAt`, `integrationCallUrl`), não em
`onboarding.meetings`. O `OnboardingDrawer` (`onboarding-card.jsx`) agora lê o
lead de origem: com integração marcada mostra o bloco "integração marcada"
(quando, integrador, sala, origem link/equipe, confirmação) e, se ela ainda está
no futuro, deixa "marcar outra reunião" (`RecordMeetings collapsed`) e "copiar
link de convite da agenda" atrás de botões em vez de abertos.

**Acesso e limites.** `entitlements.js` calcula, por cliente × produto, o acesso
(status da assinatura) e os limites (do `planSnapshot`, não do plano vivo). O
adaptador do LeverAds (`leverads-access.js`) **só libera** por padrão (decisão de
19/10/2026: cliente com acesso legado não perde acesso por cobrança desatualizada
aqui): corte de `payment_active` só com `LEVERADS_ACCESS_CUT=1`; sem ele o corte
vai para `report.held`, nem o run manual corta. Ele escreve `payment_active` e compara
os limites (contas → `paid_seats`, cota de OEM → `creator_quota_*`, Price →
`leverprice_enabled`) em `report.limits`. Por padrão os limites são só
relatório; com `apply` **e** `LEVERADS_LIMITS_APPLY=1` (ou `{applyLimits:true}`
no run manual), e só pela rota de serviço, o plano é gravado na org por
`PUT /api/service/cockpit/orgs/:id/entitlements` do LeverAds (payment_active +
campos do plano + cliente/plano de origem, idempotente; LeverAds migration 240).
Venda personalizada, plano não identificado e org self-service (`plan_id`)
continuam só no relatório. `/api/entitlements/{status,run,customers/:id}`
são as rotas; `/api/leverads-access/*` segue como alias. As duas famílias pedem
a tela Clientes, e forçar `apply` pede etiqueta admin.

**Recursos do plano = recursos da org no LeverAds.** `plan-resources.js` é o
registro único (compartilhado com a SPA, copiado nos Dockerfiles): limites
(`accounts` → `paid_seats`, `copiesPerDay` → `per_seller_daily_limit`,
`oemPerMonth` / `oemPerYear` → `creator_quota_limit` com período mensal ou
anual, `listings` do Price) e módulos
(`bulkEdit`, `copyRules`, `stockMirror`, `sac`, `aiQuestions`, `compat`,
`oemCreator` → as flags `*_enabled` da org). Recurso novo entra nessa lista e
aparece sozinho no editor de plano, no retrato da venda e no relatório.
Limite ausente = não se aplica; `null` = ilimitado; módulo ausente = o plano
não diz nada (não é comparado). `ensurePlanResources` (marcador
`app_config/plan_resources_v1`) preencheu os planos de assinatura do LeverAds
com todos os módulos, cópias por dia por conta de destino (teto de 8.000: Escala
8.000, Essencial 500) e o Criador OEM só na linha "+ OEM" (200 por mês no
Essencial, ilimitado no Escala), conforme a planilha "planos lever" de
02/10/2026. Estoque Espelho é recurso próprio, não é a equalização da
apresentação. A mesma migração renomeou os planos como a planilha os chama
("Ads Essencial", "Ads Escala", "Ads Enterprise" e as versões "+ OEM"; os
códigos `ads_*` / `oem_*` não mudaram), só onde o nome ainda era o da semente. A
edição da tabela de preço pelo template preserva esses campos.

**Tela Planos (Comercial → Planos, só admin).** `web/src/screens/plans.jsx` é a
gestão do catálogo: agrupa por PRODUTO (`plan.product`: `leverads`, `leverprice`
ou `mentoria`, lista em `PLAN_PRODUCTS`), com filtro por produto na listagem. Mostra preço,
limites e recursos, e quanto cada plano rende: `GET /api/plans/stats/:saas`
(só admin) devolve assinantes ativos e churnados, contratado (`customer.arr`
dos ativos), MRR e recebido (`cashReceivedByCustomer`) por plano, mais os
baldes `custom` e `none` de quem está fora do catálogo. A linha abre a ficha
do plano (assinantes, histórico de preço) e o formulário de criar/editar é
`components/plan-editor.jsx`. O produto do plano define em que sistema a
assinatura libera acesso (`planAccessOf`). A aba Cobranças de Clientes não tem
mais catálogo; o cadastro antigo de `plans` aparece em "Avulsos".

**Próximo passo das Atividades (05/10/2026).** Indo pra Integração ou Ganho
(e no produto ofertado de Call → Follow-up), o produto vendido sai de
`closingPlansOf(saas)` (`web/src/lib/payments.js`): os planos vivos de
`CONFIG.plans` (sem arquivado nem `legacy`), agrupados por produto e na ordem
do catálogo (`slimPlan` leva `order`), com os preços da projeção
`CONFIG.proposals.catalog` e, no fim, o que só a apresentação vende. Plano
"sob consulta" entra sem preço. O "Plano fechado" mostra só os ciclos que o
plano vende (compra única = Serviço único). A seção não usa `<select>`
nativo: `SelectPopover` (com grupos), `PopoverWithCustom`,
`PaymentMethodPicker` e `DealPlanField` (`components/lead-blocks.jsx`) e o
`Choice` segmentado. O gate do board e o modal de link seguem no
`DealProductField`. No navegador: `node scripts/review/today-closing.mjs` em
`packages/web`.

O Próximo passo não oferece Ganho (`withoutWonStep`): a Integração registra o
mesmo fechamento; sem Integração na lista ela entra no lugar, e funil sem etapa
de Integração mantém o Ganho. O destino `contato` (Qualificando) é a Nutrição
pelo nome, nunca o No show ou o Dia 2, que também têm kind `contato`. A aba
Integração tem "A venda" e "A entrega"
(responsável, closer, `lead.integrationNote`, que vai pro Resumo do cliente e
pro briefing, e a agenda). **Venda com mais de um produto:** `lead.dealItems`
= `[{ product, planClosed, amount }]` só com 2+ itens; o 1º espelha
`dealProduct`/`planClosed` e `lead.amount` é a SOMA (meta, receita do closer e
Purchase seguem o total). `dealItemsOf` (`crm/won-lead.js`) normaliza; o
`convertWonLead` abre uma assinatura por item recorrente (uma por produto) e o
ARR inicial anualiza cada item pelo próprio ciclo; reeditar um fechamento
multiproduto só atualiza o cadastro (assinaturas são da ficha). O valor é
texto (`parseMoneyInput` aceita `3.582,50`). Teste: `multi-product.test.js`.

**Próximo passo da Integração (06/10/2026).** Além de Acompanhamento, a
atividade de Integração tem "Reunião feita · seguir depois" (o `retry`: toque
"integração feita" + quando voltar; com o toque e o GPS depois do horário, o
compromisso conta como cumprido e o item sai de pendente) e "Remarcar
integração" (pseudo-kind `remarcar`, só na Integração): novo horário na agenda
do integrador por `POST /api/leads/:id/integration-meeting`, a mesma régua da
reunião da ficha do cliente (`scheduleIntegrationMeeting` em
`google/routes.google.js`: sala usada é solta, 409 `previous_without_summary`
sem `force`). O card fica na etapa. `migrateReuniaoNaIntegracao` (marcador
`reuniaoNaIntegracaoV1` por produto) pôs os dois nos `nextSteps` salvos.

**Etapa na ficha do lead (06/10/2026).** A ficha aberta fora do Pipeline
(Atividades, Inbox, Agenda…) não tem mais "avançar etapa →"/"← voltar" pela
ordem do funil, `<select>` de etapas nem "marcar ganho/perdido". A seção
**Etapa** (`LeadStageSection`/`leadStageMoves` em `screens/deal.jsx`) mostra os
mesmos destinos do Próximo passo (`destinationsFor` + `withoutWonStep`, sem o
retomar) e um `SelectPopover` com as outras etapas agrupadas por fase (sem Ganho
quando há Integração). Tudo passa pelo `moveStage` (gates e confirm de desfazer
venda). O rodapé da ficha do Pipeline usa o mesmo bloco (`LeadStageMoves`
compacto, sem "Avançar →" nem "Descartar lead"); a coluna Ganho segue no quadro
para o arraste. O gate de movimento (`components/stage-move.jsx`) não usa
`<select>` nativo: `SelectPopover`, `Choice`, `PaymentMethodPicker` e
`PopoverWithCustom` (o `DealProductField` também), e o valor aceita
`3.582,50` (`parseMoneyInput`). Um Esc fecha o gate (antes o 1º só tirava o
foco do select). No `SelectPopover`, o Esc chega ao `useEsc` e fecha a lista.

**Link de convite da agenda (07/10/2026).** Cada usuário cadastra o seu em
Configurações → Integrações → Minha conta Google (`users.bookingUrl`, só https,
gravado pelo `PATCH /api/auth/me`, que aceita o campo sem o nome; sai no
`publicUser`). `components/booking-link.jsx` mostra copiar/WhatsApp/abrir ao
escolher o integrador no gate de Integração e no Próximo passo das Atividades.
A mensagem (`bookingInviteText` em `lib/wa-copy.js`) leva o link curto
`/a/:userId?s=<produto>&t=integracao`: rota ABERTA em `auth/auth.js` que monta
`auth/booking-page.js` (og em português + redirecionamento pra agenda). O link
do Google tem preview fixo em inglês para quem não está logado. `/a/` está em
`OPEN_PREFIXES` e no `location` público do `deploy/nginx.allinone.conf`
(`nginx-superficie-publica.test.js` trava os dois juntos). Copiar/mandar link
de call e integração usam `meetingInviteText` (dia e hora de Brasília, 45 min).

**Marcação pelo link → integração no card (07/10/2026).** `google/booking-sync.js`
(rotina do domínio Google, `start` em `google/index.js`) lê as mudanças da agenda
primária de cada usuário com `bookingUrl` e Google conectado (Calendar com
`syncToken`; estado em `app_config/booking_sync_<user>`; a 1ª leitura só guarda o
ponto de partida). Passe a cada 2 min; cada agenda a cada 15 min, ou a cada passe
nas 24h depois de um clique. Evento novo, futuro, organizado pela pessoa, com
convidado e que não é do cockpit (ids conhecidos nos leads/consultas ou descrição
"Lead: …") liga ao lead em Integração/Pós-venda por e-mail, telefone escrito no
evento ou clique no link curto (`/a/:id?l=<lead>` grava `lead.bookingClick`; robô
de preview não conta). Ligado: `integrationAt`, integrador e a sala da marcação
(`integrationCallUrl`/`integrationMeetEventId`/`integrationMeetOrganizer` = a
pessoa, então o `autoIntegrationMeet` não cria outra e o espelho pessoal não
duplica), `integrationBookedVia: "link"` + `integrationBookedEventId`, atividade e
aviso no sino. Remarcar/cancelar na página do Google acompanham; card com outra
integração por vir não é sobrescrito pela ligação automática (só avisa); ligar à
mão pelo sino (`linkEvent`) substitui essa integração e apaga a sala antiga
(24/10/2026); marcação sem card avisa quem integra (só
com clique recente ou texto de agendamento no evento).
O clique (48h, sinal fraco) não liga a marcação a um card que já tem outra
integração por vir: vira marcação sem card (23/11/2026: o clique da Andrea
levou as marcações do Gabriel e do Ronaldo, com e-mails fora dos cards, para o
nome dela). O nome de quem marcou, quando o convidado vem sem nome, sai do
"Reservado por" da descrição (`bookerName`).

**Conflito operador × cliente no horário da integração (07/10/2026).** A grade
de integração (Próximo passo, Remarcar e o gate do `stage-move`) soma ao que o
cockpit sabe os horários ocupados da agenda do Google de quem integra
(`GET /api/google/busy`, só intervalos, 60s de cache em `googleUser.listBusy`;
`useGoogleBusy`/`withGoogleBusy` em `today.jsx`) e trava o horário cuja meia
hora seguinte está ocupada (`hourLong`: a integração dura 1h). Sem Google
conectado vale só o cockpit, e a grade diz isso. Ao salvar, o PATCH do lead e o
`scheduleIntegrationMeeting` conferem de novo (`crm/integration-slot.js`: outro
card do mesmo integrador sobreposto e, com Google, a agenda lida ao vivo;
Google fora do ar não trava) e devolvem 409 `integration_slot_taken` com o
motivo, que as telas mostram (`moveErrorText`). Copiar/mandar o link de convite
grava `integrationLinkSentAt`/`integrationLinkUser`: o card fica "aguardando o
cliente marcar" por 7 dias (`bookingLinkPending`), o Próximo passo abre em
"Enviar link" e marcar na grade por cima pede confirmação. A rotina das
marcações limpa o pendente e avisa quando a marcação cai em cima de outra
integração do mesmo integrador.

**Marcação sem card, ligada à mão (07/10/2026).** Quando a rotina não acha o
card (link do Google mandado direto, e-mail/telefone diferentes), o aviso no
sino leva `link: { screen, booking: <eventId>, bookingUser }` e abre o
`BookingLinkModal` (`components/booking-link.jsx`): cards em Integração/Pós-venda
de quem recebeu, "aguardando marcar" primeiro, com busca. "Ligar" chama
`POST /api/google/bookings/:eventId/link` (`linkEvent` em `booking-sync.js`, que
lê o evento ao vivo pelo `googleUser.getEvent`) e liga igual à automática: sala
da marcação, atividade, aviso marcado como lido. Recusa marcação cancelada (410),
já ligada a outro card ou card com outra integração por vir (409).

**Marcação sem card: fixa no sino, limpar e pré-bloqueio (12/11/2026).** O
aviso `booking-orphan:<evento>` fica no TOPO do sino (`pendingBookingNotices` em
`tasks/tasks-core.js`) até um card ter a marcação, o cliente cancelar
(`settled`) ou a pessoa limpar o aviso; o horário passar não tira mais (a
marcação de 10/11 caiu atrás de ~900 avisos de tarefa antes de ser ligada).
Cada linha do sino tem um × discreto: `POST /api/notifications/clear` grava
`cleared` (some da lista e do não lido, mas fica no banco porque as rotinas usam
a chave do aviso pra não repetir). Junto com o primeiro aviso, `booking-sync.js`
cria um compromisso `agenda_blocks` com `booking: { eventId, user, who, at }`
(id `ab_booking_<evento>`, `kind: "event"`) na agenda de quem recebeu: a grade
do cockpit, o SDR e Minhas atividades tratam o horário como ocupado. Remarcar
no Google move o bloqueio; ligar a um card (automática ou à mão), cancelar ou
apagar o evento no Google, ou remover na Agenda tira o bloqueio, que não volta.
Na Agenda ele não se arrasta e o clique abre o `BookingLinkModal` com
"liberar horário" (confirmação; o evento do Google não muda).
Marcação que já passou não liga a card (`linkEvent` devolve 409 com a data):
em 12/11/2026 o aviso fixo da marcação de 10/11 do Lukas foi ligado ao card do
Emerson, que ficou com a integração no dia errado. No sino, o aviso com
`link.until` vencido mostra "Já passou · limpe no ×" e não abre a escolha.
Marcação feita pelo link mandado da ficha do cliente cai na Implantação ou no
acompanhamento (`meetings[]`), não no card do negócio.
A Agenda desenha essas reuniões dos registros (`GET /api/agenda/record-meetings`,
`listAgendaRecordMeetings` em `calls/record-meetings.js`; canceladas fora, 60
dias de histórico) como integração/reunião na cor de quem atende, sem arrastar,
e o clique abre a ficha do cliente; a que nasceu de um compromisso da Agenda
(`agenda_blocks.meeting`) aparece só pelo compromisso. Antes de 12/11/2026 elas
não apareciam (caso Emerson Tratores).
Prévia com o funil atual e um lead por etapa: `?shell&etapas#today` ou
`#pipeline` (`preview/etapas-mock.js`); revisão:
`node scripts/review/lead-stage.mjs` em `packages/web`.

**LeverId (auth novo).** O desenho segue o spike de assinaturas (branch
`feat/auth`): o LeverId guardará só o direito de acesso org × produto, com o
código do plano e sem preço; preço e cobrança ficam aqui e os limites são
aplicados em cada produto. `orgRefOf` já resolve `leveradsOrgId` hoje e `orgId`
depois. Ainda NÃO existe: adaptador do LeverId (depende da migration
`product_grants` + RPC no repo LeverId) e integração com o LeverPrice. A
escrita de limites no LeverAds já existe (acima), atrás de
`LEVERADS_LIMITS_APPLY`; o corpo dela (produto, plano, acesso) é o mesmo que o
`set_product_grant` vai receber.

**Versões e novidades (19/10/2026).** Domínio `releases/`, tela `releases`
(só a etiqueta admin: `adminStrict` no NAV e a rota confere de novo).
`GET /api/releases/apps` lê a versão NO AR de cada app (`app-versions.js`):
Cockpit = impressão do build (`/api/health.build`, ele não tem número de
versão), LeverAds = `{LEVERADS_API_URL}/api/version` com os workers, LeverId =
`{IDENTITY_AUTH_URL}/health` do GoTrue, LeverPrice = só "responde" em
`{LEVERPRICE_API_URL}/api/health` (sem endpoint de versão). Falha de um app não
derruba os outros. As novidades de produto ficam na coleção PRIVATE
`product_updates` (`/api/releases/updates`, rascunho → publicada; a data é a
da 1ª publicação) e saem em `GET /public/updates/:saas` (aberta, só
publicadas, sem autor) — o LeverAds lê com cache e mostra na página que abre
pela versão da sidebar. O build do próprio Cockpit aparece só nesta tela (não na
navegação). Teste: `releases.test.js`.

Validação: `node --test packages/api/test/plan-*.test.js packages/api/test/entitlements.test.js packages/api/test/plano-no-cadastro.test.js`
e, no navegador com mocks, `npm run test:review:plans -w packages/web`.

**Eventos dos produtos e timeline única (20/10/2026).** Fases 1.1 e 1.2 do
plano do Lever CRM, no domínio `events/`. Os produtos não escrevem no banco do
cockpit: publicam em `POST /public/events/v1` (aberta no gate de sessão).

- **A credencial do envio:** HMAC-SHA256 de `${timestamp}.${corpo cru}`, com o
  segredo do emissor em `LEVER_EVENTS_SECRET_<EMISSOR>`. Os headers são
  `x-lever-source`, `x-lever-timestamp` (ms, janela de 5 min) e
  `x-lever-signature`. Emissor sem segredo recebe 401.
- **Idempotência:** o envelope (`event_id`, `type` com ponto, `occurred_at`, e
  opcionalmente `lever_id`, `org_id`, `product`, `subject{email,phone}` e
  `payload` de até 16 KB) vira `crm_events` com id `emissor:event_id`.
  Reenvio devolve `duplicate: true` e não regrava.
- **Processamento:** casa `org_id` com o cliente (`leveradsOrgId`/`orgId`), e
  `lever_id`, e-mail ou telefone com o lead (régua do dedup). O resultado vai
  para `timeline_events`, só de inserção, com id `tl:` + o do evento.
- **Reentrega:** sem dono vira `unmatched` e com erro vira `failed`. O job
  `crmEvents` tenta de novo com espera de 2 min a 24 h; depois de 8 tentativas
  o evento vira `dead`.
- **Timeline única:** `GET /api/customers/:id/timeline` e
  `GET /api/leads/:id/timeline` juntam na leitura `timeline_events`,
  `activities` dos leads do cliente, `plan_changes` e `ticket_events` dos
  tickets dele, cada item com `origin`. O lead vê também a história do cliente
  que gerou.
- **Caixa de entrada:** `GET /api/crm-events?status=` (guard de Clientes).
- **Coleções:** as duas são PRIVATE.
- **Teste:** `crm-events.test.js`.

**Ciclo de vida do cliente, empresa e workspaces (20/10/2026).** Fases 1.3 a
1.5 do plano do Lever CRM, em `customers/lifecycle.js`. Decisão: não há
coleções novas de Pessoa e Empresa; tudo se apoia no que já existe.

- **Empresa:** derivada na leitura. Razão social e CNPJ vêm de
  `customer.fiscal`; o domínio, do 1º e-mail não gratuito.
- **Contatos:** `customer.contacts[]` (papel decisor, financeiro, usuário ou
  ponto focal), mais o cadastro e o lead da venda, sem repetir e-mail. A
  edição é por `PUT /api/customers/:id/contacts`; o `leverId` do contato só
  vem de evento, nunca da tela.
- **Estágio e status financeiro:** o cliente ganha `lifecycle` (integracao,
  ativo, risco ou churn) e `financialStatus` (aguardando_pagamento,
  adimplente ou inadimplente). Os dois são derivados de assinaturas, faturas,
  `onboardings` e `health` < 50. Cada mudança vira item datado da timeline
  (`customer.lifecycle_changed`, `customer.financial_status_changed`).
  **Nenhum dos dois corta acesso;** isso continua só no sync de acesso.
- **Workspaces:** coleção `workspaces` (id `produto:tenant`), espelhada do
  vínculo do cliente e das orgs do LeverAds, inclusive as sem cliente.
- **Job `crmLifecycle`:** recalcula a cada 15 min.
- **Rotas:** `GET /api/customers/:id/profile`, `GET /api/customers/workspaces`
  e `POST /api/customers/lifecycle/run`.
- **Efeitos do evento processado:** recalcula o cliente e grava o `lever_id`
  no lead e no contato que casou pelo e-mail, sem trocar um que já exista.
  Evento sem `product` (o LeverId) casa o e-mail em qualquer produto.
- **Teste:** `crm-lifecycle.test.js`.

**Integração como registro do cliente (20/10/2026).** Fase 1B do plano do
Lever CRM, em `customers/onboardings.js`. **Ganho e integração são coisas
diferentes:** a venda é fato do lead (`customerId`/`wonAt`; no funil o Ganho
vem antes da Integração), e a integração é do cliente.

- **Coleção:** `onboardings`, com `customer`, `lead` opcional, `kind`
  (implantacao, novo_produto, reintegracao, migracao ou treinamento), etapas
  (aguardando_kickoff, kickoff, configuracao, treinamento, go_live, concluida,
  cancelada), integrador, kickoff, go-live previsto e real, e checklist em
  `items[]` (lado lever ou cliente).
- **Concluir exige o checklist em 100%.** Cada mudança de etapa vira item da
  timeline e recalcula o `lifecycle` do cliente.
- **Rotas:** `GET|POST /api/customers/:id/onboardings`,
  `GET|PATCH /api/customers/onboardings/:id`,
  `GET /api/customers/onboardings?open=1` e
  `POST /api/customers/onboardings/backfill {apply}` (dry-run por padrão).
- **Espelho do card (legado):**
  - o PATCH de lead com `stage`, `integrationAt` ou `integrator` chama
    `syncLeadOnboarding`;
  - ela cria uma integração `source: "lead"` quando o card entra em Integração,
    quando marcam horário de integração ou quando o plano vendido tem
    `requiresIntegration`;
  - **vender não abre integração;**
  - ela acompanha a etapa (Pós-venda = concluída) até alguém editar pela
    integração (`managed: true`).
- **Venda desfeita:** `revertWonLead` cancela a integração que nasceu dela e
  ainda não começou.
- **Reunião com Meet próprio (1B-b),** em `calls/record-meetings.js`: a
  integração e o acompanhamento de CS (`cs_followups`) guardam `meetings[]`.
  - **Rotas:** `POST|PATCH|DELETE /api/customers/{onboardings|followups}/:id/meetings[/:mid]`,
    `.../summary` e `GET /api/customers/:id/record-meetings`.
  - **Comportamento:**
    - a sala nasce na conta @leverads do responsável, ou na do time onde
      `teamMayOrganize`;
    - o convite vai para os contatos do cliente;
    - remarcar move o evento e cancelar apaga;
    - há conflito com outra reunião do mesmo responsável, com o card do lead e
      com a agenda do Google.
  - **Resumo:** o job `recordMeetingSummaries` resume pela IA de integração,
    grava `meeting.summarized` na timeline e leva as pendências para o
    checklist.
  - **Reunião da ficha:** `POST /api/customers/:id/meeting` agora cai na
    integração aberta mais recente ou num check-in novo (`meetingHostFor`). Não
    mexe mais no lead nem exige `leadId`; data e responsável são validados antes
    de criar qualquer registro.
  - **Tipo e link da agenda (22/10/2026):** a ficha ("+ novo → Reunião de
    integração ou CS") escolhe o tipo: uma integração ou acompanhamento aberto,
    ou um acompanhamento de CS novo (check-in, QBR, renovação, risco). O
    `host` vai no corpo e o nome do tipo vira o `label` da reunião. Call de
    venda com vendedor não é por aqui: é pelo Negócio. "Enviar link da agenda"
    chama `POST /api/customers/:id/meeting-link`, que carimba `bookingLink` no
    registro, e o link curto leva `?c=<cliente>`. A `booking-sync` procura
    esses registros antes dos cards. A marcação que casar por e-mail ou
    telefone de um contato, ou pelo clique, entra em `meetings[]` do registro
    com a sala da marcação (`bookedVia: "link"`). Remarcar ou cancelar no Google
    acompanha. O link vale 14 dias. Reuniões que o cockpit criou nos registros
    contam como eventos conhecidos; antes, casavam com o lead da venda pelo
    e-mail e viravam "integração marcada pelo link". Testes:
    `booking-sync.test.js` e `customer-meeting.test.js`.
  - **Ainda no lead:** a reunião da implantação marcada no card
    (`integrationAt`, `/api/leads/:id/integration-meeting`).
  - **Utilitários de horário:** `google/meet-time.js` (`callMoment`,
    `wallClockBrt`, `teamMayOrganize`), extraídos de `routes.google.js`.
  - **Teste:** `customer-meeting.test.js`.
- **Teste:** `crm-onboardings.test.js`.

**Pós-venda: health, receita e alertas (20/10/2026).** Fase 3 do plano do
Lever CRM.

- **Health score** (`customers/health.js`, job `crmHealth` a cada 6 h,
  `POST /api/customers/health/run`): soma de quatro partes, com valor neutro
  quando falta o dado:
  - pagamento, 40 (pelo `financialStatus`);
  - NPS, 20 (última nota);
  - suporte, 20 (tickets abertos, prioridade);
  - resultado, 20 (pedidos dos anúncios em 30 dias pelo `orgSnapshot`).

  Grava `health`, `healthParts` e `healthAt`. A troca de faixa (< 50, < 70)
  vai para a timeline, e a queda avisa o dono da conta (`health_drop`).
- **Receita** (`customers/revenue.js`, `GET /api/customers/revenue?from&to&saas`):
  movimentos de MRR do `plan_changes` (novo, expansão, contração, churn,
  líquido), renovações em 7/15/30/60 dias e aging das faturas vencidas
  (1-30, 31-60, 61-90, 90+). O card `RecurringRevenueCard` fica na análise de
  Clientes.
- **Alertas** (`customers/crm-alerts.js`, job `crmAlerts` de hora em hora,
  `POST /api/customers/alerts/run`): cada aviso tem chave própria (índice
  `notifications_key_idx`) e vai para o dono do registro.
  - Renovação a 30/15/7 dias; aos 30, abre um acompanhamento `renovacao`.
  - Pagamento recusado no MP nas últimas 24 h.
  - Ganho há 7+ dias sem fatura paga.
  - Go-live previsto vencido.
  - Proposta não aceita vencendo em 24 h (`state.validUntil` dd/mm/aaaa).
  - Lead novo com o 1º contato vencido.
  - Follow-up sem próximo contato, só para quem entrou na etapa nos últimos
    30 dias.

  A notificação com `link.customer`, `link.onboarding` ou `link.lead` abre o
  card certo.
- **Teste:** `crm-portfolio.test.js`.

**Comercial: tipo de negócio, distribuição, tags, propostas e views
(20/10/2026).** Fase 2 do plano do Lever CRM.

- **Tipo de negócio:** o lead ganha `dealType` (nova_venda por padrão, upsell,
  renovacao ou reativacao; `crm/lead-tags.js` normaliza no POST/PATCH).
  - "Novo negócio" no card do cliente (`components/deal-meta.jsx`) abre um
    lead já com `customerId`, na etapa de proposta.
  - Negócio extra ganho carimba `wonAt` sem criar cliente (`won-lead.js`).
    Como ele nasce com `customerId`, `isWonLead` (API `stages.js` e espelho
    `web/src/lib/funnel.js`) conta o negócio extra pelo `wonAt` ou pela etapa,
    nunca pelo `customerId` (23/10/2026: antes ele aparecia em "Últimas vendas"
    e no placar desde a criação). A migração de boot `backfillWonAt` também
    ignora negócio extra; antes ela carimbava `wonAt` nele a cada deploy.
  - Puxado de volta da região de venda, ele perde só o `wonAt`, nunca o
    vínculo (`lead-flow.js`).
- **Cancelar a venda (04/11/2026):** ir pra Perdido/Desqualificado não desfaz
  a venda (churn), então card vendido que caía na perda por engano seguia
  contando (caso Marlininilson). `POST /api/leads/:id/cancel-sale`
  (`crm/sale-cancel.js`) cancela de propósito: negócio novo passa pelo
  `revertWonLead` e perde `customerId`/`wonAt`; negócio extra perde só o
  `wonAt`. Com `stage` (+ `lostReason`/`lostNote`) move junto; card na região
  de venda exige `stage`; cobrança real do MP dá 409 antes de mexer em nada.
  No gate de perda (`MoveLeadModal`), card com venda (`hasSaleRecord`) escolhe
  "Cancelar a venda" ou "Manter (churn)"; na ficha, card perdido que ainda
  conta como venda mostra o aviso com "cancelar venda". O confirm de "DESFAZ o
  fechamento" da ficha não aparece mais indo pra perda. Teste:
  `routes.sale-cancel.test.js`.
- **Distribuição de leads:** com `product.leadDistribution = "round_robin"`,
  o `autoLeadOwner` passa a vez entre os SDRs presentes (pula `awayUntil` no
  futuro e inativos; estado em `app_config/lead_rr_<saas>`). Sem a opção,
  continua escolhendo só quando há um SDR.
- **SDR de quem agendou (07/12/2026):** quem leva o card para a etapa de call
  vira o SDR (`owner`) dele. A regra mora no `applyStageMove`
  (`crm/lead-flow.js`, `schedulerSdr`), por onde passam o robô (`bookCall`), a
  tela e a API.
  - **Robô:** a call marcada pelo robô (autor `sdr-bot`) deixa o lead com o
    usuário `robo-sdr`, o "Robô SDR" (`shared/sdr-bot-user.js`). A migração
    `ensureSdrBotUser` cria esse usuário sem senha e sem papel: não loga, não
    entra no rodízio de leads novos nem em picker de SDR. O id é diferente do
    autor interno de propósito: muito código separa gente de robô por "o autor
    é um usuário?", e um usuário `sdr-bot` faria o robô ler as próprias
    mensagens como de humano. Sem o usuário na base, o robô não troca o SDR.
  - **Gente:** só quem tem o papel `sdr` no produto do lead (a régua do
    `autoLeadOwner`). Closer que marca a própria call não vira SDR.
  - **`owner` no corpo do PATCH vence.** É como o CRM novo (LeverCRM) manda o
    SDR escolhido no "Agendar call": a chave dele chega com autor `api`, que
    não assume nada sozinho.
  - **Remarcar na mesma etapa não troca o SDR.** No-show remarcado só pelo
    horário volta para a etapa de call e aí vale a regra.
  - **O "Robô SDR" não atende fila** (`humanOwnerOf`): em etapa de SDR (No
    show, Qualificando depois de desmarcar) o card vale como card sem dono na
    conversa do WhatsApp (`thread-owner.js`), no Meu dia (`today.jsx`) e nos
    avisos (closer, senão o dono humano). O robô fala como a persona dele
    (`leadPersona`, `sdr-flow.js`), nunca como "Robô", e o lead indicado por
    um card do robô nasce com o SDR do rodízio.
  - **Placar e remuneração seguem o `owner`:** a call do robô e a venda dela
    passam a contar para o "Robô SDR", que ganha um card de SDR, e deixam de
    contar para a SDR que tinha recebido o lead. Vale daí em diante; nada do
    que já estava marcado foi reescrito.
  - Teste: `sdr-de-quem-agendou.test.js` e os casos de `sdr-brain.test.js`.
- **Tags:** `lead.tags`, em minúsculas, até 12. A busca do Pipeline casa as
  tags, e `#tag` filtra só por tag.
- **Versões da proposta** (`proposals/proposal-versions.js`): o
  `GET /api/leads/:id/proposals` numera as propostas do lead e dá o estado
  (aceita, expirada pela validade, aberta, enviada). O card do Negócio mostra
  isso no bloco "Negócio".
- **Views salvas** (`crm/routes.views.js`, coleção PRIVATE `saved_views`):
  `GET|POST /api/views`, `DELETE /api/views/:id`, por usuário e tela. No
  Pipeline, o seletor "Views" guarda busca, fase, pessoa, segmento, ordem e
  atrasados.
- **Teste:** `crm-commercial.test.js`.

**Call de venda como registro (20/10/2026).** Fase 2 do plano do Lever CRM,
em `crm/meetings.js`. A call continua marcada nos campos do lead (`callAt`,
`callUrl`, `meetEventId`), de que dependem o Meet, o resumo, a Agenda e o robô
de SDR.

- **Coleção:** `meetings` espelha cada call (id `mt_<lead>_<horário>`) com
  estado:
  - agendada (no futuro);
  - realizada (passou, ou está no `callHistory`);
  - no_show (lead entrou numa etapa de no-show depois do horário);
  - remarcada (era agendada e o horário saiu do lead).
- **Quando roda:** no PATCH do lead (`callAt`, `stage`, `closer`, `callUrl`,
  `meetEventId`) e no job `crmMeetings` a cada 15 min, que pega o que o robô
  grava direto. Idempotente.
- **Rotas:** `GET /api/leads/:id/meetings` e
  `GET /api/meetings/report?from&to&saas` (placar por closer com a taxa de
  comparecimento).
- **Web:** o card "Comparecimento às calls" na tela de Calls e "N calls feitas
  · M no-show" na linha do cabeçalho do card do Negócio.
- **Teste:** `crm-meetings.test.js`.

**Agente Cases: reuniões gravadas e transcrição inteira (27/11/2026).** O
agente Cases (OpenBot) tira cases e vocabulário das reuniões. Ele lê pelas
rotas de `calls/cases-feed.js`, só leitura, e só a chave mestre (a porta dele
na VPS do Hermes) ou um admin passam (`routes.cases-feed.js`, a mesma guarda de
`/api/sdr/agent`).

- **Rotas:**
  - `GET /api/calls/agent/meetings?since=AAAA-MM-DD&until=&kind=&saas=leverads`
    lista as reuniões que aconteceram, sem transcrição. São três tipos:
    `call` (linha `realizada` de `meetings`), `integracao` (a do card do lead
    e as dos `onboardings`) e `acompanhamento` (`cs_followups`). Cada uma vem
    com closer, integrador, produto (linha do formulário) e o nicho e as
    faixas do lead (valor e rótulo do formulário).
  - `GET /api/calls/agent/meetings/:id/transcript` devolve o texto inteiro.
  - `GET /api/calls/agent/cases` devolve os cases com `authorizedAt`.
    `canPublish` é `public` com o gate de `cases.js`, e os números do painel
    vêm de `cases-live.js`.
- **Uma reunião por sala de cada lead:** call remarcada leva a sala junto, e
  cada horário que passa vira uma linha `realizada` (em nov/2026, 89 de 402
  dividiam sala). A lista mostra a mais recente e as outras em `sameRoom`.
  Pedida pelo id de uma das outras, a transcrição responde `same_room` com a
  reunião da lista, porque o Google devolve a conversa mais recente da sala.
  Pelo id só sai o que a lista mostraria (falta, futura, cancelada, lead do
  time e outro produto dão 404).
- **Busca:** `fetchRoomTranscript` (`calls/meeting-transcripts.js`) é a do
  resumo automático: Meet API e depois o Doc do Drive, na conta de quem
  organizou, com os motivos `call_in_progress`, `transcript_not_ready` e
  `not_connected`. Numa sala antiga de venda, o organizador sai da atividade
  `meet_created`.
- **Guarda:** coleção PRIVATE e SILENT `meeting_transcripts`, uma linha por
  sala (id = código do Meet). O resumo automático grava o que buscou, sem
  bloquear o resumo se falhar. A linha só vale para uma reunião se foi buscada
  depois do horário dela. Nunca usar `repo.list()` nela.
- **Teste:** `cases-feed.test.js`.

**Gravação da call: o vídeo, não o Doc (03/12/2026).** O Meet grava toda call
no Drive de quem organizou e anexa o `.mp4` ao evento da agenda, mas o vídeo
fica pronto depois do Doc de transcrição, e o resumo sai antes.

- `meta.recordingUrl` do `call_summary` é o **vídeo** (`drive.google.com/file/…`).
  Enquanto o vídeo não existe, fica o Doc (ou vazio), como era antes. O Doc
  fica sempre em `meta.transcriptUrl`. O CRM Lever espelha só `recordingUrl`.
- **Busca:** `google.findRecording({ eventId, code })`: o último vídeo anexado
  ao evento; sem anexo, a gravação da última conferência encerrada da sala.
- **Troca:** `refreshRecordings` (`calls/call-summaries.js`) roda depois de
  cada passe do poller de resumos: resumos dos últimos 3 dias sem vídeo, com
  a conta de quem organizou e depois a do time, nova tentativa a cada 30 min.
  Grava com `silent` (não recarrega as telas).
- **Acesso:** o vídeo é privado de quem organizou a call. O cockpit só lê o
  Drive (`drive.readonly`), não compartilha: quem mais precisa assistir
  depende de o dono compartilhar a pasta de gravações do Meet.
- **Histórico:** `scripts/2026-12-03-gravacao-das-calls.mjs` (ensaio por
  padrão).
- **Teste:** `google-drive-transcript.test.js`, `call-summaries.test.js`.

**Pacotes e pedidos (20/10/2026).** Fase 2 do plano do Lever CRM, em
`billing/bundles.js`.

- **Pacote** (`bundles`): planos de produtos **diferentes** por um preço só.
  - Rotas: `GET|POST /api/bundles` e `PATCH /api/bundles/:id` (escrita só
    admin).
  - A criação recusa dois planos do mesmo produto: o fechamento abre uma
    assinatura viva por produto, e o segundo sumiria em silêncio.
- **Aplicar no negócio:** `POST /api/leads/:id/bundle` preenche
  `lead.dealItems`, rateando o preço pela tabela do `dealCatalogFromPlans`
  (o último item absorve o arredondamento). Também grava `amount` = preço do
  pacote e `bundleId`. No Ganho, cada produto vira a sua assinatura.
- **Pedido** (`deal_orders`): nasce no `convertWonLead` com as assinaturas
  criadas, o pacote e o total. Leitura em `GET /api/customers/:id/orders`.
- **Web:** card "Pacotes" na tela de Planos, para criar, ver o rateio e o
  desconto sobre a tabela e arquivar. No card do Negócio, o "⋯" das ações tem
  "aplicar pacote: …".
- **Teste:** `crm-bundles.test.js`.

**Atividade manual ligada a registro: retirada (20/10/2026).** Chegou a
existir ("+ atividade" nos cards, sobre `tasks`) e saiu no mesmo dia: as
atividades do funil já nascem da etapa (próximo passo e cadência do lead), e o
botão manual competia com elas. Não recriar sem decisão de produto.

**Times (20/10/2026).** Fase 2 do plano do Lever CRM, em `auth/teams.js`.

- **Coleção** `teams` (PRIVATE): `name`, `saas` (vazio = todos os produtos),
  `kind` (sdr/closer/integracao/cs/suporte/outro), `members`, `manager`,
  `status`. O gestor sempre entra nos membros, e membro que não é usuário é
  recusado. Uma pessoa pode estar em mais de um time.
- **Rotas:** `GET /api/teams?saas=&all=1` (aberta a quem está logado),
  `POST /api/teams` e `PATCH /api/teams/:id` (só admin; `{status:"archived"}`
  arquiva).
- **Web** (`components/teams-card.jsx`): na Análise de Equipe
  (`screens/funcionarios.jsx`), chips de time filtram os cartões e a fila de
  coaching, e o card "Times" lista, cria e edita (admin).
- **Distribuição de leads não mudou:** `autoLeadOwner` segue por SDR do
  produto (round-robin opcional), sem olhar o time.
- **Teste:** `teams.test.js`.

**WhatsApp: dono da conversa e virar ticket (20/10/2026).** Fase 2 do plano
do Lever CRM, em `whatsapp/thread-owner.js`.

- **Dono da conversa:** o `GET /api/whatsapp/threads` devolve `owner` e
  `ownerRole` de cada conversa.
  - Pela fase do lead: SDR nas etapas de pré-venda, closer na venda e, depois
    do ganho, o dono da conta (CS) ou o integrador.
  - Vazio significa fila do time.
  - A atribuição manual (`POST /api/whatsapp/threads/:id/owner`, com `""`
    para devolver à regra) vence a regra.
  - No Inbox, os filtros "Minhas" e "Fila do time" ficam no "mais ▾".
- **Virar ticket:** `POST /api/whatsapp/threads/:id/ticket` cria o ticket.
  - Canal whatsapp; assunto da última mensagem do cliente e descrição com as
    últimas 5 dele.
  - Fica ligado ao lead e ao cliente (só se ele existe) e grava `ticketId` na
    conversa: 409 na segunda vez.
  - No menu "⋯" da conversa: assumir, devolver pro dono da fase, virar ticket
    e ver o ticket.
- **Teste:** `crm-whatsapp-owner.test.js`.
- **Ainda não feito:** número por finalidade (vendas, CS, suporte) e registro
  explícito de opt-in. Os dois dependem de decisão sobre os números.

**WhatsApp: player de áudio e transcrição na conversa (23/10/2026).**
`components/wa-audio.jsx` troca o `<audio controls>` da bolha (Inbox e chat
do drawer).

- **Player:** play/pausa, barra clicável e velocidade 1× → 1,5× → 2×.
  - A velocidade vale pra todos os áudios e fica no `localStorage`
    (`wa-audio-rate`).
  - Tocar um áudio pausa o anterior.
- **Transcrição:** `POST /api/whatsapp/messages/:id/transcribe` usa o mesmo
  `transcribeInbound` do webhook e do robô (OpenRouter, `TRANSCRIBE_MODEL`).
  - O texto fica em `wa_messages.transcript`; o que já foi transcrito volta
    sem nova chamada.
  - Falha vira 422 com o motivo; sem chave, 424.
  - A bolha mostra o texto quando existe, senão o botão "Transcrever".
- **Teste:** `routes.whatsapp.test.js`. A prévia da Inbox tem um áudio na
  conversa da Carla, e `test:review:whatsapp` cobre velocidade, play e
  transcrição.

**Inbox: aba Robô, só admin (23/10/2026).** `components/sdr-robot.jsx`. A aba
Automações continua com o card "SDR automático" (ligar o robô e as frentes
dele); a aba Robô cuida do resto.

- **Acesso:** a aba só aparece com a etiqueta `admin`.
  - A API recusa quem não é admin em `/api/sdr/config`, `/api/sdr/models`,
    `/api/sdr/ai-usage`, `/api/sdr/audit` e no replay com `provider` ou
    `model`.
  - O CRUD de produto barra quem não é admin de mudar as chaves de admin do
    `sdrBot` (`sdr/sdr-admin-config.js`); o card da aba Automações segue
    salvando.
- **IA do robô:** `sdrBot.ai = { provider, model }`, com provedor `openrouter`,
  `anthropic` ou vazio (o padrão do servidor, `AI_MODEL`).
  - `sdr/sdr-ai.js` resolve o cliente; só a conversa do robô e a bateria de
    replay trocam de IA.
  - Provedor sem chave no servidor (`OPENROUTER_API_KEY` ou
    `ANTHROPIC_API_KEY`) cai no padrão, com aviso na aba.
  - O catálogo vem do provedor, com cache de 1h. Do OpenRouter, entram só
    modelos com saída estruturada, com preço.
  - "Testar na bateria de replay" roda a escolha (tag `robo`) e a tabela
    compara as rodadas.
- **Ajustes avançados:** as chaves que só mudavam por PATCH (rajada, idade do
  lead, escada, resgate do backlog, versões de prompt, contrato e validador),
  com os padrões de `sdrBotConfig`.
- **Pausa de humano ativo (R-080/R-085):** `humanMuteHours` (padrão 4h).
  - Com `humanMuteOffHours`, fora de `humanMuteHourStart`–`humanMuteHourEnd`
    (seg a sex; padrão o expediente do `waCallFlow`; fim de semana sempre
    fora), a fala recente do time não cala o robô.
  - O handoff continua calando.
  - A régua mora em `humanMuteHolds` (`sdr-state.js`), usada pelo cérebro e
    pelo estado.
- **Uso e auditoria:** respostas, tokens, cache, tempo médio e custo estimado
  pelo preço do OpenRouter (sem desconto de cache), por modelo; violações por
  regra, com o título do rulebook.
- **Teste:** `sdr-robo-config.test.js`, `sdr-state.test.js` e
  `sdr-brain.test.js` (`#R-080`, `#R-085`). Na prévia, `&inbox` mostra a aba
  e `&naoadmin` a esconde; `test:review:whatsapp` cobre os dois.

**Carteira de CS, acompanhamentos e modelos de integração (20/10/2026).**
Fase 3 do plano do Lever CRM.

- **Carteira:** o cliente ganha `csStage` (saudavel, atencao, em_risco,
  renovacao, churn; vazio enquanto está em integração), calculado no
  `refreshLifecycle` a partir do estágio de vida, do `health` e de
  acompanhamento de renovação aberto. A mudança vai para a timeline. Desde
  03/11/2026 a carteira é a tela própria **Carteira** (ver abaixo); a aba
  "Carteira CS" de Clientes saiu.
- **Acompanhamento** (`cs_followups`): check_in, qbr, renovacao ou risco, com
  dono, prazo, sentimento, notas, próximos passos e reuniões.
  - Rotas: `GET|POST /api/customers/:id/followups` e
    `GET|PATCH /api/customers/followups/:id`.
  - Criar ou fechar recalcula o cliente.
  - Web: seção no card do cliente e gaveta própria
    (`components/cs-followups.jsx`, `openRecord("followup", id)`).
- **Modelos de checklist** (`customers/onboarding-templates.js`): um padrão por
  tipo de integração no código, trocável por produto em
  `app_config/onboarding_templates_<saas>`.
  - Rotas: `GET|PUT /api/customers/onboarding-templates/:saas` (PUT só
    admin; lista vazia volta ao padrão).
  - Um modelo pode valer só para alguns planos (`planCodes`).
  - A integração aberta sem itens nasce com o modelo. O espelho do card do
    lead não ganha modelo e conclui sem o portão do checklist.

**Carteira: o status do cliente num lugar só (03/11/2026).** Tela `#carteira`
no grupo do menu "CS e suporte" (chave `suporte`), com a permissão de Clientes
(alias `carteira → customers` em `canSeeScreen`, `web/src/lib/users.js`; a API
é `/api/customers`, sem id de tela novo no servidor).

- `GET /api/customers/status?saas=` (`customers/customer-status.js`, rota em
  `routes.revenue.js`) devolve uma linha por cliente: `lifecycle`, `csStage`,
  `health` e `healthParts` (os gravados pelos sweeps), `payment` (status pela
  mesma `financialStatusOf` do sweep, vencido = fatura `overdue`, próxima e
  último pagamento), `subscription` (a que pede atenção primeiro, com
  `renewInDays`), `products` (`dealProductsOf` + se já tem conta no sistema),
  integração aberta, próximo acompanhamento, tickets abertos e último NPS. Uma
  leitura por coleção, filtrada por produto; churn (`isChurnedCustomer`) sai do
  MRR. Só leitura. Teste: `customer-status.test.js`.
- Web: `screens/carteira.jsx` + `carteira.css`. Lista (grade
  `CARTEIRA_GRID`, orçamento 884px conferido no smoke) e Quadro (colunas da
  carteira com o MRR), filtro de estágio (`BarraFiltros`, com inadimplentes,
  renovam em 30 dias e churn no "mais"), dono da conta e busca; aviso do topo
  para inadimplência ou acompanhamento vencido; barra do MRR por estágio. A
  linha abre o card do cliente ali mesmo, sem ir para Clientes:
  `CustomerCard` (exportado de `screens/customers.jsx`, carregado sob demanda)
  é o mesmo `CustomerPeek`, que busca assinaturas, planos, faturas e o recebido
  do produto e faz as contas de dinheiro com as funções que a tela Clientes
  também usa (`fechadoDoCliente`, `trazidoDoCliente`, `statusPagamentoDe`…, no
  topo do módulo). O próximo passo abre o acompanhamento, a integração ou os
  tickets.
- **Régua de marcos vira acompanhamento (03/11/2026):** o marco que chega a
  hora (`customers/customer-milestones.js`, job `customerMilestones`) cria um
  acompanhamento de CS com `milestone` (chave) e `title` (nome do marco), dono
  da conta, prazo do marco e o roteiro em `notes`, em vez da tarefa do quadro.
  Revisão de mês 3 nasce QBR, renovação nasce `renovacao` (e adota a renovação
  já aberta pelo alerta de 30 dias, sem duplicar), o resto `check_in`.
  Acompanhamento feito marca `customer.milestonesDone`; reaberto desmarca
  (`cs-followups.js`); marco feito na ficha conclui o acompanhamento
  (`completeMilestoneTasks`, chamado pelo PATCH de customers). Tarefas de marco
  criadas antes continuam com o espelho antigo e impedem o acompanhamento do
  mesmo marco. Todo lugar que mostra acompanhamento usa `title` antes do tipo.
  O status da Carteira traz `milestones` (feitos, total, atrasados, um estado
  por marco e o próximo); a lista e o quadro mostram a barrinha por marco, "N de
  M marcos" e o próximo marco quando ele ainda não é o próximo passo, e o
  "mais" tem o filtro "Marco atrasado". Testes: `customer-milestones.test.js`,
  `customer-status.test.js`.
- **Integração numa definição só (12/11/2026):** o card do lead (Ganho →
  Integração → Pós-venda), o registro `onboardings` e o marco "onboarding" da
  régua não conversavam. Clientes lia o marco (concluir a integração não o
  marcava, e o acompanhamento do marco só nasce até 30 dias depois do
  vencimento, então quase toda a base aparecia com "falta: Onboarding"), e o
  número "em integração" contava qualquer marco em aberto, inclusive upsell e
  renovação. Já a Carteira lia o registro. Agora `customers/integration-status.js`
  (`integrationOf`) decide:
  - `integrando`: tem integração aberta (o registro manda);
  - `integrado`: integração concluída (go-live, implantação primeiro), marco já
    feito ou legado;
  - `aguardando`: o card da venda está no Ganho ou na Integração sem registro
    aberto, num funil com etapa de Integração e com venda a partir de
    `LEGACY_CUTOFF` (12/11/2026).

  Legado conta como integrado: venda anterior ao corte, sem lead, ou com o card
  em Pós-venda. `refreshLifecycle` grava `integrationStatus` e põe `integrando`
  e `aguardando` em `lifecycle: "integracao"`. Quando o cliente fica integrado,
  grava `milestonesDone.onboarding` com a data do go-live e conclui o
  acompanhamento aberto desse marco. O primeiro sweep depois do deploy marca a
  base legada. Cliente em churn não fica com integração aberta: o
  `refreshLifecycle` cancela a que estiver aberta (motivo nas notas) e não
  marca o marco. `syncLeadOnboarding` recalcula também quando não há integração
  para espelhar (Ganho direto para Pós-venda). A régua só abre acompanhamento
  do marco da integração (rótulo "Integração", antes "Onboarding") para quem
  está `aguardando`. O número "em integração" de Clientes usa
  `lifecycle === "integracao"`, o mesmo critério da Carteira. A linha da
  Carteira traz `integration` e, em `aguardando`, o próximo passo "Integração a
  marcar" abre o card da venda. Teste: `integration-status.test.js`.
- **Concluir a integração leva o card do negócio (12/11/2026):**
  `updateOnboarding` para `concluida`, feito pela própria integração (não pelo
  espelho do lead), move o card do negócio de origem para Pós-venda. Ele usa o
  `applyStageMove` e registra a atividade `integration_done`. Sem lead de
  origem, a implantação usa o `customer.leadId`. Só move o card que está em
  Ganho ou Integração, num funil com Pós-venda. A resposta traz `leadMovedTo`
  (não gravado), e o card da integração mostra no aviso para onde o card foi.
  Teste: `crm-onboardings.test.js`.
- **Caminho de volta às integrações anteriores (12/11/2026):** no card do
  cliente, o "em andamento" ganhou "integrações anteriores (N)", recolhido, com
  as concluídas e canceladas (data, integrador). Cada uma abre o card da
  integração, onde está a pesquisa. No card do negócio, sem integração aberta,
  o atalho vira "integração concluída →". O aviso de checklist incompleto só
  aparece ao concluir agora, não em integração já concluída.
- **Pesquisa de satisfação da integração (12/11/2026):** recurso de CS, uma
  pesquisa por integração (coleção `integration_surveys`), enviada à mão pelo
  card da integração (ainda não há envio automático). A lógica fica em
  `customers/integration-survey.js`, as rotas em `routes.integration-survey.js`
  e a página em `integration-survey-page.js`, que usa o `shell` do
  `nps-page.js`.
  - `POST /api/customers/onboardings/:id/survey { channel }` cria a pesquisa
    ou reaproveita o mesmo link até haver resposta (respondida dá 409).
  - Canais: `link` (copia a mensagem), `whatsapp` (abre o WhatsApp do CS com o
    texto; a API da Meta não é usada) e `email` (conta conectada; sem e-mail
    ou sem conta dá 409).
  - O cliente responde em `/public/pesquisa/:token` (aberta em
    `OPEN_PREFIXES`, rate-limit por IP): nota de 1 a 5 gravada no clique
    (pode trocar por 15 min), "já usa sozinho?" (sim, parcial, não) e um
    comentário. A nota é uma escala de carinhas coloridas (1 triste vermelha a
    5 sorrindo verde, `shared/satisfaction-faces.js`); o card e a Análise de
    Integração usam a mesma carinha (`Face` em `integration-survey.jsx`).
  - Nota até 3 ou "não" abre um acompanhamento `check_in` para o dono da conta,
    com prazo no dia seguinte e `source: "pesquisa_integracao"`. O comentário
    que chega depois entra nas notas dele.
  - A nota não entra no health score. Aparece no card (`integration-survey.jsx`),
    na linha da Carteira (`integrationSurvey` do status, sub-linha "integração
    N/5"), na Análise de Integração (`pesquisa` em
    `/api/integrations/:saas/summary`, por integrador, com os comentários) e na
    timeline (`integration_survey.sent`/`.answered`).
  - Teste: `integration-survey.test.js`.
- **Acompanhamento na fila de Atividades:** o bootstrap manda
  `CS_FOLLOWUPS` (abertos, só para quem tem Clientes) e `buildQueue` os põe na
  fila do dono (grupo `cs`), com prazo por dia como o follow-up: vencido cai em
  Hoje como atrasado, sem prazo fica só na Carteira. O contador do menu usa a
  mesma lista. Linha: `CsFollowupRow` em `today.jsx`; smoke
  `acompanhamento-cs-na-fila`.
- **Resultados por produto (05/11/2026):** `GET /api/customers/:id/results`
  ganha `products`, um item por produto com resultado (LeverAds, LeverPrice;
  Mentoria fora) que a venda cita (`dealProductsOf`) ou que tem org vinculada
  (`leveradsOrgId`, na falta `orgId`; `leverpriceOrgId`), com `status`
  `ok | sem_vinculo | indisponivel`, `hero`, `metrics`, `recent` (30 × 30) e
  `monthly` (séries e linhas por mês civil de São Paulo, zeradas). As
  definições ficam na API (`customers/result-products.js`); os campos antigos
  da rota não mudam. LeverAds: total, pedidos, horas e custo do `orgSnapshot`
  pela régua do card do deck (`panelMetricNumber` em `proposals/cases.js`), e
  mês a mês de `platform_orders` (`orgMonthly`, cache por org de 3 h; `since`
  é o 1º pedido na tabela, que não tem backfill). Resultado é o influenciado
  (`gmv_clone`); o faturamento da loja é só contexto. LeverPrice: rota de
  serviço do produto `GET /api/service/cockpit/orgs/:id/results`
  (`customers/leverprice-results.js`, `X-Cockpit-Service-Key` =
  `LEVERPRICE_SERVICE_KEY`, timeout 5 s, cache por org de 1 h que mantém o
  último bom); hero é o vendido com preço do LeverPrice e a 1ª métrica o rebate
  recuperado. Produtos em paralelo: a falha de um não derruba o outro. Teste:
  `customer-results-products.test.js`.
- **Visão Resultados (05/11/2026):** terceira visão da Carteira (Lista,
  Quadro, Resultados), com seletor de cliente e o link "resultados ›" na linha
  da lista. `components/customer-results.jsx` desenha só o que vem em
  `products`: o card no molde do slide 06 do deck, os 30 × 30 e o mês a mês
  (`MonthBars`: um eixo por gráfico; o faturamento da loja em cinza contém a
  parte da Lever; séries `extra`, como o rebate, em gráfico próprio; hover e
  "ver tabela"). Apresentar = tela cheia do palco (`--k` aumenta tudo); Salvar
  PDF = impressão só do palco (`body.cres-printing`). Sem dado vira "—", nunca
  R$ 0. O card da lista tem `flex-shrink:0`: com `overflow:hidden` ele
  encolhia na coluna flex e cortava as linhas sem rolagem. Prévia:
  `customerResultsPreview`; revisão `test:review:carteira-resultados`.
- **Produtos, filtro e ordem da lista (06/11/2026):** os produtos da linha
  (`productsSummary`) somam a venda, a conta vinculada (LeverAds ou LeverPrice)
  e, sem `customer.products`, o nome do plano em texto
  (`productsFromPlanText`: "ADS + PRICE", "LeverOEM + LeverPrice", só para
  mostrar; acesso e cobrança não leem). Cliente antigo com conta vinculada
  ganha o link "resultados ›", que fica na linha dos chips de produto. O
  seletor Produto (Todos, LeverAds, LeverPrice, LeverAds + LeverPrice,
  Mentoria; só com 2+ produtos no workspace) recorta como o de dono, inclusive
  as contagens e o seletor da visão Resultados. O nome tem ao lado o tempo de
  casa (`Pill` com "cliente desde" no hover, como em Clientes). Cabeçalhos
  Cliente (A→Z), Tempo de casa (no cabeçalho de Cliente; o mais antigo
  primeiro), Saúde (número), Pagamento (o mais atrasado primeiro: inadimplente por dias
  e valor, aguardando, em dia) e Assinatura (renova antes primeiro) ordenam a
  lista (`sortRows`): o 1º clique mostra primeiro o que pede atenção, o 2º
  inverte e o 3º volta à ordem por estágio; linha sem o dado (saúde não
  calculada, sem cobrança, sem data de renovação, sem início) fica no fim. Filtro e ordem ficam no
  `localStorage` (`cockpit_carteira_produto`, `cockpit_carteira_ordem`); smoke
  `carteira-produto` e `carteira-ordem`.

**Guias: base de conhecimento interna (03/11/2026).** Domínio `guides/` e tela
`#guides` no grupo "CS e suporte". Um guia (`guides`) é de um produto do
cockpit, tem público (integrador, cs, suporte), sistema opcional (LeverAds,
LeverPrice), status (rascunho, publicado), `rev` e passos `{ id, title, body,
tip, images: [{ id, caption }] }` (até 40 passos, 6 prints por passo). O texto
do passo é o markdown simples dos tickets (`LinearMarkdown`, sem innerHTML).

- Prints em `guide_assets` (base64, PNG/JPG/WEBP/GIF até 5 MB), servidos só com
  sessão em `GET /api/guides/assets/:id`; o SPA baixa com a credencial e mostra
  em blob (`api.guideAssetUrl`, cache por sessão). As duas coleções são
  PRIVATE no CRUD genérico e `guide_assets` é SILENT.
- Ler: a tela Guias ou quem abre o card da Integração (Clientes, Pipeline,
  Atividades, Análise de Integração), na API (`auth/screens.js`) e no menu
  (`SCREEN_ANY` em `web/src/lib/users.js`). Escrever (guias e modelos de
  checklist): etiqueta admin ou **Editor de guias** (`guias`, `ROLE_TAGS`).
  Rascunho só aparece para quem edita. Salvar com `rev` velho devolve 409.
- `POST /api/guides/starter` cria uma vez por produto o rascunho "Implantação ·
  call de integração" (`guide-starter.js`, montado do roteiro `integracao` de
  `lib/scripts.js` e do checklist "Implantação inicial") e liga os itens desse
  modelo aos passos (`STARTER_LINKS`), só os que ainda não têm guia.
- **Pacote de guias da Lever (03/11/2026):** os guias escritos no código em
  `guides/pack/` (um arquivo por guia, `key` + `version`; prints em
  `pack/prints/{cockpit,leverads,leverprice}`, ~25 MB) e instalados por produto
  do cockpit pelo botão da tela Guias (`GET`/`POST /api/guides/pack`,
  `guide-pack.js`): cria o que falta, atualiza versão nova que ninguém editou
  (`rev === packRev`) e não sobrescreve o que foi editado no Cockpit. Os prints
  viram `guide_assets` com id do conteúdo (`ga_pack_…`); o guia, `gd_pk…`.
  Hoje: 2 comuns (call de integração, link de cadastro), 12 do LeverAds e 8 do
  LeverPrice. A instalação liga o checklist "Implantação inicial" aos passos
  do guia da call (`PACK_CHECKLIST_LINKS`), inclusive itens que apontavam para
  o rascunho do `starter`, que o guia da call substitui (a tela esconde o
  botão do rascunho quando há pacote).
- **Trilha de leitura:** `order` no guia (1–999; 0 = sem posição, vai pro fim
  por título). A lista (`compareGuides`) e a tela agrupam por sistema (comuns,
  LeverAds, LeverPrice) e numeram nessa ordem; o pacote grava a posição pela
  ordem de `pack/index.js` dentro de cada sistema (`packOrder`), e guia já
  instalado sem posição recebe a dele sem virar edição. A tela filtra por
  sistema (mostra os comuns e ele) e o leitor oferece "próximo guia" no último
  passo; o editor tem "posição na trilha". Testes: `guide-pack.test.js` e
  `test:review:guides`.
- **Checklist da integração:** item do modelo e da integração aceita
  `guide: { id, step }` e `help` (`cleanGuideLink`, `cleanTemplates`,
  `cleanItems`); a integração nascida do modelo leva os dois. No card da
  Integração o item mostra a explicação e "como fazer →", que abre o leitor no
  passo. A aba "Modelos de checklist" da tela Guias edita os modelos
  (`PUT /api/customers/onboarding-templates/:saas`, agora admin ou Editor de
  guias; a rota também atende quem tem a tela Guias).
- **Modo integração (03/11/2026):** botão "▶ Modo integração" no checklist do
  card da Integração (desligado com o card sujo). `GET
  /api/customers/onboardings/:id/kit` (`customers/onboarding-kit.js`) junta a
  integração, o contrato (plano, produtos e se já tem conta), contatos, o
  formulário de integração respondido (snapshot formatado por `formSections`;
  o de nota fiscal não entra), o resumo da venda (atividade `integration_brief`
  do lead, sem valor da venda), `lead.clientPending`, os guias do checklist
  (rascunho só para quem edita) e `missing` (formulário, conta no sistema,
  pendência do cliente, integrador). A tela (`components/onboarding-run.jsx`)
  tem três colunas: checklist como roteiro, o item com o passo do guia
  (`GuideStep`) e o painel do cliente; "Feito e seguir" faz o PATCH dos itens e
  passa para o próximo em aberto, e o card relê a integração ao fechar.
  Testes: `onboarding-kit.test.js` e o fluxo em `test:review:guides`.

**Cards por tipo de registro (20/10/2026).** Fase 1B do plano do Lever CRM,
na web. **Regra:** Negócio, Cliente e Integração têm um card cada, o mesmo de
onde quer que se abram, com links entre eles.

- **Como um card abre outro:** `lib/open-record.js` (`openCustomer`,
  `openLeadById`, `openOnboarding`) dispara o pedido, e o `app.jsx` atende:
  - Cliente: navega para Clientes com o atalho do `sessionStorage`; com a tela
    já aberta, ela mesma escuta o pedido;
  - Negócio: abre o `LeadDetail`;
  - Integração: abre o `OnboardingDrawer`.
- **Card da Integração** (`components/onboarding-card.jsx`): gaveta no desenho
  do customer-peek, com etapa (`SelectPopover`), checklist (`Checkbox`, lado
  Lever ou cliente), kickoff e go-live (`DateTimeField`), integrador, notas e
  a linha do tempo do cliente. Salvar mostra o erro 409 do checklist.
- **Card do Cliente** (`CustomerPeek`): ganhou chips de estágio de vida e
  status financeiro, e quatro blocos:
  - Integrações, com "Nova integração" sem negócio novo;
  - Negócios, com "abrir negócio";
  - Empresa e contatos, vindos do `/profile`;
  - Linha do tempo (`components/record-timeline.jsx`, a mesma timeline única).
- **Card do Negócio:** o bloco "Cliente" (`LeadCustomerBar`) leva ao cliente e
  à integração em andamento. Em Pós-venda o "próximo passo" é o toque; o
  editor de integração ficou só na etapa Integração.
- **Agenda:** o evento de integração abre a integração quando existe; a
  reunião marcada pela ficha (`integrationMeetLabel: "Reunião"`) aparece como
  "· reunião" e abre o cliente; a consulta sem lead de origem abre o cliente.
- **CSS:** os blocos usam as classes `customer-peek-*`; os componentes
  importam `screens/customers.css` porque abrem fora da tela de Clientes.
- **Ficha antiga (`CustomerModal`):** abre só por operação do card (editar,
  cobranças, histórico, reunião, upsell, churn). As abas Resumo, Indicações e
  Histórico saíram em 20/10/2026, junto com `CustomerFacts`, `FormAnswersCard`,
  `ResultsBox`, `NpsBox`, `CustomerReferrals`, `CustomerHistory`,
  `CustomerContracts` e os imports que só elas usavam. Ninguém conseguia abrir
  essas abas; o smoke renderiza a operação "money".

**Dor `[PRICE]` (07/10/2026).** O Leo começou a subir criativo de precificação
com `[PRICE]` no nome, rastreado como o `[OEM]`. O que o código já fazia desde
16/09: `painCode` aceita a etiqueta, o `/f/:id` resolve o anúncio ainda sem
insights na Meta e o `form_ab` manda `[PRICE]` pro `fo_price_v2`. O que entrou
agora: `painCodeOf` do web (`lib/pain-code.js`, módulo sem React pra ficar
testável) passou a espelhar a API — antes a dor existia no lead e o cockpit
mostrava o card sem rótulo, o "Por dor" da Publicidade jogava o gasto em "Sem
código" e o fluxo de criar anúncio não achava a campanha; a dor `PRICE` entrou
no catálogo (rótulo + trilha SPIN) e no `painMap` do produto; e a origem Price
passou a TROCAR a linha da apresentação (`lineOf`), única dor que faz isso — o
pacote sai do VOLUME de anúncios (`priceTier`, lido dos `limite` do catálogo:
até 1k Essencial, até 10k Escala, acima Enterprise, que no Price tem preço),
não do nº de contas. Origem Price = dor `[PRICE]` ou `formProduct: "price"`; o
select "Apresentar" continua vencendo tudo. No SDR, `leadPainFocus` devolve
`mode: "price"` (sem a cerca de nicho do OEM e FORA do roteiro fixo do OEM) e o
primeiro toque e o cérebro falam só de precificação, sem somar clonagem nem OEM.
De quebra, `volCol` passou a ler as faixas de anúncios dos formulários v2
(`0-500`, `500-1000`, …), que não existem em `calc.volumeMid`: toda proposta
vinda dos forms novos lia a coluna 0 e a nota S-E do cliente caía no piso.

Dados de produção aplicados por SQL em 07/10 (a migração do catálogo é one-shot
e não roda de novo): `products.leverads.painMap.PRICE`,
`proposal_templates.pt_leverads.calc.catalog.pains.PRICE` e as 3.304 propostas
com catálogo. Backups: `cockpit._bak_{products,proposal_templates,proposals}_20261007_price`.
Escrita direta no banco não acorda o SSE: cockpit aberto só vê a dor nova depois
de recarregar.

Validação: `node --test packages/api/test/proposal-catalog.test.js
packages/api/test/sdr-flow.pain.test.js packages/api/test/routes.form-routing.test.js`
e `node --test packages/web/test/pains.test.js`.
