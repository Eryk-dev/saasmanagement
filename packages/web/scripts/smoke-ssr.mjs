// Smoke de render (SSR): renderiza as telas principais com SEED falso pra pegar
// erro de runtime (import quebrado, undefined em render) sem browser nem DB.
// Efeitos (useEffect) não rodam aqui — o que se valida é o caminho de render.
// Uso: node scripts/smoke-ssr.mjs  (na raiz de packages/web)

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createServer } from "vite";
import React from "react";
import { renderToString } from "react-dom/server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Stubs mínimos de browser pro código que toca window/localStorage no render.
globalThis.window = globalThis;
// `location` existe sempre no navegador (consultas.jsx lê origin na importação).
globalThis.location = { origin: "http://localhost", href: "http://localhost/", pathname: "/", hash: "", search: "" };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
// useIsMobile (lib/responsive.js) lê matchMedia no initializer do useState.
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document = {
  addEventListener() {}, removeEventListener() {},
  body: { dataset: {} },
  documentElement: { style: { setProperty() {} } },
  getElementById: () => null,
};

const nowIso = new Date().toISOString();
window.SEED = {
  SAAS: [{
    id: "leverads", name: "LeverAds", mrr: 1533, arr: 18400, customers: 2,
    funnel: ["Inbox", "Qualificação", "Call closer", "Negociação", "Integração", "Ganho"].map((stage) => ({ stage, conv: 1 })),
    leadQuestions: [],
  }],
  PORTFOLIO: {}, ATTENTION: [], PEOPLE: {},
  CUSTOMERS: [
    { id: "c1", saas: "leverads", name: "Cliente Teste", arr: 15480, plan: "Pro mensal", flags: [], startedAt: new Date(Date.now() - 25 * 86400000).toISOString(), milestonesDone: { onboarding: nowIso } },
    { id: "c2", saas: "leverads", name: "Outra Loja", arr: 2920, flags: ["expansion"] },
  ],
  LEADS: [
    { id: "l1", saas: "leverads", name: "Lead Novo", stage: "Inbox", amount: 1290, createdAt: nowIso, stageSince: nowIso },
    { id: "l2", saas: "leverads", name: "Lead Call", stage: "Call closer", amount: 2190, createdAt: nowIso, stageSince: nowIso, callAt: nowIso },
    { id: "l3", saas: "leverads", name: "Lead Ganho", stage: "Ganho", amount: 1490, createdAt: nowIso, stageSince: nowIso },
  ],
  NPS: [], LEADERBOARD_MONTH: [], LEADERBOARD_ALL: [], GOALS: [],
  CONFIG: { meta: { configured: false }, mp: { configured: false }, discord: { configured: false }, proposals: { nativeSaas: [] } },
};

const server = await createServer({ root, server: { middlewareMode: true }, logLevel: "error" });
let failed = 0;
try {
  const { fmt } = await server.ssrLoadModule("/src/lib/format.js");
  window.fmt = fmt;
  // Boot em paralelo (main.jsx): o app é importado ENQUANTO o bootstrap corre,
  // então nenhum módulo pode ler window.SEED na importação. Importa a árvore
  // inteira sem SEED, ANTES de qualquer outro load (o Vite cacheia módulos), e
  // falha se alguém ler cedo demais.
  try {
    const saved = window.SEED;
    window.SEED = undefined;
    try { await server.ssrLoadModule("/src/app.jsx"); }
    finally { window.SEED = saved; }
    console.log("✓ app-sem-seed");
  } catch (err) {
    console.error(`✗ app-sem-seed: ${err.message}`);
    failed++;
  }
  const { DataContext } = await server.ssrLoadModule("/src/data.jsx");
  const ctx = { version: 0, refresh() {}, openForm() {}, openDelete() {} };
  const wrap = (el) => React.createElement(DataContext.Provider, { value: ctx }, el);

  // Estados COM DADOS da Visão geral (os fetches não rodam no SSR): a faixa de
  // meta e o funil do período renderizam com payloads no formato da API.
  const fakePace = {
    // A meta é ancorada no VENDIDO (bloco sale); contracts é a 2ª régua.
    sale: {
      target: 60000, sold: 34000, soldToday: 1000, gap: 26000,
      expectedToDate: 30000, progress: 0.5667, expectedProgress: 0.5, status: "ahead",
      projected: 51000, actualDailyPace: 2833, requiredDailyPace: 2600,
      remainingBusinessDays: 10,
    },
    contracts: {
      target: 10, targetSource: "company", sold: 6, soldToday: 1, gap: 4,
      progress: 0.6, expectedToDate: 5, expectedProgress: 0.5, status: "ahead",
    },
  };
  // Meta da JANELA (a faixa segue o filtro do topo): formato do /window.
  const fakeGoal = {
    since: "2026-08-01", until: "2026-08-31", today: "2026-08-08",
    businessDays: 21, businessDaysElapsed: 5, ended: false, current: true,
    sale: {
      target: 60000, sold: 34000, progress: 0.5667, expectedProgress: 0.24, status: "ahead",
      // Série do gráfico "Vendas por dia": esparsa e somando o sold.
      days: [
        { day: "2026-08-04", revenue: 12000, contracts: 2 },
        { day: "2026-08-06", revenue: 14000, contracts: 3 },
        { day: "2026-08-08", revenue: 8000, contracts: 1 },
      ],
    },
    contracts: { target: 10, sold: 6, progress: 0.6, expectedProgress: 0.24, status: "ahead" },
  };
  const fakeTeam = {
    leadsNew: 6, contacted: 5, callsBooked: 4, bookingRate: 80, shown: 2, noShow: 1,
    showRate: 66.67, wonFromCalls: 1, callWinRate: 25, closeRate: 50, closeRatePeriod: 50,
    won: 1, revenue: 800, contactRate: 83.3,
    leadToWin: 16.67, goals: { bookingRate: { target: 35, period: "month" } },
    monthTargets: { leads: 200, contacts: 160, callsBooked: 48, callsShown: 36, won: 12, revenue: 60000, wonSource: "company", blockedBy: null },
  };
  const fakeWin = { since: "2026-08-01", until: "2026-08-08", businessDays: 6, days: 8, label: "este mês", short: "mês" };

  // Metas: histórico (jul fechado batido, ago fechado não, set corrente) e o
  // horizonte de planejamento jan/26 → dez/27 com set/26 como mês corrente.
  const fakeHist = {
    from: "2026-07", to: "2026-09", today: "2026-09-10",
    ticket: { value: 5000, source: "prev_month", month: "2026-08" },
    months: [
      { month: "2026-07", target: 120000, source: "default", sold: 130000, contracted: 130000, progress: 1.0833, expectedProgress: 1, status: "ahead", soldN: 26, contractsTarget: 24, ended: true, current: false, keyAccount: null },
      { month: "2026-08", target: 180000, source: "month", sold: 150000, contracted: 162000, progress: 0.8333, expectedProgress: 1, status: "behind", soldN: 30, contractsTarget: 36, ended: true, current: false, keyAccount: { count: 1, revenue: 120000, soldWith: 270000, countWith: 31 } },
      { month: "2026-09", target: 225000, source: "month", sold: 90000, contracted: 95000, progress: 0.4, expectedProgress: 0.36, status: "ahead", soldN: 18, contractsTarget: 45, ended: false, current: true, keyAccount: null },
    ],
    years: [{ year: 2026, target: 525000, sold: 370000, contracted: 387000, soldN: 74, contractsTarget: 105, progress: 0.7048, months: 3, closedMonths: 2 }],
  };
  const planMonths = [];
  for (let y = 2026; y <= 2027; y++) for (let m = 1; m <= 12; m++) {
    const month = `${y}-${String(m).padStart(2, "0")}`;
    planMonths.push({ month, target: month === "2026-08" ? 180000 : null, effective: month < "2026-08" ? 120000 : Math.round(180000 * Math.pow(1.25, (y - 2026) * 12 + m - 8)), source: month < "2026-08" ? "default" : month === "2026-08" ? "month" : "growth", current: month === "2026-09", past: month < "2026-09" });
  }
  const fakePlan = {
    months: planMonths, horizon: { from: "2026-01", to: "2027-12", current: "2026-09" }, meses: { "2026-08": "180000" }, setMeses() {},
    hist: fakeHist, ano: 2026, setAno() {}, growth: "25", setGrowth() {}, aplicar() {}, inp: {},
  };

  // Carteira: uma linha com todos os status preenchidos (o que o
  // GET /api/customers/status devolve), pra pegar erro de render nas células.
  const carteiraNow = Date.parse("2026-11-03T12:00:00Z");
  const carteiraRow = {
    id: "c1", name: "Loja Azul", owner: "", saas: "leverads", mrr: 1000, churned: false,
    lifecycle: "risco", csStage: "em_risco", health: 42, healthAt: "2026-11-03T00:00:00Z",
    healthParts: { pagamento: 0, nps: 12, suporte: 20, resultado: 10 },
    payment: { status: "inadimplente", overdueCount: 1, overdueAmount: 300, overdueDays: 12, nextDue: null, lastPaidAt: "" },
    subscription: { id: "s1", status: "past_due", cycle: "monthly", periodEnd: "2026-11-12T00:00:00Z", renewInDays: 9, live: 1, total: 1 },
    products: [{ id: "leverads", account: true }, { id: "leverprice", account: false }],
    onboarding: null, followup: { id: "f1", kind: "renovacao", owner: "", dueAt: "2026-11-01T12:00:00Z", late: true, open: 1 },
    milestones: { done: 2, total: 6, late: 1, next: { key: "revisao_m3", label: "Revisão de resultado", dueAt: "2026-10-28T12:00:00Z", status: "late" },
      steps: [["onboarding", "done"], ["checkin_m1", "done"], ["revisao_m3", "late"], ["depoimento", "next"], ["upsell_m6", "next"], ["renovacao", "next"]].map(([key, status]) => ({ key, label: key, status })) },
    tickets: { open: 1, urgent: 0 }, nps: { score: 8, at: "2026-10-10" },
  };
  const cases = [
    ["inbox", "/src/screens/whatsapp.jsx", "WhatsappInboxScreen", {}, "Inbox"],
    ["inbox-mensagens", "/src/components/wa-thread.jsx", "WaBubbles", { variant: "inbox", messages: [{ id: "wa-test", direction: "out", author: "sdr-bot", text: "Mensagem do robô", at: nowIso, status: "read" }] }, "Mensagem do robô"],
    ["overview", "/src/screens/overview.jsx", "OverviewScreen", { onNav() {}, onOpenLead() {} }, "Visão geral"],
    ["overview-meta", "/src/screens/overview.jsx", "MetaMesCard", { pace: fakePace, goal: fakeGoal, onNav() {} }, "contratos assinados"],
    // O termômetro (14/09): a coluna, a marca do pace e a distância em palavras.
    ["overview-termometro", "/src/screens/overview.jsx", "MetaMesCard", { pace: fakePace, goal: fakeGoal, onNav() {} }, "do pace"],
    // Vendas por dia (07/10): o gráfico só existe com goal.sale.days.
    ["overview-vendas-dia", "/src/screens/overview.jsx", "MetaMesCard", { pace: fakePace, goal: fakeGoal, onNav() {} }, "Vendas por dia"],
    ["overview-funil", "/src/screens/overview.jsx", "FunilPeriodo", { team: fakeTeam, win: fakeWin, pLabel: "este mês" }, "Ganhos"],
    // Metas (07/10): histórico meta × realizado e o planejamento em quatro trimestres.
    ["metas-historico", "/src/screens/metas.jsx", "HistoricoCard", { hist: fakeHist, histErr: null, onRetry() {} }, "meta batida"],
    ["metas-historico-ano", "/src/screens/metas.jsx", "HistoricoCard", { hist: fakeHist, histErr: null, onRetry() {} }, "2026 até agora"],
    ["metas-planejamento", "/src/screens/metas.jsx", "PlanejamentoCard", fakePlan, "Q1 · jan a mar"],
    ["metas-planejamento-semestre", "/src/screens/metas.jsx", "PlanejamentoCard", fakePlan, "1º semestre"],
    ["metrics", "/src/screens/metrics.jsx", "MetricsScreen", {}, "Publicidade"],
    ["expenses", "/src/screens/expenses.jsx", "ExpensesScreen", {}, "Pagamentos"],
    ["financeiro-pizza", "/src/screens/finance-hub.jsx", "GastosCard", { month: "2026-09", recebidosMes: 2000, setores: { deducoes: { imposto: 600 }, cogs: { ia: 200, wa: 100 }, sm: { ads: 100 } } }, "30,0%"],
    ["financeiro-pizza-vazio", "/src/screens/finance-hub.jsx", "GastosCard", { month: "2026-09", recebidosMes: 0, setores: { cogs: { ia: 0 } } }, "Sem recebimentos neste mês"],
    ["financeiro-pizza-unico", "/src/screens/finance-hub.jsx", "GastosCard", { month: "2026-09", recebidosMes: 100, setores: { sm: { ads: 100 } } }, "100,0%"],
    ["offers", "/src/screens/offers.jsx", "OffersScreen", {}, "Carregando histórico…"],
    ["customers", "/src/screens/customers.jsx", "CustomersScreen", {}, "Carregando clientes…"],
    ["pipeline", "/src/screens/pipeline.jsx", "PipelineScreen", { onOpenLead() {} }, "Lead Novo"],
    ["chrome", "/src/chrome.jsx", "NavRail", { current: "overview", onNav() {} }, "Visão geral"],
    ["forms", "/src/screens/forms.jsx", "FormsScreen", { saasId: "leverads" }, ""],
    ["proposals", "/src/screens/proposals.jsx", "ProposalsScreen", { saasId: "leverads" }, ""],
    ["subscriptions", "/src/screens/subscriptions.jsx", "SubscriptionsScreen", { saasId: "leverads" }, ""],
    ["settings", "/src/screens/settings.jsx", "SettingsScreen", { saasId: "leverads" }, ""],
    ["social", "/src/screens/social.jsx", "SocialScreen", {}, "Comentários"],
    // Módulos pequenos que saíram de telas grandes pra não pesar em Disparos/Formulários.
    ["wa-health-banner", "/src/components/wa-health-banner.jsx", "WaHealthBanner", {}, ""],
    ["abc-cell", "/src/components/abc-cell.jsx", "AbcCell", { abc: { A: 2 }, abcCost: { A: 43 }, money: (v) => `R$ ${v}` }, "R$ 43 cada"],
    ["disparos", "/src/screens/disparos.jsx", "DisparosScreen", {}, "Disparos"],
    ["contracts", "/src/screens/contracts.jsx", "ContractsScreen", {}, "Contratos gerados"],
    ["intform", "/src/screens/integration-forms.jsx", "IntegrationFormsScreen", {}, "Formulário de Integração"],
    ["blog", "/src/screens/blog.jsx", "BlogScreen", {}, "Blog"],
    // Portão de fechamento indo pra Integração: além de produto/valor/plano/
    // pagamento, pergunta QUEM integra e QUANDO (sem isso a integração não
    // aparece na Agenda e o time não sabe que entrou trabalho).
    ["gate-integracao", "/src/components/stage-move.jsx", "MoveLeadModal", {
      lead: { ...window.SEED.LEADS[1], stage: "Call closer" },
      toStage: "Integração", gate: { type: "won", toKind: "integracao" },
      saasCfg: window.SEED.SAAS[0], onConfirm() {}, onCancel() {},
    }, "Responsável pela integração"],
    ["deal", "/src/screens/deal.jsx", "LeadDetail", { lead: window.SEED.LEADS[1], onClose() {} }, "Próximo passo"],
    ["funcionarios", "/src/screens/funcionarios.jsx", "FuncionariosScreen", {}, "Análise de Equipe"],
    ["desempenho", "/src/screens/desempenho.jsx", "DesempenhoScreen", {}, "Análise de Desempenho"],
    ["tasks", "/src/screens/tasks/index.jsx", "TasksScreen", {}, "Tarefas"],
    ["tickets", "/src/screens/tickets/index.jsx", "TicketsScreen", {}, "Tickets"],
    ["carteira", "/src/screens/carteira.jsx", "CarteiraScreen", {}, "Carteira"],
    ["guias", "/src/screens/guides.jsx", "GuidesScreen", {}, "Carregando os guias"],
    ["guia-passo", "/src/components/guide-viewer.jsx", "GuideStep", { step: { id: "a", title: "Conectar as contas", body: "Clique em **Conectar**.\n- conta 1\n> fala do roteiro", tip: "confira o selo verde", images: [] }, index: 1, total: 4 }, "confira o selo verde"],
    ["carteira-linha", "/src/screens/carteira.jsx", "CarteiraRow", { row: carteiraRow, now: carteiraNow, onOpen() {} }, "2 de 6 marcos"],
    ["carteira-quadro", "/src/screens/carteira.jsx", "CarteiraBoard", { rows: [carteiraRow], now: carteiraNow, onOpen() {} }, "Renovação"],
    ["carteira-resultados-leverprice", "/src/components/customer-results.jsx", "ProductResults", { customerName: "Zpack Embalagens", product: {
      id: "leverprice", label: "LeverPrice", status: "ok", asOf: "2026-11-05T12:00:00Z", since: "2026-03-02",
      hero: { key: "sales", label: "vendido com preço do LeverPrice", value: 837000, format: "money", period: "nos últimos 12 meses" },
      metrics: [{ key: "rebate", label: "de rebate recuperado", value: 26000, format: "money" }],
      recent: { days: 30, items: [{ key: "rebate", label: "rebate recuperado", format: "money", current: 3600, previous: 3500 }] },
      monthly: { series: [{ key: "sales", label: "Vendido com preço do LeverPrice", format: "money", role: "main" }, { key: "rebate", label: "Rebate recuperado", format: "money", role: "extra" }], rows: [{ month: "2026-10", sales: 100000, rebate: 3000 }, { month: "2026-11", sales: 118000, rebate: 3600 }] },
    } }, "rebate recuperado"],
    ["carteira-resultados-sem-vinculo", "/src/components/customer-results.jsx", "ProductResults", { customerName: "Galante", product: { id: "leverprice", label: "LeverPrice", status: "sem_vinculo", reason: "" } }, "Sem conta do LeverPrice vinculada"],
    ["support-settings", "/src/screens/support-settings.jsx", "SupportSettingsScreen", {}, "Configurações de SLA"],
    ["quick-replies", "/src/screens/quick-replies.jsx", "QuickRepliesScreen", {}, "Respostas rápidas"],
    ["releases", "/src/screens/releases.jsx", "ReleasesScreen", {}, "Versões e novidades"],
    // Detalhe do ticket é MODAL (14/09); no SSR o fetch não roda, então monta com o resumo da fila.
    ["ticket-detalhe", "/src/screens/tickets/detail.jsx", "TicketDetail", { ticketId: "t1", summary: { id: "t1", number: 7, subject: "Painel fora do ar", status: "new", priority: "urgent", channel: "portal", createdAt: nowIso }, saasId: "leverads", agents: [], onClose() {} }, "Painel fora do ar"],
  ];
  for (const [name, path, exportName, props, mustContain] of cases) {
    try {
      const mod = await server.ssrLoadModule(path);
      const html = renderToString(wrap(React.createElement(mod[exportName], props)));
      if (mustContain && !html.includes(mustContain)) {
        console.error(`✗ ${name}: renderizou mas não contém "${mustContain}"`);
        failed++;
      } else {
        console.log(`✓ ${name}`);
      }
    } catch (err) {
      console.error(`✗ ${name}: ${err.message}`);
      failed++;
    }
  }
  // Pizza do Financeiro: a mesma despesa muda de participação conforme o
  // recebido; déficit e ausência de receita nunca viram uma pizza enganosa.
  try {
    const { GastosCard } = await server.ssrLoadModule("/src/screens/finance-hub.jsx");
    const renderPizza = (recebidosMes, setores = { deducoes: { imposto: 600 }, cogs: { ia: 200, wa: 100 }, sm: { ads: 100 } }) =>
      renderToString(React.createElement(GastosCard, { month: "2026-09", recebidosMes, setores })).replace(/<!--.*?-->/g, "");
    const normal = renderPizza(2000);
    for (const expected of ["Impostos sobre receita (DAS): R$600 · 30,0%", "Saldo após despesas: R$1,0k · 50,0%", "Recebido no mês · R$2,0k"]) {
      if (!normal.includes(expected)) throw new Error(`a pizza precisa mostrar ${expected}`);
    }
    const deficit = renderPizza(500);
    if (!deficit.includes("120,0%") || !deficit.includes("Déficit de R$500") || !deficit.includes("200,0% do recebido") || deficit.includes("<svg") || deficit.includes("Saldo após despesas")) {
      throw new Error("déficit deve preservar percentuais sobre recebidos, sem fatias inválidas ou saldo positivo");
    }
    const noIncome = renderPizza(0);
    if (!noIncome.includes("Sem recebimentos neste mês") || !noIncome.includes("R$600") || noIncome.includes("<svg") || /NaN|Infinity|100,0%/.test(noIncome)) {
      throw new Error("sem recebimentos deve manter as despesas, sem inventar percentuais");
    }
    const noExpenses = renderPizza(2000, {});
    if (!noExpenses.includes("Saldo após despesas: R$2,0k · 100,0%") || !noExpenses.includes("<circle")) {
      throw new Error("sem despesas, todo o recebido deve aparecer como saldo");
    }
    console.log("✓ financeiro-pizza-base-recebidos");
  } catch (err) {
    console.error(`✗ financeiro-pizza-base-recebidos: ${err.message}`);
    failed++;
  }
  // A régua usa a meta base: ultrapassar 100% não pode fazer o percentual
  // voltar para trás por causa da escala da próxima super meta.
  try {
    const { MetaMesCard } = await server.ssrLoadModule("/src/screens/overview.jsx");
    const renderGoal = (sale, ended = false) => renderToString(wrap(React.createElement(MetaMesCard, {
      goal: { ...fakeGoal, ended, sale: { ...fakeGoal.sale, ...sale } }, links: false,
    })));
    const visible = renderGoal({}).split('<details')[0];
    for (const text of ["Falta", "26.000"]) {
      if (!visible.includes(text)) throw new Error(`${text} precisa aparecer sem abrir os detalhes`);
    }
    if (!visible.includes('class="vg-meta-pace-marker"') || visible.includes('vg-goal-pace-label')) throw new Error("pace deve ter apenas uma marca, sem rótulo externo");
    const superMeta = renderGoal({ sold: 66000, progress: 1.1 }).split('<details')[0];
    if (!superMeta.includes("110%") || !superMeta.includes("Próximo alvo · 120%") || !superMeta.includes("Falta para 120%") || !superMeta.includes("72.000") || !superMeta.includes("6.000")) throw new Error("super meta deve mostrar 110% realizado e quanto falta para 120%");
    const closed = renderGoal({}, true).split('<details')[0];
    if (closed.includes('class="vg-meta-pace-marker"') || !closed.includes("Faltou")) throw new Error("período encerrado não deve cobrar pace de hoje");
    for (const removed of ["Detalhes da meta", "Contratado no período", "Fora do resultado", "Ver análise completa", "o pace pedia"]) {
      if (visible.includes(removed)) throw new Error(`Informação removida voltou: ${removed}`);
    }
    console.log("✓ overview-meta-legível");
  } catch (err) {
    console.error(`✗ overview-meta-legível: ${err.message}`);
    failed++;
  }

  // Pisos da tabela CRM final; rolagem interna em telas menores é conferida no navegador.
  try {
    const { FORM_GRID, FORM_GRID_GAP, FORM_GRID_BUDGET } = await server.ssrLoadModule("/src/screens/integration-forms.jsx");
    const columns = FORM_GRID.match(/minmax\([^)]*\)|[\d.]+px/g) || [];
    const width = columns.reduce((sum, col) => sum + Number(col.match(/[\d.]+/)[0]), 0) + (columns.length - 1) * FORM_GRID_GAP;
    if (columns.length !== 5 || width > FORM_GRID_BUDGET) throw new Error(`tabela de formulários excede o orçamento: ${width}px de ${FORM_GRID_BUDGET}px`);
    console.log(`✓ integração-formulários-tabela (${width}px de ${FORM_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ integração-formulários-tabela: ${err.message}`);
    failed++;
  }

  // Layout da agenda por CLUSTER de sobreposição: um horário cheio NÃO pode
  // espremer os itens dos outros horários (era o bug — 9 follow-ups às 11h
  // deixavam a call das 14h com 1/9 da largura).
  try {
    const { laneByCluster } = await server.ssrLoadModule("/src/screens/agenda-grid.jsx");
    const H = (h) => h * 3600000;
    // 9 itens no MESMO horário (11h) + 1 sozinho às 14h + 2 sobrepostos às 16h
    const items = [];
    for (let i = 0; i < 9; i++) items.push({ id: "a" + i, t: H(11) });
    items.push({ id: "solo", t: H(14) });
    items.push({ id: "x", t: H(16) }, { id: "y", t: H(16.5) });
    const placed = laneByCluster(items, (e) => e.t, (e) => e.t + H(1));
    const by = Object.fromEntries(placed.map((p) => [p.id, p]));
    const eq = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    eq("cluster das 11h tem 9 lanes", by.a0.lanes, 9);
    eq("item das 14h NÃO é espremido (1 lane, largura cheia)", by.solo.lanes, 1);
    eq("14h fica no lane 0", by.solo.lane, 0);
    eq("16h sobreposto divide em 2", by.x.lanes, 2);
    eq("16h30 pega a 2ª lane", by.y.lane, 1);
    console.log("✓ agenda-lanes");
  } catch (err) {
    console.error(`✗ agenda-lanes: ${err.message}`);
    failed++;
  }

  // ── Badges do menu (13/09): número no item só com régua de dono ─────────
  try {
    const C = await server.ssrLoadModule("/src/chrome.jsx");
    const antes = window.SEED.COUNTERS;
    window.SEED.COUNTERS = { leverads: { tasks: 4, tasksLate: 2, inbox: 7 } };
    const html = renderToString(wrap(React.createElement(C.NavRail, { current: "overview", onNav() {}, onSearch() {} })));
    window.SEED.COUNTERS = antes;
    if (!html.includes("Tarefas")) throw new Error("o menu não renderizou");
    // 14a: produto ativo explícito, busca no rail e grupos que recolhem.
    if (!html.includes("produto ativo")) throw new Error("o topo não diz qual é o produto ativo");
    if (!html.includes('aria-label="Buscar lead, cliente ou tela"') || !html.includes('class="rail-search"')) throw new Error("a busca saiu do rail");
    if (!html.includes("comercial")) throw new Error("os grupos sumiram");
    // O badge só aparece pra quem tem a tela; o número vem do SEED, não de conta local.
    console.log("✓ menu-badges");
  } catch (err) {
    console.error(`✗ menu-badges: ${err.message}`);
    failed++;
  }

  // ── Busca ⌘K: lead, TELA e ação (13/09) ─────────────────────────────────
  // Até aqui a busca só achava lead; com 35 telas no menu, ir pra tela é metade
  // do uso. O teste protege os três grupos e a regra de permissão: a busca não
  // pode abrir porta que o menu tranca.
  try {
    const { CommandSearch } = await server.ssrLoadModule("/src/components/CommandSearch.jsx");
    const html = renderToString(wrap(React.createElement(CommandSearch, {
      open: true, activeSaasId: "leverads",
      onClose() {}, onOpenLead() {}, onNav() {}, onNewLead() {},
    })));
    if (!html.includes("Buscar lead, cliente, tela")) throw new Error("o campo não anuncia telas");
    if (!html.includes("lead · cliente · tela · ação")) throw new Error("o rodapé não diz o que a busca acha");
    console.log("✓ busca-cmdk");
  } catch (err) {
    console.error(`✗ busca-cmdk: ${err.message}`);
    failed++;
  }

  // ── Agenda: a barra de controles e a legenda (redesign de 12/09) ────────
  // A tela tinha DUAS barras pra mesma função (o filtro de pessoa na tela, o
  // resto dentro da grade) e onze itens de legenda impressos embaixo. Aqui
  // valem: uma barra só, a legenda de tipos no TOPO da grade e o fato do
  // período. Os dados vão na mão porque efeito não roda no SSR.
  try {
    const A = await server.ssrLoadModule("/src/screens/agenda-grid.jsx");
    const hoje = new Date(); hoje.setHours(10, 0, 0, 0);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:00`;
    const leads = [{ id: "l1", name: "Zpack", company: "Zpack Autopeças", closer: "leonardo", amount: 65000, callAt: iso(hoje), stage: "call", saas: "leverads" }];
    const props = {
      leads, consultations: [], onOpenLead() {},
      people: [{ id: "leonardo", name: "Leonardo" }, { id: "jonathan", name: "Jonathan" }],
      personIds: [], onPersons() {}, view: "day", onView() {},
      blocking: { blocksFor: () => [], onSlot() {}, onBlock() {} },
    };
    const html = renderToString(wrap(React.createElement(A.AgendaView, props))).replace(/<!--.*?-->/g, "");
    const has = (must) => { if (!html.includes(must)) throw new Error(`a grade não contém "${must}"`); };
    // O filtro de pessoas é um seletor múltiplo (cabe na barra com qualquer
    // tamanho de equipe) e o de tipo é o SelectPopover, nunca o <select> nativo.
    has("Agenda de");
    has("todos");
    if (/<select[^>]*aria-label="(Agenda de|Tipo de evento)"/.test(html)) throw new Error("a barra da agenda voltou a usar <select> nativo");
    has("legenda ⓘ");            // os onze itens viraram um title
    has("call agendada");        // a legenda de tipos ficou, no topo da grade
    has("compromisso no dia");   // o fato do período
    if (html.includes("nenhuma call no dia")) throw new Error("a contagem velha da barra voltou");
    // A legenda impressa embaixo da grade não pode voltar.
    if (html.includes("lavada = já aconteceu")) throw new Error("a legenda de onze itens voltou pra tela");
    // O card: valor abreviado, ▶ da sala e o ✓ de confirmado (bloco 2).
    has("65k");
    has("Zpack Autopeças");      // empresa ao lado do nome no DIA
    const comSala = renderToString(wrap(React.createElement(A.AgendaView, {
      ...props,
      leads: [{ ...leads[0], callUrl: "https://meet.google.com/abc", callConfirmed: true }],
    })));
    if (!comSala.includes("▶")) throw new Error("o card não oferece a sala da reunião");
    if (comSala.includes("🎥")) throw new Error("o emoji de câmera voltou (a régua da tela é sem emoji)");
    if (!comSala.includes("meet.google.com/abc")) throw new Error("o ▶ não aponta pra sala");

    const semana = renderToString(wrap(React.createElement(A.AgendaView, { ...props, view: "week" })));
    if (!semana.includes("compromisso nesta semana") && !semana.includes("compromissos nesta semana")) {
      throw new Error("a semana não traz o fato do período");
    }
    // ── Equipe: coluna por pessoa e os vãos livres clicáveis (bloco 4) ──
    const equipe = renderToString(wrap(React.createElement(A.AgendaView, { ...props, view: "team" })));
    if (!/\+ livre das \d+h às \d+h/.test(equipe)) throw new Error("a Equipe não oferece os vãos livres");
    if (!equipe.includes("compromisso")) throw new Error("a Equipe não conta o dia de cada um");
    // ── Mês: carga, não detalhe (bloco 5) ──────────────────────────────
    const mes = renderToString(wrap(React.createElement(A.AgendaView, { ...props, view: "month" })));
    for (const w of ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]) {
      if (!mes.includes(`>${w}<`)) throw new Error(`o mês não tem a coluna de ${w}`);
    }
    if (!mes.includes("neste mês")) throw new Error("o mês não traz o fato do período");
    if (mes.includes("+ livre das")) throw new Error("o mês não cria compromisso (o horário não existe ali)");
    // Ao recolher os filtros, o tipo persistido precisa continuar explícito
    // e o controle de recuperar os eventos ocultos deve continuar acessível.
    const savedStorage = globalThis.localStorage;
    try {
      globalThis.localStorage = { ...savedStorage, getItem: (key) => key === "cockpit_agenda_kind" ? "call" : null };
      const filtered = renderToString(wrap(React.createElement(A.AgendaView, {
        ...props,
        leads: [...leads, { id: "l2", name: "Integração oculta", integrator: "jonathan", integrationAt: iso(hoje), saas: "leverads" }],
      }))).replace(/<!--.*?-->/g, "");
      if (!filtered.includes('aria-label="Tipo de evento: calls · 1"') || !filtered.includes("evento escondido pelo filtro · ver tudo")) {
        throw new Error("o filtro recolhido esconde a seleção ativa ou a ação de recuperar os eventos");
      }
      if (filtered.includes("Integração oculta")) throw new Error("o filtro calls deixou outro tipo na grade");
    } finally { globalThis.localStorage = savedStorage; }
    console.log("✓ agenda-controles");
  } catch (err) {
    console.error(`✗ agenda-controles: ${err.message}`);
    failed++;
  }

  // ── Agenda: o modal avisa do conflito ANTES do submit (bloco 3 de 12/09) ──
  // O conflito só aparecia como string no submit: você montava o compromisso
  // inteiro pra descobrir no fim. Agora o mesmo liveConflict roda no render.
  try {
    const A = await server.ssrLoadModule("/src/screens/agenda.jsx");
    const props = {
      init: { block: null, date: "2026-09-15", fromHour: 13 },
      people: [{ id: "rafael", name: "Rafael" }, { id: "camila", name: "Camila" }],
      defaultUser: "rafael",
      onSave() { return null; }, onDelete() {}, onClose() {},
      conflictOf: (user, date, from, to) => (user === "rafael" && date === "2026-09-15" && from < 14 && to > 13 ? "call com Caio Ferraz" : null),
    };
    const html = renderToString(wrap(React.createElement(A.AgendaItemModal, props)));
    const has = (must) => { if (!html.includes(must)) throw new Error(`o modal não contém "${must}"`); };
    has("já tem call com Caio Ferraz nesse horário");
    has("remarque uma das duas");
    has("Dias escolhidos");        // recorrência virou Segmented
    has("Seg a sex");
    has("outra ▾");                // duração: 3 chips + o resto da escada
    has("ocupa a grade toda");     // a nota do dia inteiro
    if (html.includes("selecionar…")) throw new Error("o dropdown de pessoas voltou (agora são chips)");
    // Sem conflito, nenhum aviso na tela.
    const limpo = renderToString(wrap(React.createElement(A.AgendaItemModal, { ...props, conflictOf: () => null })));
    if (limpo.includes("remarque uma das duas")) throw new Error("aviso de conflito aparecendo sem conflito");
    console.log("✓ agenda-modal");
  } catch (err) {
    console.error(`✗ agenda-modal: ${err.message}`);
    failed++;
  }

  // Item de agenda "Dia inteiro" (allDay): tem que ocupar o DIA TODO na grade de
  // horários, pra não caber call de venda nesse dia. matchBlock já trata allDay;
  // aqui garante que busyView marca qualquer slot do dia.
  try {
    const { busyView } = await server.ssrLoadModule("/src/screens/today.jsx");
    const saved = window.SEED.AGENDA_BLOCKS;
    window.SEED.AGENDA_BLOCKS = [{ id: "b1", user: "ana", kind: "event", recur: "once", date: "2026-07-28", allDay: true, fromHour: 0, toHour: 24, title: "Forum ECOM" }];
    const busy = busyView(new Set(), "ana");
    const check = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    check("08h ocupado", busy.has("2026-07-28-08-00"), true);
    check("14h30 ocupado", busy.has("2026-07-28-14-30"), true);
    check("19h ocupado", busy.has("2026-07-28-19-00"), true);
    check("outro dia livre", busy.has("2026-07-29-14-00"), false);
    check("outra pessoa livre", busyView(new Set(), "leonardo").has("2026-07-28-14-00"), false);
    check("motivo do bloqueio", busy.info("2026-07-28-14-00")?.reason, "Forum ECOM");
    window.SEED.AGENDA_BLOCKS = saved;
    console.log("✓ agenda-dia-inteiro");
  } catch (err) {
    console.error(`✗ agenda-dia-inteiro: ${err.message}`);
    failed++;
  }

  // Checklist do lead (Dados do lead · edite pra completar): a faixa de
  // faturamento entra na ORDEM da conversa, logo depois dos anúncios, como
  // select. Pergunta fora da ordem canônica segue só aparecendo respondida.
  try {
    const { scriptChecklist } = await server.ssrLoadModule("/src/lib/scripts.js");
    const cfg = { leadQuestions: [
      { key: "accounts", label: "Contas?", options: [{ value: "1", label: "1" }] },
      { key: "listings", label: "Anúncios?", options: [{ value: "0-100", label: "Até 100" }] },
      { key: "revenue", label: "Faturamento?", options: [{ value: "0-50k", label: "Até R$ 50 mil/mês" }] },
      { key: "niche", label: "Nicho?", options: [{ value: "moda", label: "Moda" }] },
      { key: "aprender_verba", label: "Verba?", options: [{ value: "ate-1k", label: "Até 1 mil" }] },
    ] };
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const keys = scriptChecklist(cfg, { id: "l1" }).map((c) => c.key);
    eq("faturamento na ordem, depois dos anúncios", keys, ["niche", "company", "accounts", "listings", "revenue", "email"]);
    const c = scriptChecklist(cfg, { id: "l1", revenue: "0-50k" }).find((x) => x.key === "revenue");
    eq("select com a faixa marcada", [c.type, c.raw, c.value], ["select", "0-50k", "Até R$ 50 mil/mês"]);
    console.log("✓ checklist-faturamento");
  } catch (err) {
    console.error(`✗ checklist-faturamento: ${err.message}`);
    failed++;
  }

  // Entrada do lead (lib/format.js + lib/ui.js): o carimbo de entrada sai no
  // fuso do negócio (a máquina pode estar em UTC e jogaria o lead das 22h pro
  // dia seguinte) e a idade é calculada do createdAt, não do "agora" que a
  // criação congela no campo `age`.
  try {
    const { fmtDateTime } = await server.ssrLoadModule("/src/lib/format.js");
    const { leadAge } = await server.ssrLoadModule("/src/lib/ui.js");
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    eq("entrada no fuso de Brasília", fmtDateTime("2026-09-11T01:52:50.843Z"), "10/09/2026 22:52");
    eq("sem data, vazio", fmtDateTime(""), "");
    const now = Date.parse("2026-09-11T05:00:00Z");
    eq("recém-chegado", leadAge({ createdAt: "2026-09-11T04:30:00Z" }, now), "agora");
    eq("idade em horas", leadAge({ createdAt: "2026-09-11T01:52:50.843Z" }, now), "3h");
    eq("idade em dias", leadAge({ createdAt: "2026-09-08T01:00:00Z" }, now), "3d");
    eq("sem createdAt cai no campo age", leadAge({ age: "12m" }, now), "12m");
    console.log("✓ entrada-do-lead");
  } catch (err) {
    console.error(`✗ entrada-do-lead: ${err.message}`);
    failed++;
  }

  // Destinos do follow-up (Meu dia, "Depois da ação"): a Nutrição entra como
  // botão (Leo, 11/09) resolvida pelo NOME da etapa — `contato` cairia em Dia 2,
  // a 1ª etapa de cadência da LeverAds. Sem etapa Nutrição no funil, o botão some.
  // Desde 05/10/2026 o follow-up é em 4 contatos: o "retomar" sai (o registro
  // do contato do dia é que marca o próximo) e os roteiros followup1/2/3
  // salvos viram configuração morta (a chave agora é "followup").
  try {
    const { destinationsFor } = await server.ssrLoadModule("/src/screens/today.jsx");
    const funnel = [
      { stage: "Novo lead", kind: "novo" }, { stage: "Dia 2", kind: "contato" }, { stage: "Dia 3", kind: "contato" },
      { stage: "Qualificando", kind: "qualificacao" }, { stage: "Call agendada", kind: "call" }, { stage: "Follow-up", kind: "followup" },
      { stage: "Ganho", kind: "ganho" }, { stage: "Integração", kind: "integracao" }, { stage: "Desqualificado", kind: "desqualificado" },
      { stage: "Nutrição", kind: "contato" }, { stage: "No show", kind: "contato" },
    ];
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const names = (cfg, lead) => destinationsFor(cfg, lead).map((d) => (d.retry ? "retry" : d.stage));
    eq("follow-up ganha Nutrição antes de Desqualificado", names({ funnel }, { id: "l1", stage: "Follow-up" }), ["Ganho", "Integração", "Nutrição", "Desqualificado"]);
    const semNutri = funnel.filter((f) => f.stage !== "Nutrição");
    eq("sem etapa Nutrição, o botão some", names({ funnel: semNutri }, { id: "l1", stage: "Follow-up" }), ["Ganho", "Integração", "Desqualificado"]);
    eq("override da chave followup vale, sem retry", names({ funnel, nextSteps: { followup: ["retry", "ganho", "nutricao"] } }, { id: "l1", stage: "Follow-up" }), ["Ganho", "Nutrição"]);
    // Configurações antigas substituem o default: validar o produto migrado
    // nos três roteiros que Minhas atividades escolhe conforme as tentativas.
    const { makeMemRepo } = await import("../../api/test/helpers/mem-repo.js");
    const { migrateNutricaoNoFollowup } = await import("../../api/src/platform/migrations.js");
    const repo = makeMemRepo();
    await repo.create("products", { id: "leverads", funnel, nextSteps: {
      followup1: ["retry", "ganho", "integracao", "desqualificado"],
      followup2: ["retry", "ganho", "integracao", "desqualificado"],
      followup3: ["retry", "ganho", "integracao", "desqualificado"],
    } });
    await migrateNutricaoNoFollowup(repo);
    const migrated = await repo.get("products", "leverads");
    for (const stageAttempts of [0, 1, 2, 5]) {
      eq(`roteiro salvo com ${stageAttempts} tentativas oferece Nutrição`, names(migrated, { id: "l1", stage: "Follow-up", stageAttempts }), ["Ganho", "Integração", "Nutrição", "Desqualificado"]);
    }
    // Configuração antiga de contato resolvia para Dia 2 no follow-up.
    for (const stageAttempts of [0, 1, 2, 5]) {
      const legacy = { funnel, nextSteps: Object.fromEntries(["followup1", "followup2", "followup3"].map((key) => [key, ["ganho", "integracao", "nutricao", "desqualificado", "contato"]])) };
      eq(`follow-up ${stageAttempts}: sem retomar e sem dias`, names(legacy, { stage: "Follow-up", stageAttempts }), ["Ganho", "Integração", "Nutrição", "Desqualificado"]);
      const day3First = { ...legacy, funnel: funnel.filter((f) => f.stage !== "Dia 2") };
      eq(`follow-up ${stageAttempts}: também exclui Dia 3`, names(day3First, { stage: "Follow-up", stageAttempts }), ["Ganho", "Integração", "Nutrição", "Desqualificado"]);
    }
    // Minhas atividades tira o Ganho do Próximo passo (05/10/2026): a
    // Integração cobra o mesmo fechamento. Sem Integração na lista, ela entra
    // no lugar; funil sem etapa de Integração mantém o Ganho.
    const { withoutWonStep } = await server.ssrLoadModule("/src/screens/today.jsx");
    const steps = (cfg, lead) => withoutWonStep(cfg, lead, destinationsFor(cfg, lead)).map((d) => (d.retry ? "retry" : d.reschedule ? "remarcar" : d.stage));
    eq("follow-up sem Ganho", steps({ funnel }, { id: "l1", stage: "Follow-up" }), ["Integração", "Nutrição", "Desqualificado"]);
    eq("call: Integração no lugar do Ganho", steps({ funnel }, { id: "l1", stage: "Call agendada" }), ["retry", "No show", "Follow-up", "Integração", "Desqualificado"]);
    // Integração (06/10/2026): reunião feita (retomar na etapa) e remarcar.
    eq("na Integração, o voltar pro Ganho some", steps({ funnel }, { id: "l1", stage: "Integração" }), ["retry", "remarcar"]);
    eq("remarcar só existe na Integração", steps({ funnel, nextSteps: { followup: ["remarcar", "nutricao"] } }, { id: "l1", stage: "Follow-up" }), ["Nutrição"]);
    const semInteg = funnel.filter((f) => f.kind !== "integracao");
    eq("sem etapa de Integração, o Ganho fica", steps({ funnel: semInteg }, { id: "l1", stage: "Follow-up" }), ["Ganho", "Nutrição", "Desqualificado"]);
    console.log("✓ destino-nutricao");
  } catch (err) {
    console.error(`✗ destino-nutricao: ${err.message}`);
    failed++;
  }

  // Venda de parceiro (26/11/2026): lead com vendedor externo não passa pelo
  // handoff pro closer (só a call segue pedindo closer), e o gate de
  // fechamento mostra o controle com o parceiro e o vendedor.
  try {
    const { moveGate, MoveLeadModal } = await server.ssrLoadModule("/src/components/stage-move.jsx");
    const cfg = {
      funnel: [{ stage: "Novo lead", kind: "novo" }, { stage: "Proposta", kind: "proposta" }, { stage: "Call agendada", kind: "call" }, { stage: "Integração", kind: "integracao" }, { stage: "Ganho", kind: "ganho" }],
      partners: [{ id: "segunda_venda", label: "Segunda Venda" }],
    };
    const base = { id: "lp", saas: "leverads", name: "Loja Parceira", stage: "Novo lead", closer: "" };
    const parceiro = { ...base, partner: "segunda_venda", partnerSeller: "Marcos" };
    const gateOf = (lead, to) => moveGate(cfg, lead, to)?.type || null;
    if (gateOf(base, "Proposta") !== "handoff") throw new Error("sem parceiro, ir pra Proposta pede closer");
    if (gateOf(parceiro, "Proposta") !== null) throw new Error("venda de parceiro não passa pro closer");
    if (gateOf(parceiro, "Call agendada") !== "handoff") throw new Error("a call continua pedindo closer");
    if (gateOf(parceiro, "Integração") !== "won") throw new Error("fechamento abre o gate de ganho");
    const html = renderToString(wrap(React.createElement(MoveLeadModal, {
      lead: { ...parceiro, stage: "Proposta" }, toStage: "Ganho", gate: { type: "won", toKind: "ganho" }, saasCfg: cfg, onConfirm() {}, onCancel() {},
    })));
    for (const want of ["Venda de parceiro", "Segunda Venda", "Nome do vendedor", "Marcos"]) {
      if (!html.includes(want)) throw new Error(`o gate de fechamento precisa mostrar "${want}"`);
    }
    const semParceiro = renderToString(wrap(React.createElement(MoveLeadModal, {
      lead: { ...base, stage: "Proposta" }, toStage: "Ganho", gate: { type: "won", toKind: "ganho" }, saasCfg: { funnel: cfg.funnel }, onConfirm() {}, onCancel() {},
    })));
    if (semParceiro.includes("Venda de parceiro")) throw new Error("produto sem parceiro cadastrado não mostra o controle");
    if (!html.includes("Pagamento pendente") || !html.includes("Modo de pagamento")) throw new Error("parceiro sem pendência: opção Pagamento pendente desligada e o modo de pagamento à vista");
    // Pagamento pendente (26/11/2026): o gate esconde o modo de pagamento e
    // confirma sem ele (o botão não nasce desabilitado).
    const pendente = renderToString(wrap(React.createElement(MoveLeadModal, {
      lead: { ...parceiro, stage: "Proposta", paymentPending: true, amount: 5988, dealProduct: "" }, toStage: "Ganho", gate: { type: "won", toKind: "ganho" }, saasCfg: cfg, onConfirm() {}, onCancel() {},
    })));
    if (!pendente.includes("Pagamento pendente")) throw new Error("o gate precisa mostrar a opção Pagamento pendente");
    if (pendente.includes("Modo de pagamento")) throw new Error("com pagamento pendente o modo de pagamento some");
    if (!/<button[^>]*disabled=""[^>]*>confirmar movimento/.test(html)) throw new Error("controle: sem valor nem pagamento o fechamento fica travado");
    if (/<button[^>]*disabled=""[^>]*>confirmar movimento/.test(pendente)) throw new Error("pagamento pendente: o fechamento confirma sem modo de pagamento");
    const { partnerPatchOf } = await server.ssrLoadModule("/src/components/partner-sale.jsx");
    const pp = partnerPatchOf({ on: true, partner: "segunda_venda", seller: "Marcos", pending: true });
    if (pp.paymentPending !== true || pp.paymentMethod !== "" || pp.paymentInstallments !== "") throw new Error("o PATCH do pendente grava paymentPending e limpa meio e parcelas");
    console.log("✓ venda-de-parceiro");
  } catch (err) {
    console.error(`✗ venda-de-parceiro: ${err.message}`);
    failed++;
  }

  // Filtro de segmento do Pipeline (06/10/2026): lead.niche normalizado, texto
  // livre de autopeças e OEM sem resposta caem na opção de autopeças do produto.
  try {
    const { leadSegment, segmentOptions, segmentMatch, NO_SEGMENT } = await server.ssrLoadModule("/src/lib/segments.js");
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const cfg = { leadQuestions: [{ key: "niche", options: [
      { value: "autopecas", label: "Autopeças" }, { value: "moda", label: "Moda" }, { value: "outros", label: "Outros" },
    ] }] };
    eq("código do form", leadSegment({ niche: "autopecas" }, cfg), "autopecas");
    eq("texto livre do robô", leadSegment({ niche: "Auto Peças" }, cfg), "autopecas");
    eq("rótulo com acento", leadSegment({ niche: "Moda" }, cfg), "moda");
    eq("OEM sem resposta é autopeças", leadSegment({ formProduct: "oem" }, cfg), "autopecas");
    eq("sem nada", leadSegment({}, cfg), "");
    eq("texto fora das opções", leadSegment({ niche: "Pet Shop" }, cfg), "pet shop");
    const outroCodigo = { leadQuestions: [{ key: "niche", options: [{ value: "auto", label: "Autopeças e acessórios" }] }] };
    eq("opção de autopeças com outro código", leadSegment({ formProduct: "oem" }, outroCodigo), "auto");
    eq("texto livre na opção de outro código", leadSegment({ niche: "autopeças" }, outroCodigo), "auto");
    const leads = [{ niche: "autopecas" }, { formProduct: "oem" }, { niche: "Pet Shop" }, {}];
    eq("opções com contagem", segmentOptions(cfg, leads).map((o) => `${o.value}:${o.hint}`),
      ["autopecas:2", "moda:0", "outros:0", "pet shop:1", `${NO_SEGMENT}:1`]);
    eq("produto sem segmento não mostra filtro", segmentOptions({}, [{}, {}]), []);
    eq("filtro", leads.filter((l) => segmentMatch(l, cfg, "autopecas")).length, 2);
    eq("filtro sem segmento", leads.filter((l) => segmentMatch(l, cfg, NO_SEGMENT)).length, 1);
    console.log("✓ pipeline-segmento");
  } catch (err) {
    console.error(`✗ pipeline-segmento: ${err.message}`);
    failed++;
  }

  // Card movido SAI da fila de hoje (Leo, 29/09): o movimento otimista mantinha
  // o `nextActionAt` da etapa ANTIGA (vencido) e o card continuava na lista de
  // Minhas atividades até o reload do SEED. `nextActionAfterMove` é o espelho do
  // applyStageMove do servidor — compromisso da etapa nova manda, senão a
  // cadência dela, e etapa terminal sai do GPS.
  try {
    const { nextActionAfterMove } = await server.ssrLoadModule("/src/lib/funnel.js");
    const { buildQueue } = await server.ssrLoadModule("/src/screens/today.jsx");
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const cfg = { id: "leverads", funnel: [
      { stage: "Novo lead", kind: "novo", cadence: { firstTouchHours: 2, retryDays: 1 } },
      { stage: "Qualificando", kind: "qualificacao", cadence: { retryDays: 1, maxAttempts: 2 } },
      { stage: "Call agendada", kind: "call", cadence: { retryDays: 1 } },
      { stage: "Follow-up", kind: "followup", cadence: { retryDays: 3, maxAttempts: 3 } },
      { stage: "Integração", kind: "integracao" },
      { stage: "Ganho", kind: "ganho" }, { stage: "Desqualificado", kind: "desqualificado" },
    ] };
    const vencido = new Date(); vencido.setHours(8, 0, 0, 0);
    const lead = { id: "l1", saas: "leverads", name: "Zé", stage: "Qualificando", nextActionAt: vencido.toISOString() };
    const bloco = (l) => {
      const q = buildQueue([l], [], cfg, "");
      return ["hoje", "amanha", "proximos", "semdata"].find((k) => q[k].some((i) => i.l?.id === l.id)) || "fora";
    };
    eq("antes do movimento o card é de hoje", bloco(lead), "hoje");
    const mover = (patch) => ({ ...lead, ...patch, nextActionAt: nextActionAfterMove(cfg, lead, patch) });
    // Follow-up é por DIA: o Contato 1 cai em hoje + 1 dia útil (prazo padrão).
    const amanhaUtil = [1, 2, 3, 4, 5].includes(new Date(Date.now() + 86400000).getDay());
    eq("movido pro Follow-up, sai da fila de hoje", bloco(mover({ stage: "Follow-up", closer: "jonathan" })), amanhaUtil ? "amanha" : "proximos");
    // Cadência curta (Novo lead volta em 2h) mantém o card no dia — de propósito.
    eq("etapa que volta hoje continua na fila do dia", bloco(mover({ stage: "Novo lead" })), "hoje");
    // Compromisso marcado manda: a call de amanhã vira o próximo passo.
    const amanha = new Date(Date.now() + 86400000); amanha.setHours(14, 0, 0, 0);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    eq("call agendada vira o GPS", nextActionAfterMove(cfg, lead, { stage: "Call agendada", callAt: iso(amanha) }), amanha.toISOString());
    eq("horário escolhido na tela manda", nextActionAfterMove(cfg, lead, { stage: "Follow-up", nextActionAt: amanha.toISOString() }), amanha.toISOString());
    eq("dia do Contato 1 vira o GPS às 00:00 de Brasília", nextActionAfterMove(cfg, lead, { stage: "Follow-up", followupAt: "2099-01-09" }), "2099-01-09T03:00:00.000Z");
    // O dia inteiro conta como hoje: follow-up de hoje fica em "hoje" o dia
    // todo, o de ontem é atrasado e o de amanhã vai pra amanhã — sem horário.
    const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const fup = (followupAt, extra = {}) => ({ id: "f1", saas: "leverads", name: "Ana", stage: "Follow-up", closer: "jonathan", followupAt, followupStep: 1, ...extra });
    eq("follow-up de hoje é de hoje", bloco(fup(ymdLocal(new Date()))), "hoje");
    eq("follow-up de ontem segue em hoje (atrasado)", bloco(fup(ymdLocal(new Date(Date.now() - 86400000)))), "hoje");
    eq("follow-up de amanhã é de amanhã", bloco(fup(ymdLocal(new Date(Date.now() + 86400000)))), "amanha");
    eq("toque avulso hoje não conta como contato feito",
      buildQueue([fup(ymdLocal(new Date()), { lastActivityType: "whatsapp", lastActivityAt: new Date().toISOString() })], [], cfg, "").hoje[0]?.done, false);
    eq("depois do 4º contato o card espera o destino hoje", bloco(fup("", { followupStep: 4, nextActionAt: new Date(new Date().setHours(0, 0, 0, 0)).toISOString() })), "hoje");
    eq("etapa terminal sai do GPS", nextActionAfterMove(cfg, lead, { stage: "Desqualificado" }), "");
    eq("integração sem horário fica sem data", nextActionAfterMove(cfg, lead, { stage: "Integração" }), "");
    eq("sem trocar de etapa, o GPS não muda", nextActionAfterMove(cfg, lead, { closer: "x" }), lead.nextActionAt);
    console.log("✓ card-movido-sai-da-fila");
  } catch (err) {
    console.error(`✗ card-movido-sai-da-fila: ${err.message}`);
    failed++;
  }

  // Call CUMPRIDA devolve o card pro GPS (Leo, 29/09): a call da manhã prendia o
  // card na fila de hoje o dia inteiro — e item de call nunca vira "feito", então
  // ele ficava PENDENTE mesmo com toque registrado e próxima ação pra semana que
  // vem (casos Daniel/Pedro/Vinícius em prod). A confirmação que o SDR manda
  // ANTES da hora não pode ter esse efeito: a call segue regendo.
  try {
    const { buildQueue } = await server.ssrLoadModule("/src/screens/today.jsx");
    const { nextTouch } = await server.ssrLoadModule("/src/lib/funnel.js");
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const cfg = { id: "leverads", funnel: [
      { stage: "Novo lead", kind: "novo" }, { stage: "Qualificando", kind: "qualificacao", cadence: { retryDays: 1 } },
      { stage: "Call agendada", kind: "call", cadence: { retryDays: 1 } }, { stage: "Follow-up", kind: "followup", cadence: { retryDays: 3 } },
      { stage: "Ganho", kind: "ganho" }, { stage: "Desqualificado", kind: "desqualificado" },
    ] };
    const hoje = (h, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
    const daquiDias = (n) => new Date(Date.now() + n * 86400000).toISOString();
    const bloco = (l) => {
      const q = buildQueue([l], [], cfg, "");
      const k = ["hoje", "amanha", "proximos", "semdata"].find((b) => q[b].some((i) => i.l?.id === l.id)) || "fora";
      return { bloco: k, tipo: (q[k] || []).find((i) => i.l?.id === l.id)?.due?.type || "-" };
    };
    const base = { id: "l1", saas: "leverads", stage: "Call agendada", closer: "leonardo", lastActivityType: "call" };
    // A call das 9h já passou; o closer tocou às 15h e marcou o retorno pra daqui 10 dias.
    const cumprida = { ...base, callAt: hoje(9).toISOString(), lastActivityAt: hoje(15).toISOString(), nextActionAt: daquiDias(10) };
    eq("call cumprida sai da fila de hoje", bloco(cumprida), { bloco: "proximos", tipo: "toque" });
    eq("o pill segue o GPS, não a call cumprida", nextTouch(cumprida, { kind: "call" }).type, "touch");
    // Mesma call, mas o toque é a confirmação do SDR ANTES da hora: a call manda.
    const confirmada = { ...cumprida, lastActivityAt: hoje(8).toISOString() };
    eq("confirmação antes da call não tira a call da fila", bloco(confirmada), { bloco: "hoje", tipo: "call" });
    eq("o pill continua na call", nextTouch(confirmada, { kind: "call" }).type, "meeting");
    // Call atrasada sem ninguém ter tocado continua cobrando hoje.
    const largada = { ...base, callAt: hoje(9).toISOString(), lastActivityAt: "", lastActivityType: "", nextActionAt: hoje(9).toISOString() };
    eq("call atrasada e intocada continua na fila", bloco(largada), { bloco: "hoje", tipo: "call" });
    console.log("✓ call-cumprida-sai-da-fila");
  } catch (err) {
    console.error(`✗ call-cumprida-sai-da-fila: ${err.message}`);
    failed++;
  }

  // Acompanhamento de CS na fila (03/11/2026): só do dono e do produto, por
  // DIA (vencido cai em Hoje como atrasado), sem prazo fica fora; a linha
  // renderiza com o cliente e o próximo passo.
  try {
    const { buildQueue, isLateItem, CsFollowupRow } = await server.ssrLoadModule("/src/screens/today.jsx");
    const eq = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`); };
    const cfg = { id: "leverads", funnel: [{ stage: "Novo lead", kind: "novo" }] };
    const ontem = new Date(Date.now() - 86400000).toISOString();
    const em5 = new Date(Date.now() + 5 * 86400000).toISOString();
    const fus = [
      { id: "f1", saas: "leverads", owner: "bia", kind: "renovacao", dueAt: ontem, customerName: "Loja Azul", nextSteps: "mandar a proposta de renovação" },
      { id: "f2", saas: "leverads", owner: "bia", kind: "check_in", dueAt: em5, customerName: "Loja Verde" },
      { id: "f3", saas: "leverads", owner: "leo", kind: "qbr", dueAt: ontem },
      { id: "f4", saas: "leverads", owner: "bia", kind: "risco", dueAt: "" },
      { id: "f5", saas: "leverprice", owner: "bia", kind: "risco", dueAt: ontem },
    ];
    const q = buildQueue([], [], cfg, "bia", [], fus);
    const ids = (rows) => rows.map((i) => i.csFollowup?.id);
    eq("vencido do dono cai em hoje", ids(q.hoje), ["f1"]);
    eq("prazo futuro vai pros próximos dias", ids(q.proximos), ["f2"]);
    eq("vencido ontem é atrasado", isLateItem(q.hoje[0]), true);
    eq("fila do time inteiro vê os dois donos", ids(buildQueue([], [], cfg, "", [], fus).hoje).sort(), ["f1", "f3"]);
    const html = renderToString(wrap(React.createElement(CsFollowupRow, { item: q.hoje[0], block: "hoje", onOpen() {} })));
    if (!html.includes("Loja Azul") || !html.includes("Renovação") || !html.includes("mandar a proposta") || !html.includes("is-late")) throw new Error("linha sem cliente, tipo, próximo passo ou marca de atraso");
    console.log("✓ acompanhamento-cs-na-fila");
  } catch (err) {
    console.error(`✗ acompanhamento-cs-na-fila: ${err.message}`);
    failed++;
  }

  // Confirmação da integração (15/10): "cliente confirmou" é toque de WhatsApp
  // ANTES da integração e riscava a própria integração (sumia da fila). E é só
  // uma confirmação: não atrasa, e sem confirmar sai da fila quando a
  // integração começa.
  try {
    const { buildQueue, isLateItem, isRunningItem } = await server.ssrLoadModule("/src/screens/today.jsx");
    const eq = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`); };
    const cfg = { id: "leverads", funnel: [{ stage: "Ganho", kind: "ganho" }, { stage: "Integração", kind: "integracao" }] };
    const M = 60000, agora = Date.now();
    const lead = { id: "li", saas: "leverads", stage: "Integração", integrator: "eryk", integrationAt: new Date(agora + 30 * M).toISOString() };
    const itens = (l) => buildQueue([l], [], cfg, "eryk").hoje.filter((i) => i.l?.id === l.id).map((i) => `${i.confirm ? "confirmar" : i.due?.type}:${i.done ? "feito" : "pendente"}`);
    const confirmado = { ...lead, integrationConfirmed: true, lastActivityType: "whatsapp", lastActivityAt: new Date(agora - M).toISOString() };
    eq("confirmar não risca a integração", itens(confirmado).sort(), ["confirmar:feito", "integração:pendente"]);
    eq("toque depois da integração risca", itens({ ...confirmado, integrationAt: new Date(agora - 30 * M).toISOString(), lastActivityAt: new Date(agora - M).toISOString() }), ["confirmar:feito", "integração:feito"]);
    eq("começou sem confirmar: a confirmação sai da fila", itens({ ...lead, integrationAt: new Date(agora - 5 * M).toISOString() }), ["integração:pendente"]);
    const conf = { due: { t: agora - 90 * M, type: "confirm" }, confirm: true, confirmKind: "integracao", l: lead };
    eq("confirmação da integração não atrasa", isLateItem(conf, agora), false);
    eq("e segue aberta até a integração", isRunningItem(conf, agora), true);
    console.log("✓ confirmacao-integracao-leve");
  } catch (err) {
    console.error(`✗ confirmacao-integracao-leve: ${err.message}`);
    failed++;
  }

  // Em andamento ≠ atrasada (07/10): a atividade das 9h às 9h01 está sendo
  // cumprida. Call/integração têm a duração (1h), consulta a dela, toque e
  // confirmação 30 min — a confirmação nunca além do horário da call.
  try {
    const { isLateItem, isRunningItem } = await server.ssrLoadModule("/src/screens/today.jsx");
    const eq = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    const M = 60000, t = Date.parse("2026-10-07T12:00:00Z");
    const call = { due: { t, type: "call" } };
    eq("call 1 min depois não está atrasada", isLateItem(call, t + M), false);
    eq("call 1 min depois está em andamento", isRunningItem(call, t + M), true);
    eq("call atrasa ao fim da 1h", isLateItem(call, t + 60 * M), true);
    const toque = { due: { t, type: "toque" } };
    eq("toque com 29 min ainda no prazo", isLateItem(toque, t + 29 * M), false);
    eq("toque atrasa aos 30 min", isLateItem(toque, t + 30 * M), true);
    const conf10 = { due: { t, type: "confirm" }, confirm: true, l: { callAt: new Date(t + 10 * M).toISOString() } };
    eq("confirmação de 10 min no prazo antes da call", isLateItem(conf10, t + 9 * M), false);
    eq("confirmação de 10 min atrasa quando a call começa", isLateItem(conf10, t + 10 * M), true);
    const consulta = { consulta: { durationMin: 90 }, due: { t, type: "consulta" } };
    eq("consulta de 90 min em andamento aos 80", isLateItem(consulta, t + 80 * M), false);
    eq("feita nunca atrasa", isLateItem({ ...toque, done: true }, t + 300 * M), false);
    eq("antes da hora não está em andamento", isRunningItem(call, t - M), false);
    // A tarefa de confirmação vence antes da call (2h, 1h, 10 min): o verbo
    // diz a hora da call, senão "13:00 · atrasada" parece horário errado.
    const { actionVerb } = await server.ssrLoadModule("/src/screens/today.jsx");
    const callL = { callAt: "2026-10-07T15:00", integrationAt: "2026-10-07T16:30" };
    const verbo = (extra) => actionVerb({ l: callL, confirm: true, due: { t, type: "confirm" }, ...extra });
    eq("confirmação 2h cita a call", verbo({ confirmWindow: "2h" }), "confirmar a call das 15:00");
    eq("positivar cita a call", verbo({ confirmWindow: "10min" }), "positivar a confirmação · call das 15:00");
    eq("ligar cita a call", verbo({ confirmWindow: "ligar" }), "ligar pro cliente (sem positiva) · call das 15:00");
    eq("integração cita o horário dela", verbo({ confirmWindow: "2h", confirmKind: "integracao" }), "confirmar a integração das 16:30");
    eq("sem horário, só o verbo", actionVerb({ l: {}, confirm: true, confirmWindow: "2h" }), "confirmar a call");
    console.log("✓ em-andamento-nao-e-atraso");
  } catch (err) {
    console.error(`✗ em-andamento-nao-e-atraso: ${err.message}`);
    failed++;
  }

  // Link de convite do integrador (07/10): escolhido o integrador, o gate da
  // Integração mostra a agenda dele pra mandar ao cliente; sem link cadastrado,
  // diz onde cadastrar em vez de sumir.
  const savedUsers = window.SEED.USERS;
  try {
    const { BookingLinkActions } = await server.ssrLoadModule("/src/components/booking-link.jsx");
    const { bookingInviteText, meetingInviteText } = await server.ssrLoadModule("/src/lib/wa-copy.js");
    const link = "https://calendar.app.google/YfS45BGrP3Nb9aA88";
    window.SEED.USERS = [{ id: "eryk", name: "Eryk", roles: ["integrator"], bookingUrl: link }, { id: "vitor", name: "Vitor", roles: ["integrator"] }];
    const lead = { id: "l1", name: "Ana Prado", phone: "11999990000" };
    const html = renderToString(React.createElement(BookingLinkActions, { lead, userId: "eryk" }));
    if (!html.includes(`href="${link}"`)) throw new Error("o botão de abrir não aponta pra agenda do integrador");
    // Na mensagem vai o link curto do cockpit (preview em português), não o do Google.
    const waHref = decodeURIComponent((html.match(/href="(https:\/\/wa\.me\/[^"]+)"/) || [])[1] || "").replace(/&amp;/g, "&");
    if (!waHref.includes("/a/eryk?t=integracao&l=l1") || waHref.includes("calendar.app.google")) throw new Error(`mensagem do WhatsApp sem o link curto do cockpit (com o card): ${waHref}`);
    // Conflito operador × cliente: a grade soma o ocupado do Google ao do
    // cockpit, diz de onde vem o bloqueio e sabe quando o link está pendente.
    const T = await server.ssrLoadModule("/src/screens/today.jsx");
    const cockpitBusy = { has: (k) => k === "a", info: () => ({ kind: "call" }) };
    const juntos = T.withGoogleBusy(cockpitBusy, { keys: new Set(["b"]), connected: true });
    if (!juntos.has("a") || !juntos.has("b") || juntos.has("c")) throw new Error("grade não somou cockpit + Google");
    if (juntos.info("b")?.reason !== "ocupado na agenda do Google" || juntos.info("a")?.kind !== "call") throw new Error("tooltip do bloqueio errado");
    if (T.withGoogleBusy(cockpitBusy, { keys: new Set(), connected: false }) !== cockpitBusy) throw new Error("sem Google, a grade é a do cockpit");
    if (!T.googleBusyNote({ connected: false }, "Vitor").includes("só o que está no cockpit")) throw new Error("aviso de sem Google");
    // A integração dura 1h: 09:30 trava quando as 10:00 estão ocupadas (mesma régua do salvar).
    const hora = T.hourLong({ has: (k) => k === "2026-10-08-10-00" || k === "2026-10-08-23-30" });
    if (!hora.has("2026-10-08-09-30") || !hora.has("2026-10-08-10-00") || hora.has("2026-10-08-09-00") || hora.has("2026-10-08-10-30")) throw new Error("régua de 1h da integração na grade");
    if (!hora.has("2026-10-08-23-00") || hora.info("2026-10-08-09-30")?.reason !== "a integração dura 1h e esbarra no horário seguinte") throw new Error("virada de dia / motivo da régua de 1h");
    if (!T.googleBusyNote({ connected: true }, "Eryk").includes("agenda do Google de Eryk")) throw new Error("aviso com Google");
    const agora = Date.parse("2026-10-07T15:00:00Z");
    const enviado = { integrationLinkSentAt: "2026-10-07T13:00:00Z", integrationLinkUser: "eryk" };
    if (!T.bookingLinkPending(enviado, "eryk", agora)) throw new Error("link enviado há 2h devia estar pendente");
    if (T.bookingLinkPending(enviado, "vitor", agora)) throw new Error("link de outro integrador não pende pra este");
    if (T.bookingLinkPending({ ...enviado, integrationAt: "2026-10-09T10:00" }, "eryk", agora)) throw new Error("com integração marcada não está mais pendente");
    if (T.bookingLinkPending({ ...enviado, integrationLinkSentAt: "2026-09-20T10:00:00Z" }, "eryk", agora)) throw new Error("link de 17 dias atrás não pende");
    const { sentAgo } = await server.ssrLoadModule("/src/components/booking-link.jsx");
    if (sentAgo("2026-10-07T13:00:00Z", agora) !== "há 2h" || sentAgo("2026-10-07T14:55:00Z", agora) !== "há 5 min") throw new Error("tempo desde o envio");
    // Ligar à mão a marcação sem card: só cards em Integração/Pós-venda de quem
    // recebeu (ou sem integrador), os "aguardando marcar" primeiro, com busca.
    const { bookingCandidates } = await server.ssrLoadModule("/src/components/booking-link.jsx");
    const saasList = [{ id: "lv", funnel: [{ stage: "Integração", kind: "integracao" }, { stage: "Call", kind: "call" }] }];
    const cands = bookingCandidates([
      { id: "z", saas: "lv", name: "Zeca", stage: "Integração", integrator: "eryk" },
      { id: "a", saas: "lv", name: "Ana", stage: "Integração", integrator: "eryk", integrationAt: "2026-10-20T10:00" },
      { id: "m", saas: "lv", name: "Mara", stage: "Integração", integrator: "eryk", integrationLinkSentAt: "2026-10-07T13:00:00Z" },
      { id: "s", saas: "lv", name: "Sem dono", stage: "Integração" },
      { id: "v", saas: "lv", name: "Do Vitor", stage: "Integração", integrator: "vitor" },
      { id: "c", saas: "lv", name: "Na call", stage: "Call", integrator: "eryk" },
    ], saasList, "eryk", "", agora).map((r) => r.l.id);
    if (cands.join(",") !== "m,s,z,a") throw new Error(`cards pra ligar a marcação: ${cands.join(",")}`);
    if (bookingCandidates([{ id: "z", saas: "lv", name: "Zeca", company: "Padaria", stage: "Integração" }], saasList, "eryk", "pada", agora).length !== 1) throw new Error("busca na janela de ligar");
    if (!html.includes("https://wa.me/5511999990000?text=")) throw new Error("sem o envio pelo WhatsApp do lead");
    const convite = bookingInviteText(lead, "Eryk", link);
    if (!convite.startsWith("Olá, Ana!") || !convite.includes("agenda de Eryk") || !convite.includes(`\n📅 ${link}\n`)) throw new Error(`convite da agenda mal formatado:\n${convite}`);
    // Convite da call/integração formatado como o do Google: dia e hora de
    // Brasília (45 min), o link em linha própria; sem horário, só o link.
    const meet = "https://meet.google.com/xew-pfhv-huu";
    const integ = meetingInviteText({ ...lead, saas: "leverads", integrationCallUrl: meet, integrationAt: "2026-10-07T12:00" }, "integracao");
    for (const parte of ["Olá, Ana!", "Sua integração com a ", "📅 Quarta-feira, 7 de outubro", "🕐 12:00 às 12:45 (horário de Brasília)", `🎥 Link da videochamada: ${meet}`]) {
      if (!integ.includes(parte)) throw new Error(`convite da integração sem "${parte}":\n${integ}`);
    }
    const isoUtc = meetingInviteText({ ...lead, callUrl: meet, callAt: "2026-10-07T15:00:00.000Z" }, "call");
    if (!isoUtc.includes("🕐 12:00 às 12:45")) throw new Error(`horário em ISO UTC precisa sair em Brasília:\n${isoUtc}`);
    const semHora = meetingInviteText({ ...lead, callUrl: meet }, "call");
    if (semHora.includes("📅") || !semHora.includes(meet)) throw new Error("call sem horário vai só com o link");
    if (meetingInviteText({ ...lead }, "call") !== "") throw new Error("sem sala não há convite");
    const semLink = renderToString(React.createElement(BookingLinkActions, { lead, userId: "vitor" }));
    if (!semLink.includes("ainda não cadastrou")) throw new Error("integrador sem link precisa dizer onde cadastrar");
    if (renderToString(React.createElement(BookingLinkActions, { lead, userId: "" })) !== "") throw new Error("sem integrador não mostra nada");
    console.log("✓ link-de-convite-e-convite-formatado");
  } catch (err) {
    console.error(`✗ link-de-convite-e-convite-formatado: ${err.message}`);
    failed++;
  } finally { window.SEED.USERS = savedUsers; }

  // Reunião com o cliente pela ficha (22/10/2026): o tipo é explícito
  // (integração aberta, acompanhamento aberto ou um de CS novo), o responsável
  // vem do registro, e o link da agenda leva o cliente (?c=), não o lead.
  try {
    window.SEED.USERS = [{ id: "eryk", name: "Eryk" }, { id: "cs", name: "Carla" }];
    const { meetingTypeOptions } = await server.ssrLoadModule("/src/components/customer-meeting.jsx");
    const { bookingShareUrl } = await server.ssrLoadModule("/src/components/booking-link.jsx");
    const customer = { id: "c1", owner: "cs", saas: "leverads" };
    const ops = meetingTypeOptions({
      customer,
      onboardings: [{ id: "ob1", kind: "implantacao", stage: "kickoff", integrator: "eryk" }, { id: "ob0", stage: "concluida" }],
      followups: [{ id: "fu1", kind: "qbr", status: "aberto", owner: "cs" }, { id: "fu0", kind: "check_in", status: "feito" }],
    });
    if (ops.map((o) => o.value).join(",") !== "onboardings:ob1,cs_followups:fu1,new:check_in,new:qbr,new:renovacao,new:risco") throw new Error(`tipos: ${ops.map((o) => o.value).join(",")}`);
    if (ops[0].label !== "Integração · implantação" || ops[0].responsible !== "eryk" || ops[0].group !== "Integração aberta") throw new Error("integração aberta com quem integra");
    if (ops[1].label !== "QBR (aberto)" || ops[2].label !== "Check-in (novo)" || ops[2].responsible !== "cs") throw new Error("acompanhamentos com o dono de CS");
    if (JSON.stringify(ops[2].host) !== '{"kind":"check_in"}' || JSON.stringify(ops[0].host) !== '{"collection":"onboardings","id":"ob1"}') throw new Error("host que vai pro servidor");
    if (meetingTypeOptions({ customer })[0].value !== "new:check_in") throw new Error("sem nada aberto, o padrão é check-in novo (a regra de antes)");
    const url = bookingShareUrl("eryk", "leverads", "reuniao", "", "c1");
    if (!url.endsWith("/a/eryk?s=leverads&t=reuniao&c=c1")) throw new Error(`link curto da ficha: ${url}`);
    if (!bookingShareUrl("eryk", "leverads", "integracao", "l1", "c1").endsWith("&l=l1")) throw new Error("com lead, vale o lead");
    console.log("✓ reuniao-da-ficha-tipo-e-link");
  } catch (err) {
    console.error(`✗ reuniao-da-ficha-tipo-e-link: ${err.message}`);
    failed++;
  } finally { window.SEED.USERS = savedUsers; }

  // Cadência de 7 dias por coluna (Dia 2…Dia 7, #881): cada dia tem roteiro
  // próprio, linha em Scripts/Próximos passos, e o Depois da ação oferece
  // "Qualificando" (ele respondeu). Com as colunas, o Retomar do Novo lead não
  // promete mais Qualificando; sem elas, o comportamento antigo continua.
  try {
    const { scriptKeyFor, SCRIPT_CATALOG, catalogStageRow } = await server.ssrLoadModule("/src/lib/scripts.js");
    const { destinationsFor } = await server.ssrLoadModule("/src/screens/today.jsx");
    const { nextKindsFor } = await server.ssrLoadModule("/src/lib/funnel.js");
    const dias = [2, 3, 4, 5, 6, 7].map((n) => ({ stage: `Dia ${n}`, kind: "contato" }));
    const funnel = [
      { stage: "Novo lead", kind: "novo" }, ...dias,
      { stage: "Qualificando", kind: "qualificacao" }, { stage: "Call agendada", kind: "call" }, { stage: "Follow-up", kind: "followup" },
      { stage: "Ganho", kind: "ganho" }, { stage: "Desqualificado", kind: "desqualificado" }, { stage: "Nutrição", kind: "contato" },
    ];
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    eq("Dia 3 usa o roteiro do dia", scriptKeyFor({ funnel }, { stage: "Dia 3" }), "dia3");
    eq("Dia 7 usa o roteiro do dia", scriptKeyFor({ funnel }, { stage: "Dia 7" }), "dia7");
    eq("Novo lead segue o 1º ato", scriptKeyFor({ funnel }, { stage: "Novo lead" }), "novo");
    eq("Nutrição não é dia", scriptKeyFor({ funnel }, { stage: "Nutrição", stageAttempts: 0 }), "nutricao1");
    const rows = SCRIPT_CATALOG.filter((c) => c.stageMatch === "dia").map((c) => catalogStageRow({ funnel }, c)?.stage);
    eq("catálogo casa cada dia com a coluna", rows, ["Dia 2", "Dia 3", "Dia 4", "Dia 5", "Dia 6", "Dia 7"]);
    eq("sem colunas de dia, as linhas somem", SCRIPT_CATALOG.filter((c) => c.stageMatch === "dia").map((c) => catalogStageRow({ funnel: funnel.filter((f) => !/^Dia/.test(f.stage)) }, c)), [null, null, null, null, null, null]);
    const names = (cfg, lead) => destinationsFor(cfg, lead).map((d) => (d.retry ? (d.promote ? "retry→" + d.stage : "retry") : d.stage));
    eq("Dia 3: Qualificando (respondeu) entra nos destinos", names({ funnel }, { id: "l1", stage: "Dia 3" }), ["retry", "Qualificando", "Call agendada", "Nutrição", "Desqualificado"]);
    eq("Novo lead com colunas: Retomar não promove", names({ funnel }, { id: "l1", stage: "Novo lead" }), ["retry", "Qualificando", "Call agendada", "Nutrição", "Desqualificado"]);
    const semDias = { funnel: funnel.filter((f) => !/^Dia/.test(f.stage)) };
    eq("sem colunas: Retomar do Novo lead promove pra Qualificando", names(semDias, { id: "l1", stage: "Novo lead" }), ["retry→Qualificando", "Call agendada", "Desqualificado"]);
    eq("override por roteiro continua ganhando", nextKindsFor({ funnel, nextSteps: { dia4: ["desqualificado"] } }, "dia4", "contato"), ["desqualificado"]);
    console.log("✓ cadencia-dias");
  } catch (err) {
    console.error(`✗ cadencia-dias: ${err.message}`);
    failed++;
  }

  // Contrato preenchido (lib/contracts.js): é o papel que vai pra assinatura e o
  // MESMO snapshot reimpresso na ficha do cliente, então a montagem do HTML vale
  // teste. Valor digitado entra ESCAPADO (contrato não executa HTML de campo) e
  // campo vazio vira linha em branco, pra continuar imprimível pra preencher à mão.
  try {
    const { fullHtml, fieldsOf } = await server.ssrLoadModule("/src/lib/contracts.js");
    const modelo = { name: "Consultoria", body: "<p>{{razao_social}} · CNPJ {{cnpj_cpf}}</p>" };
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    eq("campos saem dos tokens do corpo", fieldsOf(modelo).map((f) => f.key), ["razao_social", "cnpj_cpf"]);
    const html = fullHtml(modelo, { razao_social: "Loja <b>do</b> João" });
    if (!html.includes("Loja &lt;b&gt;do&lt;/b&gt; João")) throw new Error("valor digitado não foi escapado");
    if (!/CNPJ _{6,}/.test(html)) throw new Error("campo vazio devia sair como linha em branco");
    console.log("✓ contratos-preenchimento");
  } catch (err) {
    console.error(`✗ contratos-preenchimento: ${err.message}`);
    failed++;
  }

  // Valor do contrato com unidade (ficha do cliente): o banco guarda o ANUAL,
  // mas quem vende assinatura recorrente digita a MENSALIDADE. A unidade tem que
  // abrir certa por tipo de contrato, e os dois números têm que aparecer na tela
  // — foi digitar 699/mês num campo "Valor/ano" que deixou um cliente com ARR
  // 12x menor que o real (27/08/2026).
  try {
    const { ValorContrato } = await server.ssrLoadModule("/src/screens/customers.jsx");
    const render = (customer) => renderToString(wrap(React.createElement(ValorContrato, { customer, onPatch() {}, inputSt: {} })));

    const recorrente = render({ arr: 8388, paymentMethod: "cartao_recorrente", plan: "Anual" });
    if (!recorrente.includes('value="699"')) throw new Error("recorrente devia abrir com a MENSALIDADE no campo");
    if (!recorrente.includes("699/mês") || !recorrente.includes("8.388/ano")) throw new Error("faltou mostrar os dois valores");

    const anual = render({ arr: 7188, paymentMethod: "pix", plan: "Anual" });
    if (!anual.includes('value="7188"')) throw new Error("contrato à vista devia abrir com o valor do ANO no campo");
    if (!anual.includes("599/mês")) throw new Error("faltou o equivalente mensal");

    const vazio = render({ arr: 0, plan: "" });
    if (!vazio.includes("sem valor registrado")) throw new Error("cliente sem valor devia dizer isso");
    console.log("✓ valor-contrato-mes-ano");
  } catch (err) {
    console.error(`✗ valor-contrato-mes-ano: ${err.message}`);
    failed++;
  }

  // Filtro de período: as datas são a régua de TODA a Visão geral, então a conta
  // vale um teste de verdade e não só um render. Data fixa (quarta, 22/07/2026).
  try {
    const { periodWindow, PRESETS } = await server.ssrLoadModule("/src/components/period-picker.jsx");
    const now = new Date("2026-07-22T15:00:00");
    const w = (k, c = null) => periodWindow(k, c, now);
    const eq = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    // Período de CALENDÁRIO corre até hoje; o fechado (passado) vai até o fim.
    eq("este mês", [w("month").since, w("month").until], ["2026-07-01", "2026-07-22"]);
    eq("mês passado", [w("lastMonth").since, w("lastMonth").until], ["2026-06-01", "2026-06-30"]);
    eq("esta semana", [w("week").since, w("week").until], ["2026-07-20", "2026-07-22"]); // segunda
    eq("semana passada", [w("lastWeek").since, w("lastWeek").until], ["2026-07-13", "2026-07-19"]);
    eq("hoje", [w("today").since, w("today").until], ["2026-07-22", "2026-07-22"]);
    eq("ontem", [w("yesterday").since, w("yesterday").until], ["2026-07-21", "2026-07-21"]);
    eq("7 dias", [w("7d").since, w("7d").until], ["2026-07-16", "2026-07-22"]);
    // Só dias ÚTEIS (as metas absolutas se distribuem neles): 01→22/07 = 16.
    eq("úteis do mês", w("month").businessDays, 16);
    // Janela anterior = MESMA duração colada antes (base das comparações).
    eq("anterior do mês", [w("month").days, w("month").prevSince, w("month").prevUntil], [22, "2026-06-09", "2026-06-30"]);
    const c = w("custom", { since: "2026-07-01", until: "2026-07-31" });
    eq("personalizado", [c.days, c.label], [31, "01/07 a 31/07"]);
    // Preferência antiga salva no localStorage não pode quebrar a tela.
    eq("chave desconhecida", w("15d").since, w("30d").since);
    if (!PRESETS.some((p) => p.key === "month")) throw new Error('falta o atalho "Este mês"');
    console.log("✓ periodo");
  } catch (err) {
    console.error(`✗ periodo: ${err.message}`);
    failed++;
  }
  // Placar do dia (Meu dia): o denominador é a META DIÁRIA da pessoa, não o
  // tamanho da fila. Meta mensal ÷ dias úteis (21,75), e valor e alvo sempre da
  // mesma fonte — cruzar realizado do servidor com alvo de fila é o bug que
  // fazia "1 / 9" parecer meta.
  try {
    const { dayScoreOf } = await server.ssrLoadModule("/src/screens/today.jsx");
    const check = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    const local = { contacted: 1, contactedGoal: 9, calls: 0, callsGoal: 1 };
    // SDR mede o DIA. Terça, dia útil: 218 contatos/mês ÷ 21,75 = 10/dia; 44 calls = 2/dia.
    const row = { user: "sdr", contacted: 3, callsBooked: 1, goals: { contacts: { target: 218, period: "month" }, callsBooked: { target: 44, period: "month" } } };
    const s = dayScoreOf({ role: "sdr", row, today: "2026-08-25", local });
    check("título do SDR", s.title, "Placar do dia");
    check("origem", s.scope, "meta do dia");
    check("meta diária de contatos", s.lines[0].goal, 10);
    check("realizado vem do servidor junto com a meta", s.lines[0].value, 3);
    check("meta diária de calls", s.lines[1].goal, 2);
    check("calls agendadas hoje", s.lines[1].value, 1);
    check("rótulo de calls", s.lines[1].label, "Calls agendadas");
    // CLOSER mede o MÊS: contrato e receita não se repartem por dia útil sem
    // virar mentira (10/mês arredondaria pra "1 por dia").
    const closer = { user: "jonathan", won: 4, revenue: 52000, goals: { won: { target: 35 }, revenue: { target: 180000 } } };
    const c = dayScoreOf({ role: "closer", row: closer, today: "2026-08-25", local });
    check("título do closer", c.title, "Placar do mês");
    check("origem do closer", c.scope, "meta do mês");
    check("contratos no mês", c.lines[0].label, "Contratos");
    check("meta de contratos cheia", c.lines[0].goal, 35);
    check("contratos feitos", c.lines[0].value, 4);
    check("receita é dinheiro", c.lines[1].kind, "money");
    check("meta de receita cheia", c.lines[1].goal, 180000);
    check("receita feita", c.lines[1].value, 52000);
    // Meta por pessoa baixa (Vitor: 10/mês) continua sendo 10 no mês, nunca "1 por dia".
    const baixo = dayScoreOf({ role: "closer", row: { user: "v", won: 3, revenue: 9000, goals: { won: { target: 10 }, revenue: { target: 20000 } } }, today: "2026-08-25", local });
    check("meta baixa fica no mês", baixo.lines[0].goal, 10);
    // Sem meta configurada: tudo local, como era antes (nada regride).
    const semMeta = dayScoreOf({ role: "sdr", row: { user: "sdr", contacted: 3, callsBooked: 1, goals: {} }, today: "2026-08-25", local });
    check("sem meta cai na fila", semMeta.lines[0].goal, 9);
    check("sem meta usa o feito local", semMeta.lines[0].value, 1);
    check("sem meta, calls são as de hoje", semMeta.lines[1].label, "Calls de hoje");
    check("origem fila", semMeta.scope, "fila de hoje");
    check("closer sem meta cai na fila", dayScoreOf({ role: "closer", row: { user: "x", goals: {} }, today: "2026-08-25", local }).scope, "fila de hoje");
    check("sem linha no placar", dayScoreOf({ role: "sdr", row: null, today: "2026-08-25", local }).lines[0].goal, 9);
    // Fim de semana não cobra meta diária: domingo cai na régua local (o closer,
    // medido no mês, segue cobrando normalmente).
    check("domingo sem meta no SDR", dayScoreOf({ role: "sdr", row, today: "2026-08-23", local }).scope, "fila de hoje");
    check("domingo mantém o mês do closer", dayScoreOf({ role: "closer", row: closer, today: "2026-08-23", local }).scope, "meta do mês");
    console.log("✓ placar-do-dia");
  } catch (err) {
    console.error(`✗ placar-do-dia: ${err.message}`);
    failed++;
  }
  // Agenda ocupada: a consulta da mentoria (UniqueKids) tem que bloquear o slot
  // de call de venda de quem atende. É regra de negócio, não render — vale um
  // teste de verdade, e vale AQUI porque busyView lê window.SEED.
  try {
    const { busyView, callSlotKeys } = await server.ssrLoadModule("/src/screens/today.jsx");
    const saved = window.SEED.CONSULTATION_SLOTS;
    // 23/07/2026 14:00 LOCAL, 90 min → ocupa 14:00, 14:30 e 15:00.
    window.SEED.CONSULTATION_SLOTS = [{ user: "ana", at: "2026-07-23T14:00:00", minutes: 90 }];
    const busy = busyView(new Set(), "ana");
    const livre = busyView(new Set(), "leonardo");
    const conflita = (v, view) => callSlotKeys(v).some((k) => view.has(k));
    const check = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    check("14:00 ocupado", conflita("2026-07-23T14:00", busy), true);
    check("15:00 ocupado (duração de 90 min)", conflita("2026-07-23T15:00", busy), true);
    // call das 13:30 dura 1h e encosta nas 14:00 → conflita
    check("13:30 encosta na consulta", conflita("2026-07-23T13:30", busy), true);
    check("16:00 livre", conflita("2026-07-23T16:00", busy), false);
    check("outro dia livre", conflita("2026-07-24T14:00", busy), false);
    check("agenda de outra pessoa livre", conflita("2026-07-23T14:00", livre), false);
    // o motivo aparece pro SDR não procurar uma call que não existe
    const info = busy.info(callSlotKeys("2026-07-23T14:00")[0]);
    check("motivo", info && info.reason, "consulta da mentoria");
    window.SEED.CONSULTATION_SLOTS = saved;
    console.log("✓ agenda-consulta");
  } catch (err) {
    console.error(`✗ agenda-consulta: ${err.message}`);
    failed++;
  }
  // Item SEMANAL da agenda: o formulário deriva do campo DATA o rótulo e o
  // weekday que SALVA. Se a data cair no dia de hoje, abrir e salvar MOVE o
  // compromisso — foi o bug que jogou "toda quarta" na quinta.
  try {
    const { formDateFor } = await server.ssrLoadModule("/src/screens/agenda.jsx");
    const qua = new Date("2026-07-22T10:00:00"); // quarta
    const wd = (ymd) => new Date(`${ymd}T12:00:00`).getDay();
    const check = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    // Semanal de QUINTA aberto numa QUARTA: a referência é quinta, não hoje.
    check("semanal segue o weekday gravado", wd(formDateFor({ block: { recur: "weekly", weekday: 4 } }, qua)), 4);
    check("domingo não vira segunda", wd(formDateFor({ block: { recur: "weekly", weekday: 0 } }, qua)), 0);
    // Clicar num slot da grade manda a data do slot e ela vence.
    check("slot clicado vence", formDateFor({ date: "2026-07-29", fromHour: 14 }, qua), "2026-07-29");
    // Pontual usa a data dele; item novo cai em hoje.
    check("pontual usa a data do item", formDateFor({ block: { recur: "once", date: "2026-08-03" } }, qua), "2026-08-03");
    check("item novo cai em hoje", formDateFor({}, qua), "2026-07-22");
    console.log("✓ agenda-semanal");
  } catch (err) {
    console.error(`✗ agenda-semanal: ${err.message}`);
    failed++;
  }
  // Bônus da remuneração: DEGRAU, não rampa (Leo, 19/08). A banda só paga
  // quando é BATIDA — 110% da meta leva o bônus de 100% inteiro, sem nada de
  // proporcional rumo ao de 120%. É a conta que vira salário, então vale teste:
  // valores do closer nível 1 (600/1000/1500/2000).
  try {
    const { legBonus, bandOf, teamBonusFor } = await server.ssrLoadModule("/src/screens/remuneracao.jsx");
    const B = (att) => legBonus(att, 600, 1000, 1500, 2000);
    const eq = (name, got, want) => { if (got !== want) throw new Error(`${name}: ${got} ≠ ${want}`); };
    eq("abaixo de 80% zera", B(0.79), 0);
    eq("80% cravado paga a 1ª banda", B(0.8), 600);
    eq("99% ainda é a banda de 80", B(0.99), 600);
    eq("100% paga a banda de 100", B(1), 1000);
    eq("110% NÃO é proporcional: paga a banda de 100", B(1.1), 1000);
    eq("119% ainda é a banda de 100", B(1.19), 1000);
    eq("120% paga a banda de 120", B(1.2), 1500);
    eq("140% paga a banda de 140", B(1.4), 2000);
    eq("150% é degrau pela metade: segue em 140", B(1.5), 2000);
    eq("160% abre o 1º degrau da escada", B(1.6), 2600);
    eq("180% soma o degrau seguinte", B(1.8), 3300);
    eq("200% segue sem teto", B(2), 4100);
    // att vem de divisão: bater a meta na régua não pode cair pra banda de baixo.
    eq("22/20 = 110% pela banda de 100", B(22 / 20), 1000);
    eq("meta cravada não escorrega", B(120000 / 120000), 1000);
    eq("24/20 = 120% cravado", B(24 / 20), 1500);
    // Plano salvo antes da coluna 140% (b140 indefinido) herda a extrapolação.
    eq("sem b140 o topo é extrapolado", legBonus(1.4, 600, 1000, 1500, undefined), 2000);
    eq("banda alcançada em 110%", bandOf(1.1), 100);
    eq("banda alcançada em 160%", bandOf(1.6), 160);
    eq("sem banda abaixo de 80%", bandOf(0.79), null);
    // Bônus de time (parcela coletiva): valor fixo por cargo e nível.
    const T = { sdr: [300, 400, 500], closer: [400, 600, 800], cs: [300, 400, 500], social: 200 };
    eq("bônus de time do closer pleno", teamBonusFor(T, "closer", 2), 600);
    eq("integrator cai na trilha do CS", teamBonusFor(T, "integrator", 3), 500);
    eq("mídia social tem valor único", teamBonusFor(T, "social", 2), 200);
    console.log("✓ remuneracao-degrau");
  } catch (err) {
    console.error(`✗ remuneracao-degrau: ${err.message}`);
    failed++;
  }

  // Tela Remuneração: as regras da casa e o card de trilha (tabela de níveis +
  // simulador). A tela só sai da "Área da gestão" pra quem tem a etiqueta admin,
  // e os planos chegam por efeito (não roda no SSR) — por isso o card vai
  // renderizado à parte, com um plano na mão.
  try {
    const savedGet = globalThis.localStorage.getItem;
    globalThis.localStorage.getItem = (k) =>
      (k === "cockpit_user" ? JSON.stringify({ id: "leonardo", name: "Leonardo", roles: ["closer", "admin"], screens: [] }) : null);
    const { RemuneracaoScreen, RoleCard } = await server.ssrLoadModule("/src/screens/remuneracao.jsx");
    const tela = renderToString(wrap(React.createElement(RemuneracaoScreen, {})));
    globalThis.localStorage.getItem = savedGet;
    const plano = { levels: [{ n: 1, fixed: 3000, fixedPj: 4200, metaContracts: 20, metaRevenue: 90000, b80: 600, b100: 1000, b120: 1500, b140: 2000 }], notes: "" };
    const card = renderToString(wrap(React.createElement(RoleCard, { role: "closer", saved: plano, onSave() {} })));
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    has("regras", tela, "A banda só paga quando é batida");
    has("card", card, "Closer · Executivo de Contas");
    has("card", card, "Bônus 140%");
    // O simulador diz qual DEGRAU caiu, pra ninguém esperar valor proporcional.
    has("simulador", card, "(banda 100%)");
    has("regras", tela, "Bônus de time");
    has("simulador", card, "mês fechou com bônus de time");
    const { TeamBonusCard } = await server.ssrLoadModule("/src/screens/remuneracao.jsx");
    if (TeamBonusCard) {
      const timeCard = renderToString(wrap(React.createElement(TeamBonusCard, {
        saved: { products: ["leverads"], sdr: [300, 400, 500], closer: [400, 600, 800], cs: [300, 400, 500], social: 200 },
        onSave() {},
      })));
      has("bônus de time", timeCard, "Bônus de time");
      has("bônus de time", timeCard, "valor único (a vaga não tem nível)");
    }
    console.log("✓ remuneracao");
  } catch (err) {
    console.error(`✗ remuneracao: ${err.message}`);
    failed++;
  }
  // ── Clientes: os estados do redesign de 12/09 ───────────────────────────
  // A ficha virou quatro abas e o billing ganhou faixa de estado; as duas
  // coisas dependem de dado que chega por efeito, então vão renderizadas à
  // parte, com payload na mão.
  try {
    const C = await server.ssrLoadModule("/src/screens/customers.jsx");
    const S = await server.ssrLoadModule("/src/screens/subscriptions.jsx");
    const A = await server.ssrLoadModule("/src/screens/customers-analysis.jsx");
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const cliente = window.SEED.CUSTOMERS[0];
    const nowIso2 = new Date().toISOString();

    // A ficha abre por OPERAÇÃO do card do cliente (as abas antigas saíram em
    // 20/10/2026): cobranças mostra o cabeçalho da operação e o dinheiro.
    const ficha = R(React.createElement(C.CustomerModal, {
      operation: "money",
      customer: cliente, lead: window.SEED.LEADS[0], product: window.SEED.SAAS[0],
      subs: [], invoices: [], planLabel: () => "Pro", lastContact: () => "hoje",
      leverOrg: null, onComplete() {}, onPatch() {}, onClose() {}, onNewReferral() {},
    }));
    has("ficha", ficha, "Gerenciar cobranças");
    has("ficha", ficha, "Cliente Teste");
    for (const morta of ["Indicações</", "Resumo</"]) if (ficha.includes(morta)) throw new Error(`ficha ainda renderiza a aba antiga ${morta}`);

    // Cliente sem lead e sem assinatura: a ficha ainda monta.
    const semLead = R(React.createElement(C.CustomerModal, {
      operation: "history",
      customer: { id: "c9", saas: "leverads", name: "Sem Lead", arr: 0 }, lead: null, product: window.SEED.SAAS[0],
      subs: [], invoices: [], planLabel: () => "", lastContact: () => "—",
      leverOrg: null, onComplete() {}, onPatch() {}, onClose() {}, onNewReferral() {},
    }));
    has("ficha sem lead", semLead, "Sem Lead");

    // A faixa de estado do billing: números do que importa, e inadimplente
    // conta PESSOA (duas faturas vencidas do mesmo cliente = 1).
    const billing = R(React.createElement(S.BillingState, {
      subs: [
        { id: "s1", customer: "c1", status: "active", price: 1000, cycle: "monthly", periodEnd: new Date(Date.now() + 3 * 864e5).toISOString() },
        { id: "s2", customer: "c2", status: "past_due", price: 500, cycle: "monthly", periodEnd: nowIso2 },
      ],
      invoices: [
        { id: "i1", customer: "c2", status: "open", amount: 500, dueDate: new Date(Date.now() - 5 * 864e5).toISOString() },
        { id: "i2", customer: "c2", status: "open", amount: 500, dueDate: new Date(Date.now() - 35 * 864e5).toISOString() },
        { id: "i3", customer: "c1", status: "paid", amount: 1000, dueDate: nowIso2 },
      ],
      preapprovals: [], mpUnlinked: 0, sync: null, mpConfigured: false,
    }));
    has("billing", billing, "MRR das ativas");
    has("billing", billing, "Vencem em 7 dias");
    has("billing", billing, "Faturas vencidas");
    if (!/Inadimplentes[\s\S]{0,240}>1</.test(billing)) throw new Error("inadimplente deveria contar PESSOA (1), não fatura (2)");

    // Contratado anualizado e caixa confirmado têm bases distintas.
    const analise = R(React.createElement(A.CustomersAnalysis, {
      customers: window.SEED.CUSTOMERS, subs: [], invoices: [], isKids: false,
      gradeDist: { counts: { A: 2, C: 1 }, sem: 1 }, nivelLegend: null,
    }));
    has("análise", analise, "Dinheiro do período");
    has("análise", analise, "recebido");
    has("análise", analise, "Churn");
    has("análise", analise, "Ticket médio");
    has("análise", analise, "contratado anualizado");
    has("análise", analise, "recebido no período");
    has("análise", analise, "carregando recebimentos");
    if (analise.includes("os dois somam o contratado") || analise.includes("renovações a vencer no ano")) throw new Error("análise ainda apresenta caixa como parte do ARR");
    const caixa = R(React.createElement(A.CustomerCashValues, { cash: { received: 25450, receivable: 900 } }));
    has("caixa confirmado", caixa, window.fmt.money(25450));
    has("caixa confirmado", caixa, "pagamentos confirmados");
    const caixaVazio = R(React.createElement(A.CustomerCashValues, { cash: { received: 0, receivable: 0 } }));
    has("caixa vazio", caixaVazio, window.fmt.money(0));
    const caixaErro = R(React.createElement(A.CustomerCashValues, { error: true, onRetry() {} }));
    has("caixa erro", caixaErro, "Tentar novamente");
    if (caixaErro.includes(window.fmt.money(0))) throw new Error("falha de caixa foi exibida como zero");

    // Base vazia: a tela oferece o cadastro em vez de uma tabela oca.
    const vazia = (() => {
      const antes = window.SEED.CUSTOMERS;
      window.SEED.CUSTOMERS = [];
      try { return R(React.createElement(C.CustomersScreen, {})); }
      finally { window.SEED.CUSTOMERS = antes; }
    })();
    // SSR não executa a leitura financeira; vazio confirmado é coberto no navegador.
    has("base aguardando leitura", vazia, "Carregando clientes…");
    console.log("✓ clientes-estados");
  } catch (err) {
    console.error(`✗ clientes-estados: ${err.message}`);
    failed++;
  }

  // ── Tickets › Clientes: histórico de suporte da empresa (27/10/2026) ─────
  // A aba lista os clientes do produto com ticket vinculado e abre o histórico
  // da empresa. O fetch (GET /api/tickets/by-customer/:id) não roda no SSR:
  // o modal monta com `initial`.
  try {
    const S = await server.ssrLoadModule("/src/components/customer-tickets.jsx");
    const V = await server.ssrLoadModule("/src/screens/tickets/customers-view.jsx");
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const cliente = window.SEED.CUSTOMERS[0];
    const h = (n) => new Date(Date.now() - n * 3_600_000).toISOString();
    const tk = (id, number, extra) => ({ id, number, saas: "leverads", subject: `Pedido ${number}`, status: "resolved", priority: "normal", category: "Dúvida", channel: "whatsapp", customerId: cliente.id, createdAt: h(number), updatedAt: h(number), sla: {}, linear: null, hermes: null, messageCount: 0, ...extra });
    const data = {
      customer: { id: cliente.id, name: cliente.name, saas: "leverads" },
      companies: [{ id: cliente.id, name: cliente.name, saas: "leverads" }, { id: "c1-price", name: cliente.name, saas: "leverprice" }],
      summary: { total: 6, open: 2, resolved: 4, avgResolutionHours: 30.5, lastAt: h(1), byProduct: { leverads: 5, leverprice: 1 }, byChannel: { whatsapp: 4, portal: 2 },
        byCategory: [{ category: "Código · Bug", count: 3 }, { category: "Dúvida", count: 3 }], hermes: 1, breached: 1 },
      tickets: [
        tk("s1", 1, { subject: "Cópia parou no meio", status: "open", category: "Código · Bug", linear: { identifier: "LEV-1012", url: "https://linear.app/x/issue/LEV-1012" }, hermes: { labeled: true, active: true, holding: true, needsHuman: true, phase: "validar", version: 1 } }),
        tk("s2", 2, { saas: "leverprice", subject: "Margem mínima", status: "pending_customer", channel: "portal" }),
        tk("s3", 3, { category: "Código · Bug", sla: { breached: { resolution: true } } }),
        tk("s4", 4), tk("s5", 5, { channel: "portal" }), tk("s6", 6),
      ],
    };
    const saasAntes = window.SEED.SAAS;
    window.SEED.SAAS = [...saasAntes, { id: "leverprice", name: "Lever Price", funnel: [], leadQuestions: [] }];
    try {
      // Aba Clientes: uma linha por cliente com ticket vinculado; os sem vínculo viram aviso.
      const fila = [...data.tickets.filter((t) => t.saas === "leverads"), tk("s9", 9, { customerId: "" })];
      const { rows, unlinked } = V.customerRows(fila, window.SEED.CUSTOMERS);
      if (rows.length !== 1 || rows[0].open !== 1 || rows[0].total !== 5 || rows[0].breached !== 1 || rows[0].hermes !== 1 || unlinked !== 1) throw new Error(`customerRows fora: ${JSON.stringify({ n: rows.length, ...rows[0], tickets: undefined, customer: undefined, unlinked })}`);
      const aba = R(React.createElement(V.TicketsCustomers, { tickets: fila, now: Date.now(), openCustomer: "", onOpenCustomer() {}, onCloseCustomer() {} }));
      for (const t of ["Cliente", "Em aberto", "SLA estourado", "Último pedido", "Do que mais pedem", cliente.name, "Cópia parou no meio", "1 com o Hermes", "1 ticket ainda não tem cliente vinculado"]) has("aba clientes", aba, t);
      has("aba clientes vazia", R(React.createElement(V.TicketsCustomers, { tickets: [tk("x", 1, { customerId: "" })], now: Date.now(), onOpenCustomer() {}, onCloseCustomer() {} })), "Nenhum ticket vinculado a cliente ainda.");
      const aberta = R(React.createElement(V.TicketsCustomers, { tickets: fila, now: Date.now(), openCustomer: cliente.id, onOpenCustomer() {}, onCloseCustomer() {}, initialHistory: { data } }));
      has("aba clientes com histórico", aberta, `Histórico de suporte · ${cliente.name}`);

      const hist = R(React.createElement(S.CustomerSupportHistory, { customer: cliente, initial: { data } }));
      for (const t of ["Resumo", "pedidos", "em aberto", "resolução", "média, em horas corridas", "30,5 h", "Perfil dos pedidos", "SLA estourado", "do que pedem", "Código · Bug", "por onde chegam", "WhatsApp", "portal do cliente", "por produto", "Empresa em 2 produtos",
        "1 pedido passou pelo Hermes", "Todos · 6", "Em aberto · 2", "Produto", "Canal", "https://linear.app/x/issue/LEV-1012", "target=\"_blank\"", "Aguardando cliente"]) has("histórico de suporte", hist, t);
      has("histórico vazio", R(React.createElement(S.CustomerSupportHistory, { customer: cliente, initial: { data: { ...data, tickets: [], summary: { total: 0 } } } })), "Nenhum pedido de suporte desta empresa");
      has("histórico com erro", R(React.createElement(S.CustomerSupportHistory, { customer: cliente, initial: { error: "falhou" } })), "Tentar novamente");
      if (S.fmtResolution(0.5) !== "30 min" || S.fmtResolution(72) !== "3 dias" || S.fmtResolution(null) !== "—") throw new Error("fmtResolution fora da régua (min · h · dias)");
    } finally { window.SEED.SAAS = saasAntes; }
    console.log("✓ tickets-clientes");
  } catch (err) {
    console.error(`✗ tickets-clientes: ${err.message}`);
    failed++;
  }

  // Clientes: cinco colunas com pisos explícitos; rolagem interna no mobile
  // é conferida junto dos estados/ações em scripts/review/customers.mjs.
  try {
    const { TABLE_GRID, TABLE_GRID_GAP, TABLE_GRID_BUDGET } = await server.ssrLoadModule("/src/screens/customers.jsx");
    const cols = TABLE_GRID.trim().split(/\s+(?![^(]*\))/);
    // A grade da prancha: cliente · plano e MRR · dinheiro · marcos · situação.
    if (cols.length !== 5) throw new Error(`esperava 5 colunas, achei ${cols.length}`);
    const floorOf = (col) => {
      const mm = col.match(/^minmax\((\d+)px/);
      if (mm) return Number(mm[1]);
      const px = col.match(/^(\d+)px$/);
      if (px) return Number(px[1]);
      throw new Error(`coluna sem piso em px: ${col}`);
    };
    const soma = cols.reduce((a, c) => a + floorOf(c), 0) + TABLE_GRID_GAP * (cols.length - 1);
    if (soma > TABLE_GRID_BUDGET) {
      throw new Error(`pisos + gaps = ${soma}px, acima do orçamento ${TABLE_GRID_BUDGET}px`);
    }
    console.log(`✓ clientes-tabela (${soma}px de ${TABLE_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ clientes-tabela: ${err.message}`);
    failed++;
  }

  // Carteira: seis colunas com piso; o CSS trava a largura mínima da linha no
  // mesmo orçamento (abaixo dele a tabela rola dentro do card).
  try {
    const { CARTEIRA_GRID, CARTEIRA_GRID_GAP, CARTEIRA_GRID_BUDGET, stageOf } = await server.ssrLoadModule("/src/screens/carteira.jsx");
    const cols = CARTEIRA_GRID.trim().split(/\s+(?![^(]*\))/);
    if (cols.length !== 6) throw new Error(`esperava 6 colunas, achei ${cols.length}`);
    const soma = cols.reduce((a, c) => {
      const mm = c.match(/^minmax\((\d+)px/);
      if (!mm) throw new Error(`coluna sem piso em px: ${c}`);
      return a + Number(mm[1]);
    }, 0) + CARTEIRA_GRID_GAP * (cols.length - 1);
    if (soma > CARTEIRA_GRID_BUDGET) throw new Error(`pisos + gaps = ${soma}px, acima do orçamento ${CARTEIRA_GRID_BUDGET}px`);
    const css = await (await import("node:fs/promises")).readFile(join(root, "src/screens/carteira.css"), "utf8");
    if (!css.includes(`min-width:${CARTEIRA_GRID_BUDGET}px`)) throw new Error("carteira.css não trava a linha no orçamento da grade");
    // Estágio: churn manda; sem coluna calculada, a integração aberta vale.
    const st = (r) => stageOf({ csStage: "", lifecycle: "", ...r });
    for (const [r, want] of [[{ churned: true, csStage: "saudavel" }, "churn"], [{ lifecycle: "integracao" }, "integracao"], [{ csStage: "renovacao" }, "renovacao"], [{ lifecycle: "risco" }, "em_risco"], [{}, "saudavel"]]) {
      if (st(r) !== want) throw new Error(`stageOf(${JSON.stringify(r)}) = ${st(r)}, esperava ${want}`);
    }
    console.log(`✓ carteira-tabela (${soma}px de ${CARTEIRA_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ carteira-tabela: ${err.message}`);
    failed++;
  }

  // Carteira por produto (06/11/2026): o filtro só aparece com 2+ produtos no
  // workspace, "ambos" é o pacote, e a linha mostra os dois chips do pacote.
  try {
    const { productFilterOptions, matchesProduct, CarteiraRow } = await server.ssrLoadModule("/src/screens/carteira.jsx");
    const row = (ids) => ({ id: ids.join("-") || "x", name: "Loja", products: ids.map((id) => ({ id, account: id === "leverads" })) });
    const ads = row(["leverads"]), price = row(["leverprice"]), both = row(["leverads", "leverprice"]);
    if (productFilterOptions([ads, ads]).length) throw new Error("um produto só não devia mostrar o filtro");
    const opts = productFilterOptions([ads, price, both]).map((o) => o.value).join(",");
    if (opts !== "todos,leverads,leverprice,ambos") throw new Error(`opções: ${opts}`);
    const pick = (v) => [ads, price, both].filter((r) => matchesProduct(r, v)).map((r) => r.id).join(" ");
    for (const [v, want] of [["leverprice", "leverprice leverads-leverprice"], ["ambos", "leverads-leverprice"], ["todos", "leverads leverprice leverads-leverprice"]]) {
      if (pick(v) !== want) throw new Error(`filtro ${v}: ${pick(v)}`);
    }
    const html = renderToString(React.createElement(CarteiraRow, { row: { ...carteiraRow, products: both.products }, now: carteiraNow, onOpen() {} }));
    if (!html.includes(">LeverAds<") || !html.includes("LeverPrice<!-- --> · sem conta")) throw new Error("a linha não mostra os dois produtos do pacote");
    // Link dos resultados na linha dos produtos (06/11/2026).
    const withLink = renderToString(React.createElement(CarteiraRow, { row: { ...carteiraRow, products: both.products }, now: carteiraNow, onOpen() {}, onResults() {} }));
    if (!/carteira-products-line[\s\S]*LeverPrice[\s\S]*carteira-results-btn/.test(withLink)) throw new Error("o link dos resultados não está depois dos produtos");
    // Tempo de casa ao lado do nome, com "cliente desde" no hover.
    const pill = renderToString(React.createElement(CarteiraRow, { row: { ...carteiraRow, startedAt: new Date(carteiraNow - 100 * 86400000).toISOString() }, now: carteiraNow, onOpen() {} }));
    if (!/carteira-name-line[\s\S]*title="cliente desde [^"]+"[^>]*>3 meses</.test(pill)) throw new Error("a linha não mostra o tempo de casa com o cliente desde");
    console.log("✓ carteira-produto");
  } catch (err) {
    console.error(`✗ carteira-produto: ${err.message}`);
    failed++;
  }

  // Carteira: ordenação pelo cabeçalho (Cliente A→Z, Saúde pelo número).
  try {
    const { sortRows, nextSort } = await server.ssrLoadModule("/src/screens/carteira.jsx");
    const rows = [
      { id: "b", name: "Bruna", health: 80, healthAt: "x" }, { id: "a", name: "ana", health: 30, healthAt: "x" },
      { id: "z", name: "Zeca" }, { id: "c", name: " Ção", health: 55, healthAt: "x" },
    ];
    const ids = (sort) => sortRows(rows, sort).map((r) => r.id).join("");
    for (const [sort, want] of [[{ key: "name", dir: "asc" }, "abcz"], [{ key: "name", dir: "desc" }, "zcba"],
      [{ key: "health", dir: "asc" }, "acbz"], [{ key: "health", dir: "desc" }, "bcaz"], [{ key: "", dir: "asc" }, "bazc"]]) {
      if (ids(sort) !== want) throw new Error(`${JSON.stringify(sort)}: ${ids(sort)}, esperava ${want}`);
    }
    let s = { key: "", dir: "asc" };
    const seq = [];
    for (let i = 0; i < 3; i++) { s = nextSort(s, "health"); seq.push(s.key ? s.dir : "padrão"); }
    if (seq.join(",") !== "asc,desc,padrão") throw new Error(`ciclo do clique: ${seq}`);
    // Pagamento: o mais atrasado primeiro; sem cobrança no fim nos dois sentidos.
    const pay = [
      { id: "d", name: "Dia", payment: { status: "adimplente" } }, { id: "s", name: "Sem", payment: { status: "" } },
      { id: "i", name: "Inad 5", payment: { status: "inadimplente", overdueDays: 5, overdueAmount: 100 } },
      { id: "j", name: "Inad 30", payment: { status: "inadimplente", overdueDays: 30, overdueAmount: 50 } },
      { id: "g", name: "Aguarda", payment: { status: "aguardando_pagamento" } },
    ];
    const pids = (dir) => sortRows(pay, { key: "payment", dir }).map((r) => r.id).join("");
    if (pids("asc") !== "jigds" || pids("desc") !== "dgijs") throw new Error(`pagamento: ${pids("asc")} / ${pids("desc")}`);
    // Assinatura: renova antes primeiro; sem data de renovação no fim.
    const subs = [{ id: "a", name: "A", subscription: { renewInDays: 200 } }, { id: "b", name: "B", subscription: null },
      { id: "c", name: "C", subscription: { renewInDays: 9 } }, { id: "e", name: "E", subscription: { status: "canceled", renewInDays: null } }];
    const sids = (dir) => sortRows(subs, { key: "subscription", dir }).map((r) => r.id).join("");
    if (sids("asc") !== "cabe" || sids("desc") !== "acbe") throw new Error(`assinatura: ${sids("asc")} / ${sids("desc")}`);
    // Tempo de casa: o mais antigo primeiro; sem data de início no fim.
    const casa = [{ id: "n", name: "Novo", startedAt: "2026-10-01T00:00:00Z" }, { id: "x", name: "Sem" },
      { id: "v", name: "Velho", startedAt: "2025-01-10T00:00:00Z" }, { id: "m", name: "Meio", startedAt: "2026-03-01T00:00:00Z" }];
    const tids = (dir) => sortRows(casa, { key: "tenure", dir }).map((r) => r.id).join("");
    if (tids("asc") !== "vmnx" || tids("desc") !== "nmvx") throw new Error(`tempo de casa: ${tids("asc")} / ${tids("desc")}`);
    console.log("✓ carteira-ordem");
  } catch (err) {
    console.error(`✗ carteira-ordem: ${err.message}`);
    failed++;
  }

  // ── Minhas atividades: a linha da fila tem que CABER (12/09) ────────────
  // Mesma disciplina de Clientes e Pipeline: a grade da linha é uma constante
  // com orçamento, então alargar coluna sem refazer a conta falha o build.
  try {
    const T = await server.ssrLoadModule("/src/screens/today.jsx");
    const cols = T.QUEUE_GRID.trim().split(/\s+(?![^(]*\))/);
    // A grade da prancha: ordem · quando · o que fazer · lead · etapa e dono ·
    // ações (14/09).
    if (cols.length !== 3) throw new Error(`esperava 3 colunas, achei ${cols.length}`);
    if (cols[0] !== "72px") throw new Error(`horário sem espaço na fila (1ª coluna = ${cols[0]})`);
    // As colunas de TEXTO têm piso ZERO de propósito: abreviam em reticências
    // em vez de empurrar os botões pra fora da seção (crítica 2 da rodada 2 do
    // handoff). Piso em px numa delas devolve o defeito, então o teste recusa.
    const flex = cols.filter((c) => c.startsWith("minmax("));
    if (flex.length !== 1) throw new Error(`esperava 1 coluna flexível, achei ${flex.length}`);
    for (const c of flex) {
      if (!/^minmax\(0\s*,/.test(c)) throw new Error(`coluna de texto com piso em px devolve a rolagem: ${c}`);
    }
    const floorOf = (c) => {
      if (c.startsWith("minmax(0")) return 0;
      if (c === "auto") return 176; // a coluna de ações: WhatsApp + roteiro
      const mm = c.match(/^(\d+)px$/);
      if (!mm) throw new Error(`coluna sem piso em px: ${c}`);
      return Number(mm[1]);
    };
    const soma = cols.reduce((a, c) => a + floorOf(c), 0) + T.QUEUE_GRID_GAP * (cols.length - 1);
    if (soma > T.QUEUE_GRID_BUDGET) throw new Error(`a fila volta a rolar: ${soma}px de ${T.QUEUE_GRID_BUDGET}`);
    // A tela monta (a fila vem por efeito, então aqui é o caminho de render).
    const tela = renderToString(wrap(React.createElement(T.TodayScreen, { onOpenLead() {}, onOpenWhatsapp() {} })));
    if (!tela.includes("Minhas atividades")) throw new Error("a tela não montou");

    // Os grupos da fila viram cabeçalho: cada chave do GROUP_ORDER precisa de
    // rótulo, senão a faixa sai com o nome interno ("noshow") na cara do time.
    const { GROUP_META, GROUP_ORDER } = T;
    for (const k of GROUP_ORDER) {
      if (!GROUP_META[k] || !GROUP_META[k][0]) throw new Error(`grupo ${k} sem rótulo no GROUP_META`);
    }
    // O painel de roteiro em PRÉ-VISUALIZAÇÃO (Ajustes → Scripts) não pode
    // bater na API nem exigir a fila: é o caminho que o handoff manda preservar.
    const item = {
      l: { ...window.SEED.LEADS[1], stageAttempts: 2, nextActionNote: "cobrar a proposta" },
      kind: "followup", group: "closer", stage: "Negociação",
      due: { t: Date.now() - 3600000, type: "touch" }, who: "leonardo",
    };
    const painel = renderToString(wrap(React.createElement(T.ScriptPanel, {
      item, saasCfg: window.SEED.SAAS[0], leads: window.SEED.LEADS, preview: true,
      onPatch() {}, onMove() {}, onMoveMeet() {}, onAfter() {}, onClose() {}, onTouch() {}, onOpenLead() {},
    })));
    if (!painel.includes("Passo a passo")) throw new Error("o painel não montou em preview");
    if (!painel.includes("Próximo passo")) throw new Error("preview deveria mostrar a nota do Próximo passo");
    if (painel.includes("abrir lead")) throw new Error("preview não deveria oferecer abrir lead");
    const fupCfg = { ...window.SEED.SAAS[0], funnel: [...(window.SEED.SAAS[0].funnel || []), { stage: "Follow-up", kind: "followup" }] };
    const fupItem = { ...item, l: { ...item.l, stage: "Follow-up", followupStep: 1, followupAt: "2099-01-09" }, stage: "Follow-up" };
    const fupPainel = renderToString(wrap(React.createElement(T.ScriptPanel, {
      item: fupItem, saasCfg: fupCfg, leads: window.SEED.LEADS, preview: true,
      onPatch() {}, onMove() {}, onMoveMeet() {}, onAfter() {}, onClose() {}, onTouch() {}, onOpenLead() {},
    })));
    if (!fupPainel.includes("Contato 2 de 4")) throw new Error("o painel do follow-up deveria mostrar o Contato 2 de 4");
    if (!fupPainel.includes("FOLLOW-UP")) throw new Error("o painel do follow-up deveria ter o selo FOLLOW-UP");
    if (!fupPainel.includes("follow-up · contato 2 de 4")) throw new Error("o cabeçalho da atividade deveria dizer que é follow-up");
    if (!fupPainel.includes("Objeção respondida com prova")) throw new Error("a mensagem do Contato 2 (padrão) não apareceu");
    console.log(`✓ minhas-atividades (${soma}px de ${T.QUEUE_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ minhas-atividades: ${err.message}`);
    failed++;
  }

  // ── Pipeline: a Lista tem que CABER e ATRASADOS vem primeiro (12/09) ────
  try {
    const P = await server.ssrLoadModule("/src/screens/pipeline.jsx");
    const cols = P.LIST_GRID.trim().split(/\s+(?![^(]*\))/);
    if (cols.length !== 6) throw new Error(`esperava 6 colunas, achei ${cols.length}`);
    const floorOf = (c) => {
      const mm = c.match(/^minmax\((\d+)px/) || c.match(/^(\d+)px$/);
      if (!mm) throw new Error(`coluna sem piso em px: ${c}`);
      return Number(mm[1]);
    };
    const soma = cols.reduce((a, c) => a + floorOf(c), 0) + P.LIST_GRID_GAP * (cols.length - 1);
    if (soma > P.LIST_GRID_BUDGET) throw new Error(`a lista volta a rolar: ${soma}px de ${P.LIST_GRID_BUDGET}`);

    // A ordem das seções é o coração do bloco 3: o vencido vem ANTES da agenda.
    const ordem = P.LIST_SECTIONS.map(([k]) => k);
    if (ordem[0] !== "late") throw new Error(`Atrasados deveria ser a 1ª seção, é ${ordem.indexOf("late") + 1}ª`);
    if (ordem.indexOf("today") !== 1) throw new Error("Hoje deveria vir logo depois de Atrasados");
    if (ordem[ordem.length - 1] !== "closed") throw new Error("Finalizados deveria ser a última");
    const tela = renderToString(wrap(React.createElement(P.PipelineScreen, { onNav() {}, onOpenLead() {} })));
    if (!tela.includes("Pipeline")) throw new Error("a tela não montou");
    console.log(`✓ pipeline-lista (${soma}px de ${P.LIST_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ pipeline-lista: ${err.message}`);
    failed++;
  }

  // ── Suporte (14/09): a lista da fila cabe, o estourado vem primeiro, o SLA
  // lê os instantes gravados e a nota interna não vira "resposta" na tela ────
  try {
    const L = await server.ssrLoadModule("/src/screens/tickets/list-view.jsx");
    const T = await server.ssrLoadModule("/src/lib/tickets.js");
    const cols = L.TICKETS_GRID.trim().split(/\s+(?![^(]*\))/);
    const floorOf = (c) => {
      const mm = c.match(/^minmax\((\d+)px/) || c.match(/^(\d+)px$/);
      if (!mm) throw new Error(`coluna sem piso em px: ${c}`);
      return Number(mm[1]);
    };
    const soma = cols.reduce((a, c) => a + floorOf(c), 0) + L.TICKETS_GRID_GAP * (cols.length - 1);
    if (soma > L.TICKETS_GRID_BUDGET) throw new Error(`a fila volta a rolar: ${soma}px de ${L.TICKETS_GRID_BUDGET}`);
    if (L.TICKET_SECTIONS[0][0] !== "breached") throw new Error("SLA estourado deveria ser a 1ª seção");
    const h = 3600000, agora = Date.parse("2026-09-14T15:00:00Z");
    const base = { status: "open", createdAt: "2026-09-14T12:00:00Z", sla: { firstResponseDue: "2026-09-14T13:00:00Z", firstResponseWarnAt: "2026-09-14T12:48:00Z", resolutionDue: "2026-09-14T20:00:00Z", resolutionWarnAt: "2026-09-14T18:24:00Z", breached: {} } };
    if (T.slaState(base, agora).overall !== "breached") throw new Error("1ª resposta vencida precisa ler como estourada");
    const respondido = { ...base, sla: { ...base.sla, firstResponseAt: "2026-09-14T12:30:00Z" } };
    if (T.slaState(respondido, agora).overall !== "ok") throw new Error("respondido no prazo e resolução correndo = ok");
    if (T.slaState(respondido, agora + 4 * h).resolution !== "warning") throw new Error("o aviso usa o instante gravado (tempo útil)");
    if (L.sectionOf({ ...respondido, status: "pending_customer", sla: { ...respondido.sla, pausedAt: "2026-09-14T14:00:00Z" } }, agora) !== "paused") throw new Error("aguardando o cliente vai pra seção de pausados");
    const lista = renderToString(wrap(React.createElement(L.TicketsList, { tickets: [base, { ...respondido, id: "b", number: 2, subject: "Outro" }].map((t, i) => ({ id: t.id || "a", number: t.number || 1, subject: t.subject || "Fora do ar", ...t })), agentName: (x) => x, onOpen() {}, now: agora })));
    if (!lista.includes("SLA estourado") || !lista.includes("Fora do ar")) throw new Error("a lista não montou as seções");
    // Card do espelho em In Review no Linear ganha o indicador na fila (23/09).
    const emReview = { ...respondido, id: "r", number: 3, subject: "Preço dobrado", linear: { identifier: "LEV-510", stateName: "In Review", stateType: "started" } };
    const listaReview = renderToString(wrap(React.createElement(L.TicketsList, { tickets: [emReview], agentName: (x) => x, onOpen() {}, now: agora })));
    if (!listaReview.includes("LEV-510 está em In Review no Linear")) throw new Error("ticket com o card em In Review deveria ter o indicador na fila");
    if (!T.linearInReview(emReview) || T.linearInReview({ ...emReview, linear: { ...emReview.linear, stateName: "In Progress" } }) || T.linearInReview({ ...emReview, status: "resolved" })) throw new Error("linearInReview: só a coluna de revisão, em ticket aberto");
    // Meu atendimento (15/09): fila e risco pelo responsável atual; SLA cumprido
    // só conta resolvido dentro da janela; 1ª resposta é mediana do tempo corrido.
    {
      const resolvido = (id, assignee, estourou, resolvedAt = "2026-09-13T12:00:00Z") => ({ id, assignee, status: "resolved", createdAt: "2026-09-13T10:00:00Z",
        sla: { firstResponseDue: "2026-09-13T11:00:00Z", firstResponseAt: "2026-09-13T10:30:00Z", resolutionDue: "2026-09-13T18:00:00Z", resolvedAt, breached: { resolution: estourou } } });
      const fila = [
        { ...base, id: "q1", assignee: "lia", priority: "urgent" },
        { ...respondido, id: "q2", assignee: "lia", status: "pending_customer" },
        { ...respondido, id: "q3", assignee: "tiago" },
        resolvido("r1", "lia", false), resolvido("r2", "lia", true), resolvido("r3", "tiago", false),
        resolvido("velho", "lia", true, "2026-07-01T12:00:00Z"),
      ];
      const st = T.agentStats(fila, "lia", agora);
      if (st.queue !== 2 || st.waiting !== 1 || st.urgent !== 1) throw new Error(`fila do atendente errada: ${JSON.stringify(st)}`);
      if (st.breached !== 1) throw new Error("o ticket com 1ª resposta vencida precisa contar como estourado");
      if (st.me.slaBase !== 2 || st.me.slaRate !== 0.5) throw new Error(`SLA cumprido fora da janela ou mal contado: ${JSON.stringify(st.me)}`);
      if (st.team.slaRate == null || Math.abs(st.team.slaRate - 2 / 3) > 1e-9) throw new Error("a régua do time é o produto inteiro na mesma janela");
      if (st.me.firstResponseMs !== 30 * 60000) throw new Error("1ª resposta é a mediana do tempo corrido");
      const K = await server.ssrLoadModule("/src/screens/tickets/agent-kpis.jsx");
      const bloco = renderToString(wrap(React.createElement(K.AgentKpis, { stats: st, user: { id: "lia", name: "Lia Atendente" }, productName: "LeverAds", onQueue() {}, onRisk() {} })));
      for (const must of ["Lia Atendente", "seu atendimento em LeverAds", "últimos 30 dias", "Na fila", "Em risco", "50%", "time 67%", "30 min", "agent-meter-mark"]) if (!bloco.includes(must)) throw new Error(`o bloco Meu atendimento não mostra "${must}"`);
    }
    // Respostas rápidas no chat: a "/" só abre a lista no começo da linha ou depois de espaço.
    const QR = await server.ssrLoadModule("/src/screens/tickets/quick-reply-picker.jsx");
    const tok = QR.slashTokenAt("Oi /boas", 8);
    if (!tok || tok.start !== 3 || tok.query !== "boas") throw new Error("atalho / não reconhecido");
    if (QR.slashTokenAt("24/7", 4) || QR.slashTokenAt("https://x", 8)) throw new Error("barra no meio de palavra/URL abriu a lista");
    const achadas = QR.filterQuickReplies([{ id: "a", title: "Pedir print", shortcut: "print", body: "" }, { id: "b", title: "Boas-vindas", shortcut: "boas-vindas", body: "oi" }], "boa");
    if (achadas[0]?.id !== "b") throw new Error("atalho que começa com o termo deveria vir primeiro");
    console.log(`✓ tickets-lista (${soma}px de ${L.TICKETS_GRID_BUDGET})`);
  } catch (err) {
    console.error(`✗ tickets-lista: ${err.message}`);
    failed++;
  }

  // ── Aba Linear (17/09): o markdown da issue vira mídia e texto legível ────
  // A descrição real chega com dez linhas de `![print](url com 600 caracteres
  // de JWT)`. Isso tem que sair como <img>, nunca como texto na tela.
  try {
    const M = await server.ssrLoadModule("/src/screens/tickets/linear-markdown.jsx");
    const url = "https://uploads.linear.app/a20a/386d/c060?signature=eyJhbGciOiJIUzI1NiJ9.eyJwYXRoIjoiL2EyMGEifQ.9wAEIodQFWad";
    const texto = [
      "## Prints (02/09)",
      "",
      `![King Auto — chat Luciana 03:31 cobrou Shopee](${url})`,
      "",
      `![King Auto — ML venda SKU 800 Abs Gol](${url}2)`,
      "",
      "> **Correção PO** — clarificação do cliente",
      "- SKU `5697` sem baixa",
      "Veja https://linear.app/leverad/issue/LEV-88 e [o painel](https://cockpit.exemplo/#tickets/tk1).",
      "javascript:alert(1)",
      `![ruim](javascript:alert(2))`,
    ].join("\n");

    const blocos = M.parseBlocks(texto);
    const galeria = blocos.find((b) => b.tipo === "galeria");
    if (!galeria || galeria.itens.length !== 2) throw new Error("imagens seguidas deveriam virar uma galeria só");
    if (!blocos.some((b) => b.tipo === "titulo" && b.texto.startsWith("Prints"))) throw new Error("## não virou título");
    if (!blocos.some((b) => b.tipo === "citacao") || !blocos.some((b) => b.tipo === "lista")) throw new Error("citação/lista não reconhecidas");

    const html = renderToString(wrap(React.createElement(M.LinearMarkdown, { text: texto, onExpired() {} })));
    if (!html.includes("<img") || !html.includes(url)) throw new Error("a imagem não foi renderizada");
    if (html.includes("![")) throw new Error("sobrou markdown de imagem como texto na tela");
    if (/(?:src|href)="javascript:/.test(html)) throw new Error("URL insegura chegou ao DOM");
    if (!html.includes("ruim")) throw new Error("imagem com URL insegura deveria sobrar como legenda");
    if (!html.includes("King Auto — chat Luciana")) throw new Error("a legenda (alt) deveria aparecer sob a miniatura");
    if (!html.includes("linear.app ↗")) throw new Error("URL solta deveria virar link curto pelo domínio");
    if (!html.includes(">o painel<")) throw new Error("link markdown deveria manter o rótulo");
    if (!html.includes("<b>Correção PO</b>")) throw new Error("negrito não renderizou");

    // Comentário do Hermes (LEV-548): pergunta curta + apêndice técnico em
    // <details>. As tags não podem sair como texto e o apêndice entra recolhido.
    const apendice = "Base: develop 739584a. Hipótese 1: o arquivo é modelo-produtos.xlsx " + "e o gerador \\_xlsx\\_bytes ".repeat(60);
    const hermes = [
      "**Hermes · validação**", "", "Localizei dois modelos diferentes de custos.", "",
      "**Precisa de:**", "- \\[Eryk\\] Pode anexar ao card a planilha entregue?", "- [Cliente] Em qual aplicativo abriu a planilha?", "",
      "<details>", "", apendice, "", "</details>", "", "Estado: `needs_context`.",
      "", "+++ Log do Linear", "linha recolhida", "+++",
    ].join("\n");
    const bh = M.parseBlocks(hermes);
    const det = bh.filter((b) => b.tipo === "detalhes");
    if (det.length !== 2 || det[1].titulo !== "Log do Linear") throw new Error("<details> e +++ deveriam virar seções recolhíveis");
    if (bh[bh.length - 2]?.texto !== "Estado: `needs_context`.") throw new Error("texto depois do </details> se perdeu");
    if (M.visibleLength(hermes) > 1200) throw new Error("o apêndice recolhido não deveria contar pro 'ver tudo'");
    const hh = renderToString(wrap(React.createElement(M.LinearMarkdown, { text: hermes, onExpired() {} })));
    if (/&lt;\/?details|\+\+\+/.test(hh)) throw new Error("marcação de seção recolhível sobrou como texto");
    if (!hh.includes("<details") || hh.includes("<details open")) throw new Error("apêndice deveria entrar recolhido");
    if (!hh.includes("<b>Eryk</b>") || !hh.includes("<b>Cliente</b>")) throw new Error("destinatário do pedido deveria sair em negrito");
    if (hh.includes("\\_") || !hh.includes("_xlsx_bytes")) throw new Error("escape do Linear sobrou na tela");

    // Apêndice técnico real (LEV-551): parágrafos corridos viram estrutura.
    const tecnico = [
      "<details>",
      "Fluxo develop 834800148a68: frontend/src/pages/CompatPage.tsx:589-632 → POST /api/compat/copy em app/routers/compat.py:349-519; caminho depende de perfil permanente; claim dedicado :1669-1752/:1857-1883; leitura /logs app/routers/compat.py:588-613.",
      "Hipóteses testáveis: H1 job manual fora do claim (copy_queue.py:1669-1752), não observada; H2 falha da origem deixa histórico órfão, refutada; H3 retry parece fila parada, demonstrada.",
      "Reprodução executada: python -m pytest -q → 3 passed; nenhum teste falhou por bug. Sucesso: 2 jobs pending/0 → success/1. Negativos: sem destinos 400 sem escrita. Regressões finais: 28 passed.",
      "</details>",
    ].join("\n");
    const dt = M.parseBlocks(tecnico)[0];
    const hipoteses = dt.blocos.find((b) => b.tipo === "lista" && b.itens[0].startsWith("H1"));
    if (!hipoteses || hipoteses.itens.length !== 3) throw new Error("H1/H2/H3 separados por ';' deveriam virar lista");
    if (!dt.blocos.some((b) => b.tipo === "texto" && b.texto.startsWith("Negativos:"))) throw new Error("frase rotulada no meio do parágrafo deveria abrir parágrafo próprio");
    const th = renderToString(wrap(React.createElement(M.LinearMarkdown, { text: tecnico, onExpired() {} })));
    for (const rotulo of ["Fluxo develop 834800148a68:", "Hipóteses testáveis:", "Sucesso:", "Regressões finais:"]) {
      if (!th.includes(`<b>${rotulo}</b>`)) throw new Error(`rótulo "${rotulo}" deveria sair em negrito`);
    }
    for (const ref of ["frontend/src/pages/CompatPage.tsx:589-632", "POST /api/compat/copy", "copy_queue.py:1669-1752"]) {
      if (!th.includes(`linear-md-ref">${ref}<`)) throw new Error(`"${ref}" deveria sair como referência de código`);
    }
    // Pergunta do Hermes (produção, 28/09): a API manda o comentário inteiro;
    // o bloco do Hermes mostra só os pedidos de "Precisa de:".
    const HS = await server.ssrLoadModule("/src/screens/tickets/hermes-section.jsx");
    const comentario = [
      "**Hermes · validação**", "",
      "O relato pergunta se o pacote funciona, mas não informa uma tentativa nem um erro concreto.",
      "Executei 10 testes sintéticos na develop original: todos passaram.", "",
      "**Precisa de:**",
      "- \\[Cliente\\] Qual tela ou pacote está chamando de promoção automática? Pode enviar uma captura?",
      "- [Cliente] Em qual conta e anúncio tentou usar, e o que apareceu?", "",
      "<details>", "Base: develop 739584a. Hipótese 1: x?", "</details>", "",
      "Estado: `needs_context`.",
    ].join("\n");
    const pedidos = HS.pedidosDaPergunta(comentario);
    if (pedidos.length !== 2 || pedidos.some((p) => p.para !== "Cliente")) throw new Error(`pedidos do Hermes errados: ${JSON.stringify(pedidos)}`);
    if (!pedidos[0].texto.startsWith("Qual tela")) throw new Error("o destinatário deveria sair do texto do pedido");
    const semSecao = HS.pedidosDaPergunta("Olhei o caso.\nQual empresa é esse grupo?\n<details>\nTeste x?\n</details>");
    if (semSecao.length !== 1 || !semSecao[0].texto.startsWith("Qual empresa")) throw new Error("sem 'Precisa de', as linhas com '?' fora do <details> são os pedidos");
    const ph = renderToString(wrap(React.createElement(HS.HermesCard, { hermes: { question: { at: "2026-09-28T18:31:00Z", text: comentario } }, onExpired() {} })));
    if (ph.includes("Executei 10 testes") || ph.includes("Estado")) throw new Error("o bloco do Hermes não deveria repetir o comentário inteiro");

    // LEV-609: parado por falha da bancada, "Precisa de:" na mesma linha.
    const parada = "**Hermes · validação**\n\nParei após 3 rodadas: bancada instável.\n\n**Precisa de:** [Eryk] resolver o motivo acima na bancada e responder neste card.";
    const destrava = HS.pedidosDaPergunta(parada);
    if (destrava.length !== 1 || destrava[0].para !== "Eryk" || !destrava[0].texto.startsWith("resolver")) throw new Error(`'Precisa de:' na mesma linha: ${JSON.stringify(destrava)}`);
    const sh = renderToString(wrap(React.createElement(HS.HermesCard, { hermes: { stalled: { at: "2026-10-02T12:06:00Z", reason: "Parei após 3 rodadas: bancada instável.", text: parada } }, onExpired() {} })));
    if (!sh.includes("O Hermes parou") || !sh.includes("Para Eryk") || sh.includes("perguntou")) throw new Error("parada da bancada deveria aparecer como parada, não como pergunta");
    const TK = await server.ssrLoadModule("/src/lib/tickets.js");
    const chipParado = TK.hermesChip({ status: "open", hermes: { labeled: true, active: true, phase: "pergunta", stalled: { reason: "bancada instável" } } });
    if (chipParado?.text !== "Hermes · Parado") throw new Error(`chip do card parado: ${chipParado?.text}`);
    if (M.parseBlocks("Texto\n<!-- sem dependencias: triagem inicial -->\nfim").some((b) => /<!--|dependencias/.test(b.texto || ""))) throw new Error("comentário HTML não deveria aparecer");
    console.log("✓ linear-markdown");
  } catch (err) {
    console.error(`✗ linear-markdown: ${err.message}`);
    failed++;
  }

  // ── Contratos: modelos e histórico viraram tabela (redesign de 12/09) ───
  // As duas tabelas nasceram de cards/linhas soltas e têm o mesmo risco das
  // outras: alguém alarga uma coluna e a rolagem horizontal volta calada.
  try {
    const C = await server.ssrLoadModule("/src/screens/contracts.jsx");
    const floorOf = (col) => {
      const mm = col.match(/^minmax\((\d+)px/);
      if (mm) return Number(mm[1]);
      const px = col.match(/^(\d+)px$/);
      if (px) return Number(px[1]);
      throw new Error(`coluna sem piso em px: "${col}"`);
    };
    for (const [nome, grid] of [["modelos", C.MODEL_GRID], ["histórico", C.HIST_GRID]]) {
      const cols = grid.trim().split(/\s+(?![^(]*\))/);
      if (cols.length !== 5) throw new Error(`${nome}: esperava 5 colunas, achei ${cols.length}`);
      const soma = cols.reduce((a, c) => a + floorOf(c), 0) + C.GRID_GAP * (cols.length - 1);
      if (soma > C.GRID_BUDGET) throw new Error(`${nome} volta a rolar: ${soma}px de ${C.GRID_BUDGET}`);
    }
    console.log("✓ contratos-tabelas");
  } catch (err) {
    console.error(`✗ contratos-tabelas: ${err.message}`);
    failed++;
  }

  // ── Propostas: o funil e as duas tabelas (redesign de 12/09) ────────────
  // A tela virou funil (gerada → aberta → fechou) + templates em linhas +
  // UMA tabela de geradas com filtros (antes a aba "Geradas" e a seção
  // "Geradas recentemente" mostravam a mesma lista). Os dados chegam por
  // efeito, que não roda no SSR: aqui valem a moldura e o orçamento de
  // largura das duas tabelas.
  try {
    const P = await server.ssrLoadModule("/src/screens/proposals.jsx");
    const html = renderToString(wrap(React.createElement(P.ProposalsScreen, { saasId: "leverads" })));
    for (const must of ["Propostas", "Criar template", "Carregando propostas…"]) {
      if (!html.includes(must)) throw new Error(`a tela não contém "${must}"`);
    }
    if (html.includes("Geradas recentemente")) throw new Error("a seção duplicada voltou");
    const floorOf = (col) => {
      const mm = col.match(/^minmax\((\d+)px/);
      if (mm) return Number(mm[1]);
      const px = col.match(/^(\d+)px$/);
      if (px) return Number(px[1]);
      throw new Error(`coluna sem piso em px: "${col}" (fr puro deixa a tabela rolar de novo)`);
    };
    for (const [nome, grid] of [["templates", P.TPL_GRID], ["geradas", P.PROP_GRID]]) {
      const cols = grid.trim().split(/\s+(?![^(]*\))/);
      if (cols.length !== 5) throw new Error(`${nome}: esperava 5 colunas, achei ${cols.length}`);
      const soma = cols.reduce((a, c) => a + floorOf(c), 0) + P.GRID_GAP * (cols.length - 1);
      if (soma > P.GRID_BUDGET) throw new Error(`${nome} volta a rolar: ${soma}px de ${P.GRID_BUDGET}`);
    }
    // ── O cartão da apresentação de hoje (18/09 → oficial única) ──────────
    // A tela deixou de tratar os decks aposentados como iguais: o PUBLICADO
    // vira cartão com as telas que o cliente vê. As telas do deck de slides
    // vêm da API (CONFIG.proposals.slidesDeck); aqui vão na mão, porque o que
    // se exercita é a moldura do cartão e a leitura do outline.
    const outline = [{ label: "Capa" }, { label: "02a OEM", cond: "oem" }, { label: "08 Investimento" }];
    const deck = {
      t: { id: "pt_leverads_slides", name: "Apresentação · LeverAds", status: "published", layout: "slides", officialSince: "2026-09-18" },
      g: 12, o: 7, c: 2, conv: 17,
    };
    const cartao = renderToString(wrap(React.createElement(P.CurrentDeck, { row: deck, outline, onEdit() {} })));
    for (const must of ["a apresentação de hoje", "Apresentação · LeverAds", "Oficial desde 18/09/2026", "Abrir prévia", "Editar", "08 Investimento", "com OEM no plano"]) {
      if (!cartao.includes(must)) throw new Error(`o cartão da apresentação não contém "${must}"`);
    }
    // Deck campo a campo: as telas saem dos slides do template, sem token cru.
    const telasDeTemplate = P.deckScreens({ slides: [{ title: "Quanto a *{{lead.company}}* perde" }, { type: "pricing", showIf: { key: "niche" } }] }, []);
    if (telasDeTemplate[0].label.includes("{{")) throw new Error("token de interpolação vazou pro rótulo da tela");
    if (telasDeTemplate[1].nota !== "só com niche") throw new Error("a condição do slide sumiu do rótulo");
    console.log("✓ propostas");
  } catch (err) {
    console.error(`✗ propostas: ${err.message}`);
    failed++;
  }

  // ── Treinamentos (redesign de 12/09) ────────────────────────────────────
  // A tela tem cinco sub-telas e todos os dados chegam por efeito, que não roda
  // no SSR: por isso os blocos vão renderizados à parte, com payload na mão. O
  // que se exercita aqui são os estados que o checklist do handoff pede e que
  // ninguém lembra de abrir na mão: fila vazia, memória sem base, raio-x e card
  // sem frente.
  try {
    const T = await server.ssrLoadModule("/src/screens/training.jsx");
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const decks = [
      { role: "geral_negocio", label: "Geral · Negócio", total: 150, learned: 120, counts: { new: 2, learning: 1, review: 3 } },
      { role: "closer", label: "Closer", total: 150, learned: 30, counts: { new: 0, learning: 0, review: 0 } },
    ];

    const hero = R(React.createElement(T.StartCard, { decks, exam: null, onExam() {}, onStudy() {}, onFun() {} }));
    has("hero", hero, "Da vez");
    has("hero", hero, "cards no treino de hoje");
    has("hero", hero, "Estudar");
    has("hero", hero, "aprendendo");          // a quebra virou micro-número com rótulo
    has("hero", hero, "4fun");                 // o 4fun mora no rodapé do hero

    // Fila zerada: o número vira 0 e o 4fun sobe pra ação primária.
    const vazio = R(React.createElement(T.StartCard, {
      decks: decks.map((d) => ({ ...d, counts: { new: 0, learning: 0, review: 0 } })),
      exam: null, onExam() {}, onStudy() {}, onFun() {},
    }));
    has("hero vazio", vazio, "fila zerada");
    if (vazio.includes("Estudar →")) throw new Error("hero vazio não deveria oferecer Estudar");

    // Prova pendente vence a fila.
    const comProva = R(React.createElement(T.StartCard, { decks, exam: { id: "e1", count: 30 }, onExam() {}, onStudy() {}, onFun() {} }));
    has("hero prova", comProva, "Prova de checkpoint");

    const baralhos = R(React.createElement(T.DeckList, { decks }));
    has("baralhos", baralhos, "Seus baralhos");
    has("baralhos", baralhos, "todo o time");
    has("baralhos", baralhos, "80%");          // 120 de 150 dominados

    const memoria = R(React.createElement(T.MemoryCard, {
      stats: { memory: { retention30d: 88, reviews30d: 42, mature: 120, young: 30, seen: 150, deckSize: 300, firstTryPct: 71, lastExam: { score: 90, status: "passed" }, examsDone: 3 } },
    }));
    has("memória", memoria, "Retenção 30d");
    has("memória", memoria, "88%");
    has("memória", memoria, "de 300");

    // Sem base ainda: mostra "—", nunca 0% (zero é afirmação, falta de dado não).
    const memoriaVazia = R(React.createElement(T.MemoryCard, {
      stats: { memory: { retention30d: null, reviews30d: 0, mature: 0, young: 0, seen: 0, deckSize: 300, firstTryPct: null, lastExam: null, examsDone: 0 } },
    }));
    has("memória sem base", memoriaVazia, "—");
    if (memoriaVazia.includes("0%")) throw new Error("memória sem base não pode afirmar 0%");

    const prova = R(React.createElement(T.NextExamCard, { stats: { nextExam: { every: 30, pass: 70, pool: 12, remaining: 18 } } }));
    has("próxima prova", prova, "a prova de checkpoint cai a cada 30");
    // Prova desligada nas configurações não renderiza card nenhum.
    if (R(React.createElement(T.NextExamCard, { stats: { nextExam: null } })) !== "") throw new Error("prova desligada deveria sumir");

    // Progresso: card que volta pra fixar entra como acréscimo, não infla o total.
    const prog = R(React.createElement(T.SessionProgress, { done: 24, total: 22 }));
    has("progresso", prog, "22 de 22");
    has("progresso", prog, "+2 que voltaram");

    const raiox = R(React.createElement(T.PersonDetail, {
      today: new Date().toISOString().slice(0, 10),
      user: {
        id: "ana", name: "Ana", roles: ["sdr"], deckSize: 300, seen: 150, mature: 120, young: 30,
        dueToday: 4, overdue: 2, doneToday: 6, streak: 3, retention30d: { pct: 88, n: 42 }, retention7d: { pct: 90, n: 10 },
        firstTryPct: 71, reviewsPerDay30d: 12, activeDays30d: 22, medianMs: 4200, rushPct: 8,
        fun: { last30: 20, total: 60, hitPct: 80 }, examsDone: 3, examsFailed: 1, examAvg: 78,
        lastExam: { score: 90, status: "passed" }, examPending: false, exams: [],
        retentionByRole: [{ role: "closer", label: "Closer", pct: 84, n: 20 }],
        weekly: [{ start: "2026-07-06", pct: 80, n: 10 }, { start: "2026-07-13", pct: null, n: 0 }],
        forecast: [{ day: "2026-09-13", n: 5 }], days: {},
      },
    }));
    for (const bloco of ["Memória", "Ritmo", "Provas", "Constância"]) has("raio-x", raiox, bloco);

    const lista = R(React.createElement(T.CardList, {
      cards: [
        { id: "c1", role: "closer", type: "basic", front: "Objeção: tá caro", back: "a técnica" },
        { id: "c2", role: "closer", type: "basic", front: "", back: "" },
      ],
      total: 2, q: "", setQ() {}, sel: "c1", onSelect() {}, onAdd() {}, roleLabel: "Closer",
    }));
    has("lista", lista, "Objeção: tá caro");
    has("lista", lista, "card novo · sem frente");   // rascunho não se esconde
    has("lista", lista, "rascunho");
    has("lista", lista, "2 cards em Closer");

    // Ordem da Equipe: prova travada na frente, atrasado pesando mais que fila
    // do dia, e quem está em dia no fim. É a régua que decide de quem cuidar.
    const time = [
      { id: "emdia", dueToday: 0, overdue: 0, examsFailed: 0, retention30d: { pct: 92, n: 30 } },
      { id: "fila", dueToday: 8, overdue: 0, examsFailed: 0 },
      { id: "atrasado", dueToday: 3, overdue: 3, examsFailed: 0 },
      { id: "prova", dueToday: 0, overdue: 0, examPending: true },
    ];
    const ordem = [...time].sort((a, b) => T.urgencyOf(b) - T.urgencyOf(a)).map((u) => u.id);
    if (ordem.join(",") !== "prova,atrasado,fila,emdia") throw new Error(`ordem por urgência saiu ${ordem.join(",")}`);
    if (T.needsAttention(time[0])) throw new Error("quem está em dia não pede atenção");
    // Retenção baixa COM base pede atenção; sem base (n=0) não afirma nada.
    if (!T.needsAttention({ retention30d: { pct: 50, n: 20 } })) throw new Error("retenção baixa deveria pedir atenção");
    if (T.needsAttention({ retention30d: { pct: 0, n: 0 } })) throw new Error("sem base não é diagnóstico");

    // A tela inteira: pega import quebrado e undefined no caminho de render.
    has("tela", R(React.createElement(T.TrainingScreen, {})), "Treinamentos");
    console.log("✓ training");
  } catch (err) {
    console.error(`✗ training: ${err.message}`);
    failed++;
  }

  // ── Funil de instalação ao vivo do Elo (04/12) ─────────────────────────
  // O bloco busca os dados num efeito, que não roda aqui: `initial` entrega a
  // resposta da API pronta pra validar o caminho de render de cada estado.
  try {
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const hasNot = (name, html, must) => { if (html.includes(must)) throw new Error(`${name} não devia conter "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const { InstallFunnelLive } = await server.ssrLoadModule("/src/screens/elo-install-funnel.jsx");
    const diaUm = {
      configured: true, granularity: "hour", hours: 0,
      meta_sync: { last_ok_at: new Date(Date.now() - 4 * 60_000).toISOString(), last_error: null },
      meta_totals: [
        { platform: "android", spend: 6.48, impressions: 496, link_clicks: 6, installs: 2 },
        { platform: "ios", spend: 10.15, impressions: 1175, link_clicks: 6, installs: 0 },
        { platform: "site", spend: 28.97, impressions: 359, link_clicks: 6, installs: 0 },
      ],
      meta_ads: [
        { platform: "android", campaign_name: "elo-app-android", ad_name: "ad002-seis-mil-degraus", spend: 0.87, impressions: 86, link_clicks: 2, installs: 1 },
        { platform: "site", campaign_name: "elo-vendas", ad_name: "ad005-aula-de-pintura", spend: 9, impressions: 100, link_clicks: 2, installs: 0 },
      ],
      meta_series: [{ b: "2026-12-04T12:00", platform: "android", installs: 1 }, { b: "2026-12-04T13:00", platform: "android", installs: 1 }],
      app_db: { new_users: 2, started: 2, joined_by_invite: 0, answered: 0, partner_joined: 0, subscribed: 0 },
      app_events: [],
    };
    const html = R(React.createElement(InstallFunnelLive, { initial: { data: diaUm } }));
    for (const t of ["Instalações ao vivo", "Meta atualizada há 4 min", "Hoje", "Android", "iPhone", "toques no botão",
      "instalações", "ad002-seis-mil-degraus", "Por instalação", "depois de instalar", "versão 1.1.1"]) has("funil de instalação", html, t);
    hasNot("funil de instalação sem passos do app", html, "gravado pelo app");

    const comApp = R(React.createElement(InstallFunnelLive, { initial: { data: {
      ...diaUm,
      meta_sync: { last_ok_at: null, last_error: "meta 400 código 17: limite de chamadas" },
      app_events: [{ platform: "android", installs: 3, updates: 1, onboarding_2: 3, onboarding_3: 2, started: 2, joined_by_invite: 0, answered: 1, invite_sent: 1, paywall_seen: 1, subscribe_tapped: 0, purchase_done: 0, purchase_failed: 0 }],
    } } }));
    for (const t of ["gravado pelo app", "abriram o app", "viram os planos", "A última busca na Meta falhou", "1 enviou convite", "1 atualizou o app (não é instalação)"]) has("funil com passos do app", comApp, t);
    hasNot("funil: convite não é degrau", comApp, "enviaram convite");

    has("funil carregando", R(React.createElement(InstallFunnelLive, {})), "carregando…");
    if (R(React.createElement(InstallFunnelLive, { initial: { data: { configured: false } } })).includes("Instalações ao vivo")) {
      throw new Error("sem a integração do banco do Elo o bloco some (a tela já explica o que falta)");
    }
    has("funil com erro", R(React.createElement(InstallFunnelLive, { initial: { error: "falhou" } })), "tenta de novo sozinha");
    console.log("✓ elo-install-funnel");
  } catch (err) {
    console.error(`✗ elo-install-funnel: ${err.message}`);
    failed++;
  }

  // ── As peças de história (components/story.jsx, 14/09) ──────────────────
  // O que as telas passam a compartilhar: aviso com prazo, corrente, funil,
  // barra de composição, ⓘ e a barra de filtros. Aqui se garante o que as
  // rodadas de crítica do handoff cobraram, não só que renderiza.
  try {
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const S = await server.ssrLoadModule("/src/components/story.jsx");

    // Aviso: título na cor do tom, botão NEUTRO (uma cor forte por linha).
    const aviso = R(React.createElement(S.AvisoTopo, {
      tom: "neg", titulo: "3 clientes em risco", nota: "o churn começa aqui",
      acao: { label: "abrir o primeiro", href: "#customers" },
    }));
    has("aviso", aviso, "3 clientes em risco");
    has("aviso", aviso, "abrir o primeiro");
    if (!/color:var\(--neg\)/.test(aviso)) throw new Error("o título do aviso deveria sair na cor do tom");
    const botao = (aviso.match(/<a [^>]*>/) || [""])[0];
    if (!botao.includes("var(--bg-1)")) throw new Error("não achei o botão do aviso");
    if (botao.includes("var(--neg)")) throw new Error("o botão do aviso tem que ficar neutro (uma cor forte por linha)");

    // Corrente: a seta viaja DENTRO do passo, senão o último passo quebra
    // sozinho pra segunda linha sem seta (crítica 1 da rodada 5).
    const corrente = R(React.createElement(S.CorrenteDoDinheiro, {
      passos: [
        { rotulo: "investido", valor: "R$ 18,4k" },
        { rotulo: "leads", valor: "214", taxa: "R$ 86", taxaNota: "por lead" },
        { rotulo: "receita", valor: "R$ 34,2k", tom: "pos", taxa: "1,9×" },
      ],
    }));
    has("corrente", corrente, "grid-template-columns:repeat(auto-fit");
    if ((corrente.match(/→/g) || []).length !== 2) throw new Error("3 passos pedem exatamente 2 setas");
    if (/flex-wrap/.test(corrente.split("grid-template-columns")[0])) throw new Error("a corrente não pode voltar a ser flex-wrap");

    // Funil: a passagem fica vermelha abaixo do piso e "—" no 1º degrau.
    const funil = R(React.createElement(S.FunilHorizontal, {
      degraus: [
        { rotulo: "visitas", valor: 1000 },
        { rotulo: "leads", valor: 300 },
        { rotulo: "clientes", valor: 200 },
      ],
    }));
    has("funil", funil, "—");
    has("funil", funil, "30%");
    has("funil", funil, "67%");
    const vermelhos = (funil.match(/color:var\(--neg\)/g) || []).length;
    if (vermelhos !== 1) throw new Error(`só a passagem de 30% devia estar em --neg, achei ${vermelhos}`);

    // Barra de composição: as fatias somam o total, e quando não somam o dev
    // é avisado em vez de a tela mentir em silêncio.
    const barra = R(React.createElement(S.BarraComposicao, {
      titulo: "128 contas no radar",
      fatias: [
        { rotulo: "em prospecção", valor: 38, cor: "var(--accent)" },
        { rotulo: "frias", valor: 69, cor: "var(--line-2)" },
        { rotulo: "viraram lead", valor: 21, cor: "var(--pos)" },
      ],
      total: 128,
    }));
    has("barra", barra, "128 contas no radar");
    has("barra", barra, "em prospecção");
    has("barra", barra, "30%");
    let avisou = false;
    const warn = console.warn;
    console.warn = () => { avisou = true; };
    try {
      R(React.createElement(S.BarraComposicao, { titulo: "x", fatias: [{ rotulo: "a", valor: 10 }], total: 100 }));
    } finally { console.warn = warn; }
    if (!avisou) throw new Error("fatia que não soma o total tem que avisar no console");

    // ⓘ: o TEXTO em --fg-3 (5,19:1). Só o glifo fica em --fg-4.
    const nota = R(React.createElement(S.InfoNota, null, "conclusão média 68%"));
    has("ⓘ", nota, "conclusão média 68%");
    if (!/color:var\(--fg-3\)/.test(nota)) throw new Error("o texto do ⓘ tem que sair em --fg-3");

    // Barra de filtros: o escondido ATIVO aparece mesmo com o "mais ▾" fechado.
    const filtros = [{ id: "all", label: "todas" }, { id: "out", label: "sem resposta", n: 5 }];
    const escondidos = [{ id: "closed", label: "encerradas", n: 2 }];
    const fechada = R(React.createElement(S.BarraFiltros, { valor: "all", onChange: () => {}, filtros, escondidos }));
    has("filtros", fechada, "mais ▾");
    if (fechada.includes("encerradas") && !fechada.includes("mais ▾")) throw new Error("escondido não deveria aparecer");
    const comAtivo = R(React.createElement(S.BarraFiltros, { valor: "closed", onChange: () => {}, filtros, escondidos }));
    has("filtros", comAtivo, "encerradas");
    if (comAtivo.includes("mais ▾")) throw new Error("com o escondido ativo, o \"mais ▾\" não faz sentido");

    console.log("✓ story");
  } catch (err) {
    console.error(`✗ story: ${err.message}`);
    failed++;
  }

  // ── A moldura dos painéis (components/overlay.jsx, 14/09) ───────────────
  // Eram cinco cores de véu e z-index de 60 a 1200 sem escala. Aqui se prova
  // que quem usa a peça herda UM véu e UMA camada, e que os painéis já
  // migrados não escrevem mais os valores na mão.
  try {
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const R = (el) => renderToString(wrap(el));
    const O = await server.ssrLoadModule("/src/components/overlay.jsx");

    const modal = R(React.createElement(O.Modal, { onClose: () => {}, label: "x", largura: 420 }, "miolo"));
    has("modal", modal, "var(--scrim)");
    has("modal", modal, "z-index:var(--z-modal)");
    has("modal", modal, "min(420px, 100%)");
    has("modal", modal, 'aria-modal="true"');

    const drawer = R(React.createElement(O.Drawer, { onClose: () => {}, label: "x" }, "miolo"));
    has("gaveta", drawer, "var(--scrim-soft)");
    has("gaveta", drawer, "z-index:var(--z-drawer)");
    has("gaveta", drawer, "justify-content:flex-end");

    has("passos", R(React.createElement(O.PassosDoPainel, { passos: ["cliente", "quadro resumo", "gerar"], atual: 1 })), "quadro resumo");

    // Os quatro painéis desta leva não podem mais trazer véu próprio.
    const migrados = [
      ["atalhos", "/src/screens/tasks/help.jsx", "ShortcutsHelp", { onClose: () => {} }],
      ["regras da coluna", "/src/screens/tasks/rules.jsx", "ColumnRulesModal", { col: { name: "A fazer", rules: {} }, users: [], isDoneCol: false, onSave: () => {}, onClose: () => {} }],
      ["baixa manual", "/src/components/manual-paid-modal.jsx", "ManualPaidModal", { link: { id: "l1", amount: 990, title: "Mensalidade" }, onClose: () => {}, onDone: () => {} }],
      ["excluir", "/src/components/ConfirmDelete.jsx", "ConfirmDelete", { entityKey: "customers", record: { id: "c1", name: "Cliente Teste" }, onClose: () => {}, onDeleted: () => {} }],
    ];
    for (const [nome, mod, exp, props] of migrados) {
      const m = await server.ssrLoadModule(mod);
      const comp = m[exp] || m.default;
      if (!comp) throw new Error(`${nome}: não achei o export ${exp}`);
      const html = R(React.createElement(comp, props));
      has(nome, html, "var(--scrim)");
      if (/oklch\(0 0 0 \/ 0\.4/.test(html)) throw new Error(`${nome} ainda escreve o véu na mão`);
      if (/z-index:80\b/.test(html)) throw new Error(`${nome} ainda escreve a camada na mão`);
    }

    // Nenhum véu solto: quem monta overlay usa os tokens, não o hexadecimal.
    // A varredura é do FONTE, porque o defeito é de escrita, não de render.
    {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const raiz = join(root, "src");
      const arquivos = [];
      const anda = async (dir) => {
        for (const e of await fs.readdir(dir, { withFileTypes: true })) {
          const f = path.join(dir, e.name);
          if (e.isDirectory()) await anda(f);
          else if (/\.jsx?$/.test(e.name)) arquivos.push(f);
        }
      };
      await anda(raiz);
      const soltos = [];
      for (const f of arquivos) {
        const txt = await fs.readFile(f, "utf8");
        for (const linha of txt.split("\n")) {
          if (!/position: "fixed", inset: 0/.test(linha)) continue;
          if (!/background: "(oklch|rgba|color-mix)/.test(linha)) continue;
          // Exceções deliberadas: o modo foco do treino (tela cheia escura), o
          // portão do treino (véu embaçado) e o ErrorBoundary (que não pode
          // depender de token pra aparecer quando tudo quebrou).
          if (/training-focus|error-boundary/.test(f)) continue;
          if (/backdropFilter/.test(linha)) continue;
          soltos.push(`${path.relative(raiz, f)}: ${linha.trim().slice(0, 80)}`);
        }
      }
      if (soltos.length) throw new Error(`véu escrito na mão em ${soltos.length} lugar(es):\n  ${soltos.join("\n  ")}`);
    }

    console.log("✓ overlay");
  } catch (err) {
    console.error(`✗ overlay: ${err.message}`);
    failed++;
  }

  // ── Pipeline: a seleção não pode ser controle morto (14/09) ─────────────
  // O checkbox do card existia desde sempre e não abria ação nenhuma. A barra
  // de massa é o que o torna vivo, e etapa com portão (Ganho pede valor e
  // plano, Perdido exige motivo) não pode ser movida em lote.
  try {
    const has = (name, html, must) => { if (!html.includes(must)) throw new Error(`${name} não contém "${must}"`); };
    const P = await server.ssrLoadModule("/src/screens/pipeline.jsx");
    if (!P.BulkBar) throw new Error("a barra de ações em massa sumiu");
    const bar = renderToString(wrap(React.createElement(P.BulkBar, {
      n: 3,
      stages: [{ stage: "Qualificação", travada: false }, { stage: "Ganho", travada: true }],
      users: [], onMove() {}, onAssign() {}, onTouch() {}, onClear() {},
    })));
    has("massa", bar, "leads selecionados");
    has("massa", bar, "mover para");
    has("massa", bar, "atribuir");
    has("massa", bar, "registrar toque");
    has("massa", bar, "limpar");
    console.log("✓ pipeline-massa");
  } catch (err) {
    console.error(`✗ pipeline-massa: ${err.message}`);
    failed++;
  }
} finally {
  await server.close();
}
if (failed) { console.error(`${failed} tela(s) falharam`); process.exit(1); }
console.log("smoke ok");
