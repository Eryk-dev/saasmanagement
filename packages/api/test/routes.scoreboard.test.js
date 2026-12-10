// Placar por pessoa/papel: /api/scoreboard/:saas agrega leads por owner (SDR) e
// closer, e clientes por owner (CS), no período, com meta da coleção `goals`.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");

const FUNNEL = [
  { stage: "Novo lead", kind: "novo", conv: 1, cadence: { firstTouchHours: 2 } },
  { stage: "Qualificando", kind: "qualificacao", conv: 1 },
  { stage: "Call agendada", kind: "call", conv: 1 },
  { stage: "No show", kind: "contato", conv: 1 }, // furo de call vai pra cá no fluxo atual (kind contato, identidade pelo nome)
  { stage: "Follow-up", kind: "followup", conv: 0.5 },
  { stage: "Ganho", kind: "ganho", conv: 1 },
  { stage: "Perdido", kind: "perdido", conv: 0 },
];

async function buildApp({ now: at = "2026-07-28T12:00:00.000Z" } = {}) {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNNEL });
  await repo.create("users", { id: "u_sdr", name: "Sara SDR", roles: ["sdr"] });
  await repo.create("users", { id: "u_clo", name: "Caio Closer", roles: ["closer"] });
  await repo.create("users", { id: "u_cs", name: "Cris CS", roles: ["integrator"] });
  const app = Fastify();
  // "hoje" fixo (28/07) pra o comparecimento separar call vencida de futura de
  // forma determinística — os fixtures marcam call em 07-10, sempre no passado.
  registerRoutes(app, repo, { scoreboard: { now: () => new Date(at) } });
  return { app, repo };
}

const now = "2026-07-10T12:00:00.000Z";
const win = "?since=2026-07-01&until=2026-07-31";

test("SDR: leads novos, calls agendadas (pela data da call) e SLA de 1º toque", async () => {
  const { app, repo } = await buildApp();
  // 2 leads do SDR criados na janela; 1 recebeu toque e tem call marcada, 1 nunca
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", stage: "Call agendada", createdAt: now, callAt: "2026-07-11T15:00:00.000Z" });
  await repo.create("leads", { id: "l2", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: now });
  await repo.create("activities", { id: "a1", saas: "leverads", lead: "l1", type: "call", author: "u_sdr", at: "2026-07-10T13:00:00.000Z" }); // toque 1h depois
  await repo.create("activities", { id: "a2", saas: "leverads", lead: "l1", type: "stage", author: "u_sdr", at: "2026-07-10T13:05:00.000Z", meta: { from: "Qualificando", to: "Call agendada" } });
  await repo.create("activities", { id: "a3", saas: "leverads", lead: "l1", type: "call", author: "u_sdr", at: "2026-07-10T14:00:00.000Z", meta: { reschedule: false, event: "reschedule" } }); // cliente pediu pra remarcar

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.name, "Sara SDR");
  assert.equal(s.leadsNew, 2);
  assert.equal(s.contacted, 1);            // l1: 1º contato humano do período foi dele
  assert.equal(s.reschedules, 1);          // 1 remarcação na confirmação (evento, credita contato)
  assert.equal(s.callsBooked, 1);          // 1 call marcada (callAt na janela, régua única)
  assert.equal(s.bookingRate, 100);        // calls ÷ contatados = 1/1
  assert.equal(s.firstTouchMedianH, 1);    // l1 tocado 1h depois
  assert.equal(s.withinSla, 1);            // dentro das 2h da cadência
  await app.close();
});

test("contato por WhatsApp do cockpit conta (SDR e funil do time), sem virar atividade", async () => {
  const { app, repo } = await buildApp();
  // Lead do SDR SEM nenhum toque na timeline — só uma mensagem ENVIADA no inbox.
  await repo.create("leads", { id: "lw", saas: "leverads", owner: "u_sdr", stage: "Qualificando", createdAt: now });
  await repo.create("wa_messages", { id: "m1", saas: "leverads", leadId: "lw", direction: "out", author: "u_sdr", at: "2026-07-10T15:00:00.000Z" });
  // Mensagem RECEBIDA (in) do lead não conta como contato NOSSO.
  await repo.create("wa_messages", { id: "m2", saas: "leverads", leadId: "lw", direction: "in", author: "", at: "2026-07-10T15:01:00.000Z" });
  // Autor que NÃO é usuário do time (fluxo de ligação, drip) = automação:
  // alcança o lead mas não conta como contato do time (decisão do Leo, 24/07).
  await repo.create("leads", { id: "lo", saas: "leverads", owner: "outro", stage: "Qualificando", createdAt: now });
  await repo.create("wa_messages", { id: "m3", saas: "leverads", leadId: "lo", direction: "out", author: "fluxo-ligacao", at: now });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.contacted, 1);                    // lw contado pela mensagem enviada, sem atividade
  assert.equal(sb.team.contacted, 1);              // só o contato HUMANO (lw); automação fora
  assert.equal(sb.team.automationReached, 1);      // lo alcançado pela automação, informativo
  // O FUNIL conta alcance por QUALQUER canal (Leo, 03/09): lo entra na coorte
  // alcançada e na taxa de contato, mesmo fora do total humano acima.
  assert.equal(sb.team.reachedCohort, 2);          // lw (humano) + lo (automação)
  assert.equal(sb.team.contactedCohort, 1);        // recorte humano do tooltip
  assert.equal(sb.team.contactRate, 100);          // 2 alcançados ÷ 2 que entraram
  // Não criou atividade de cadência (o inbox segue separado da timeline).
  assert.equal((await repo.list("activities")).length, 0);
  await app.close();
});

test("SDR: show-rate (não compareceu) e calls→ganho sobre o cohort de calls", async () => {
  const { app, repo } = await buildApp();
  const mk = async (id, stage, extra = {}) => {
    // call marcada na janela (callAt = a régua única de call agendada)
    await repo.create("leads", { id, saas: "leverads", owner: "u_sdr", stage, createdAt: now, callAt: now, ...extra });
  };
  await mk("b1", "Ganho", { amount: 500, stageSince: now });   // compareceu + fechou
  await mk("b2", "Follow-up");                                 // compareceu (avançou), não fechou
  await mk("b3", "Perdido", { lostReason: "nao_compareceu", stageSince: now }); // NÃO compareceu
  await mk("b4", "Perdido", { lostReason: "preco", stageSince: now });          // compareceu (perdeu por outro motivo)
  await mk("b5", "Call agendada");                             // ainda não resolvido (não conta)

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.callsBooked, 5);
  assert.equal(s.shown, 3);           // b1,b2,b4
  // Não compareceram = b3 (nao_compareceu) + b5 (call vencida parada em Call
  // agendada, nunca aconteceu) — Leo (25/07): o gap agendadas−realizadas é isso.
  assert.equal(s.noShow, 2);
  assert.equal(s.pending, 0);         // nenhuma call futura (todas em 07-10)
  // Comparecimento = realizadas ÷ (realizadas + não compareceram) = 3/5 = 60%.
  assert.equal(s.showRate, 60);
  assert.equal(s.showRate, sb.team.showRate); // SDR único = o número do funil
  assert.equal(s.wonFromCalls, 1);    // b1
  assert.equal(s.callWinRate, 20);    // 1 / 5
  await app.close();
});

test("Closer: conversão na call, ganhos (handoff), receita, ciclo call→ganho", async () => {
  const { app, repo } = await buildApp();
  // Fechamento = TRANSIÇÃO pra Ganho/Integração (stage activity); o valor entra nessa passagem.
  const mkWin = async (id, amount, callAt, winAt) => {
    await repo.create("leads", { id, saas: "leverads", closer: "u_clo", stage: "Ganho", amount, createdAt: "2026-07-02T10:00:00.000Z", stageSince: winAt, callAt });
    await repo.create("activities", { id: `st_${id}`, saas: "leverads", lead: id, type: "stage", at: winAt, meta: { from: "Follow-up", to: "Ganho" } });
  };
  await mkWin("w1", 600, "2026-07-05T10:00:00.000Z", "2026-07-08T10:00:00.000Z"); // call 05 → ganho 08 = 3d
  await mkWin("w2", 400, "2026-07-06T10:00:00.000Z", "2026-07-09T10:00:00.000Z"); // call 06 → ganho 09 = 3d
  // call que ACONTECEU mas perdeu por preço (compareceu, não fechou)
  await repo.create("leads", { id: "x1", saas: "leverads", closer: "u_clo", stage: "Perdido", lostReason: "preco", createdAt: "2026-07-01T10:00:00.000Z", stageSince: "2026-07-06T10:00:00.000Z", callAt: "2026-07-04T10:00:00.000Z" });
  // NO-SHOW: call agendada mas não compareceu (fora de callsShown)
  await repo.create("leads", { id: "x2", saas: "leverads", closer: "u_clo", stage: "Perdido", lostReason: "nao_compareceu", createdAt: "2026-07-01T10:00:00.000Z", stageSince: "2026-07-07T10:00:00.000Z", callAt: "2026-07-07T10:00:00.000Z" });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.calls, 4);             // w1,w2,x1,x2 têm callAt na janela
  assert.equal(c.callsShown, 3);        // w1,w2,x1 aconteceram; x2 é no-show
  assert.equal(c.won, 2);               // w1,w2 transicionaram pra Ganho na janela
  assert.equal(c.revenue, 1000);
  assert.equal(c.ticket, 500);          // 1000/2
  assert.equal(c.conversaoCall, 66.67); // 2 ganhos ÷ 3 compareceram
  assert.equal(c.winRateCall, 50);      // 2 ÷ 4 agendadas
  assert.equal(c.revenuePerCall, 250);  // 1000 ÷ 4
  assert.equal(c.cycleDays, 3);         // mediana call→ganho: 3d, 3d
  assert.equal(c.lost, 2);              // x1, x2
  await app.close();
});

test("Closer: venda pela régua oficial (isWonLead + wonAt), com fallbacks pro lead sem carimbo", async () => {
  const { app, repo } = await buildApp();
  // Venda carimbada (wonAt): a data oficial, mesmo que o card já tenha andado.
  await repo.create("leads", { id: "wc", saas: "leverads", closer: "u_clo", stage: "Integração", amount: 5000, customerId: "cc", wonAt: now, createdAt: now, stageSince: "2026-08-02T10:00:00.000Z" });
  // u_cs é integrator (CS) e fechou um lead — o papel não censura o placar; o
  // ganho dele conta. Lead legado sem wonAt: fallback no stageSince.
  await repo.create("leads", { id: "wx", saas: "leverads", closer: "u_cs", stage: "Ganho", amount: 7000, createdAt: now, stageSince: now });
  // Lead ganho SEM carimbo nenhum: cai no startedAt do cliente vinculado.
  await repo.create("leads", { id: "wy", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 3000, createdAt: now });
  await repo.create("customers", { id: "cy", saas: "leverads", name: "Y", leadId: "wy", startedAt: "2026-07-09" });
  // Venda carimbada FORA da janela (junho): não entra no placar de julho,
  // mesmo com o card ainda em Ganho.
  await repo.create("leads", { id: "wz", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 900, customerId: "cz", wonAt: "2026-06-02T10:00:00.000Z", createdAt: "2026-06-01T10:00:00.000Z", stageSince: now });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const cs = sb.closer.find((p) => p.user === "u_cs");
  assert.equal(cs.won, 1);
  assert.equal(cs.revenue, 7000);
  const clo = sb.closer.find((p) => p.user === "u_clo");
  assert.equal(clo.won, 2);              // wc (wonAt) + wy (fallback via cliente); wz vendeu em junho
  assert.equal(clo.revenue, 8000);
  await app.close();
});

test("meta por pessoa (user-scope) e por papel (role-scope) anexadas ao placar", async () => {
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: now });
  // meta específica do Caio (user) vence a meta geral de closer (role)
  await repo.create("goals", { id: "g1", saas: "leverads", scope: "role", key: "closer", metric: "won", target: 8, period: "month" });
  await repo.create("goals", { id: "g2", saas: "leverads", scope: "user", key: "u_clo", metric: "won", target: 12, period: "month" });
  await repo.create("goals", { id: "g3", saas: "leverads", scope: "role", key: "sdr", metric: "callsBooked", target: 40, period: "month" });
  await repo.create("leads", { id: "w1", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });
  await repo.create("activities", { id: "st_gw1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.goals.won.target, 12);   // user vence role
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.goals.callsBooked.target, 40); // role aplica quando não há user

  // metas de TAXA do SDR (role-scope) chegam anexadas por métrica
  await repo.create("goals", { id: "g4", saas: "leverads", scope: "role", key: "sdr", metric: "bookingRate", target: 30, period: "month" });
  await repo.create("goals", { id: "g5", saas: "leverads", scope: "role", key: "sdr", metric: "contactRate", target: 80, period: "month" });
  const sb2 = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s2 = sb2.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s2.goals.bookingRate.target, 30);
  assert.equal(s2.goals.contactRate.target, 80);
  await app.close();
});

test("CS: contas ativas e novas por owner do cliente", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-07-05T10:00:00.000Z" });
  await repo.create("customers", { id: "c2", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" }); // antiga
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const cs = sb.cs.find((x) => x.user === "u_cs");
  assert.equal(cs.activeAccounts, 2);
  assert.equal(cs.newAccounts, 1); // só c1 começou na janela
  assert.equal(cs.retentionRate, 100); // sem churn = 100%
  assert.equal(cs.nps, null);           // sem resposta de NPS
  await app.close();
});

test("CS: retenção cai com churn na janela e ÍNDICE de NPS das contas do owner", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  await repo.create("customers", { id: "c2", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  await repo.create("customers", { id: "c3", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  // 1 cliente com churn (endedAt — o evento do mecanismo de churn) na janela
  // → churn 1 sobre base 4 (3 ativas + 1 churnada); churnado sai das ativas.
  await repo.create("customers", { id: "cx", saas: "leverads", owner: "u_cs", startedAt: "2026-04-01T10:00:00.000Z", endedAt: "2026-07-10T10:00:00.000Z", churnReason: "preco" });
  // NPS: duas respostas das contas dele. Desde 13/09/2026 o card mostra o
  // ÍNDICE clássico (promotores − detratores), não a média das notas: 9 é
  // promotor, 7 é neutro, nenhum detrator → (1 − 0) / 2 × 100 = 50. Média daria
  // 8, que é outra régua e não é o que o bônus de "NPS >= 80" cobra.
  await repo.create("nps", { id: "n1", saas: "leverads", customer: "c1", score: 9 });
  await repo.create("nps", { id: "n2", saas: "leverads", customer: "c2", score: 7 });

  const cs = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().cs.find((x) => x.user === "u_cs");
  assert.equal(cs.churned, 1);
  assert.equal(cs.activeAccounts, 3); // cx churnada sai da carteira ativa
  assert.equal(cs.retentionRate, 75); // (4 - 1) / 4 × 100
  assert.equal(cs.nps, 50);
  assert.equal(cs.npsCount, 2);
  assert.equal(cs.npsPromoters, 1);
  assert.equal(cs.npsDetractors, 0);
  await app.close();
});

test("CS: upsell (fatura kind:upsell) conta e soma R$ pelo dono do cliente", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  await repo.create("customers", { id: "c2", saas: "leverads", owner: "outro", startedAt: "2026-05-01T10:00:00.000Z" });
  // upsell na janela, cliente do u_cs → conta e soma
  await repo.create("invoices", { id: "u1", saas: "leverads", customer: "c1", kind: "upsell", status: "paid", amount: 1200, paidAt: "2026-07-08T12:00:00.000Z" });
  // upsell FORA da janela → não conta
  await repo.create("invoices", { id: "u2", saas: "leverads", customer: "c1", kind: "upsell", status: "paid", amount: 999, paidAt: "2026-06-01T12:00:00.000Z" });
  // fatura normal (renewal) na janela → não é upsell
  await repo.create("invoices", { id: "r1", saas: "leverads", customer: "c1", kind: "renewal", status: "paid", amount: 500, paidAt: "2026-07-09T12:00:00.000Z" });
  // upsell de cliente de OUTRO dono → não entra no card do u_cs
  await repo.create("invoices", { id: "u3", saas: "leverads", customer: "c2", kind: "upsell", status: "paid", amount: 700, paidAt: "2026-07-08T12:00:00.000Z" });

  // upsell de cliente de outro dono VENDIDO pelo u_cs (soldBy manda) → conta pra ele
  await repo.create("invoices", { id: "u4", saas: "leverads", customer: "c2", kind: "upsell", status: "paid", amount: 300, paidAt: "2026-07-12T12:00:00.000Z", soldBy: "u_cs" });
  // upsell A RECEBER na janela: conta no nº, mas o R$ é só o que caiu
  await repo.create("invoices", { id: "u5", saas: "leverads", customer: "c1", kind: "upsell", status: "open", amount: 5000, dueDate: "2026-07-20T12:00:00.000Z", soldBy: "u_cs" });
  // upsell de cliente do u_cs vendido por OUTRO → vai pro outro
  await repo.create("invoices", { id: "u6", saas: "leverads", customer: "c1", kind: "upsell", status: "paid", amount: 400, paidAt: "2026-07-12T12:00:00.000Z", soldBy: "outro" });

  const res = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().cs;
  const cs = res.find((x) => x.user === "u_cs");
  assert.equal(cs.upsells, 3); // u1 (dono, sem carimbo) + u4 + u5
  assert.equal(cs.upsellRevenue, 1500); // 1200 + 300; o aberto (u5) não caiu
  const outro = res.find((x) => x.user === "outro");
  assert.equal(outro.upsells, 2); // u3 (dono) + u6 (soldBy)
  assert.equal(outro.upsellRevenue, 1100);
  await app.close();
});

// Indicação tem DONO desde 12/09/2026: o prêmio da coleta é do colaborador, e
// o total do time aparecendo igual em todo card de CS não dava pra conferir nem
// pagar. O card agora conta o que a PESSOA colheu (indicação estruturada:
// cliente indicador + coletor); o total do time vive no bloco `referrals`.
test("CS: indicações do card = o que a PESSOA colheu; o total do time fica no bloco próprio", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  await repo.create("customers", { id: "cu_ind", saas: "leverads", name: "Quem indicou", startedAt: "2026-05-01T10:00:00.000Z" });
  // colhidas pelo CS (estruturadas)
  await repo.create("leads", { id: "r1", saas: "leverads", stage: "Novo lead", referredByCustomer: "cu_ind", referralCollectedBy: "u_cs", referralAt: now, createdAt: now });
  await repo.create("leads", { id: "r2", saas: "leverads", stage: "Novo lead", referredByCustomer: "cu_ind", referralCollectedBy: "u_cs", referralAt: now, createdAt: now });
  // colhida por OUTRA pessoa: não entra no card do CS
  await repo.create("leads", { id: "r3", saas: "leverads", stage: "Novo lead", referredByCustomer: "cu_ind", referralCollectedBy: "u_sdr", referralAt: now, createdAt: now });
  // legado só no texto da origem: conta no total do time, não tem coletor pra creditar
  await repo.create("leads", { id: "r4", saas: "leverads", stage: "Novo lead", source: "Indicação", createdAt: now });
  // fora da janela
  await repo.create("leads", { id: "r5", saas: "leverads", stage: "Novo lead", referredByCustomer: "cu_ind", referralCollectedBy: "u_cs", referralAt: "2026-06-01T10:00:00.000Z", createdAt: "2026-06-01T10:00:00.000Z" });

  const body = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  assert.equal(body.cs.find((x) => x.user === "u_cs").referrals, 2);
  assert.equal(body.referrals.team, 4);                       // as 3 estruturadas da janela + a legada
  assert.deepEqual(body.referrals.rates, { meeting: 100, closed: 500 });
  const quem = body.referrals.people.map((p) => [p.user, p.collected]);
  assert.deepEqual(quem.sort(), [["u_cs", 2], ["u_sdr", 1]]);  // qualquer papel coleta e aparece
  await app.close();
});

// 7 × a carteira pedia centenas de indicações por mês numa base de 90 clientes:
// meta impossível é meta que ninguém persegue. Virou 20% da carteira.
test("CS: meta de indicação deriva da base (20% da carteira, mínimo 1)", async () => {
  const { app, repo } = await buildApp();
  for (let i = 1; i <= 10; i++) await repo.create("customers", { id: `c${i}`, saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  const cs = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().cs.find((x) => x.user === "u_cs");
  assert.equal(cs.goals.referrals.target, 2); // 20% de 10 contas
  assert.equal(cs.goals.referrals.scope, "derived");
  await app.close();
});

test("CS: carteira pequena não zera a meta de indicação (arredonda pra 1)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  const cs = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().cs.find((x) => x.user === "u_cs");
  assert.equal(cs.goals.referrals.target, 1);
  await app.close();
});

test("CS: meta de indicação manual (role) vence a derivada da base", async () => {
  const { app, repo } = await buildApp();
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: "2026-05-01T10:00:00.000Z" });
  await repo.create("goals", { id: "g1", saas: "leverads", scope: "role", key: "integrator", metric: "referrals", target: 50, period: "month" });
  const cs = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().cs.find((x) => x.user === "u_cs");
  assert.equal(cs.goals.referrals.target, 50); // manual vence, não reparte (team:false)
  assert.equal(cs.goals.referrals.scope, "role");
  await app.close();
});

test("leadsPrev conta os leads da janela anterior (base da meta dinâmica)", async () => {
  const { app, repo } = await buildApp();
  // 3 leads do SDR na semana passada, 1 na atual
  await repo.create("leads", { id: "p1", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: "2026-06-25T10:00:00.000Z" });
  await repo.create("leads", { id: "p2", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: "2026-06-27T10:00:00.000Z" });
  await repo.create("leads", { id: "p3", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: "2026-06-30T10:00:00.000Z" });
  await repo.create("leads", { id: "cur", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: now });

  const url = `/api/scoreboard/leverads?since=2026-07-01&until=2026-07-31&prevSince=2026-06-24&prevUntil=2026-06-30`;
  const s = (await app.inject({ url })).json().sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.leadsNew, 1);    // só 'cur' na janela atual
  assert.equal(s.leadsPrev, 3);   // p1,p2,p3 na janela anterior

  // sem prevSince/prevUntil → leadsPrev null
  const s2 = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().sdr.find((x) => x.user === "u_sdr");
  assert.equal(s2.leadsPrev, null);
  await app.close();
});

test("CS: responsável do papel aparece mesmo sem conta (pra ver a meta)", async () => {
  const { app } = await buildApp(); // u_cs é integrator, sem nenhuma conta
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const cs = sb.cs.find((x) => x.user === "u_cs");
  assert.ok(cs, "o CS aparece mesmo com 0 contas");
  assert.equal(cs.activeAccounts, 0);
  assert.equal(cs.retentionRate, null);
  await app.close();
});

test("SDR e closer do papel aparecem mesmo com 0 atividade na janela (pra ver a meta)", async () => {
  // Janela vazia (jun/2026, antes de todo o dataset): o SDR e o closer não têm
  // lead/call/ganho ali. Antes o placar os SUMIA (filtro por atividade), então
  // o "Desempenho do time" perdia o SDR no filtro Hoje. Agora o membro do papel
  // fica (igual ao CS), mostrando zeros e a meta.
  const { app } = await buildApp();
  const empty = "?since=2026-06-01&until=2026-06-30";
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${empty}` })).json();
  const sdr = sb.sdr.find((x) => x.user === "u_sdr");
  assert.ok(sdr, "o SDR aparece mesmo sem atividade na janela");
  assert.equal(sdr.leadsNew, 0);
  assert.equal(sdr.callsBooked, 0);
  const clo = sb.closer.find((x) => x.user === "u_clo");
  assert.ok(clo, "o closer aparece mesmo sem atividade na janela");
  assert.equal(clo.calls, 0);
  assert.equal(clo.won, 0);
  await app.close();
});

test("Mídia social: papel aparece com a demanda de conteúdo (produção 0 por ora)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("users", { id: "u_soc", name: "Vini Vídeo", roles: ["social"] });
  await repo.create("goals", { id: "gp", saas: "leverads", scope: "role", key: "social", metric: "postsPerMonth", target: 30, period: "month" });
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s = sb.social.find((x) => x.user === "u_soc");
  assert.ok(s, "o responsável social aparece");
  assert.equal(s.postsPerMonth, 0);        // produção não conectada ainda
  assert.equal(s.goals.postsPerMonth.target, 30); // a meta (demanda) aparece
  await app.close();
});

test("No show por ETAPA conta como furo (SDR, closer e time), não só o motivo de perda", async () => {
  const { app, repo } = await buildApp();
  const mk = async (id, stage, extra = {}) => {
    await repo.create("leads", { id, saas: "leverads", owner: "u_sdr", closer: "u_clo", stage, createdAt: now, callAt: now, ...extra });
    await repo.create("activities", { id: `st_${id}`, saas: "leverads", lead: id, type: "stage", author: "u_sdr", at: now, meta: { from: "Qualificando", to: "Call agendada" } });
  };
  await mk("s1", "Ganho", { amount: 300, stageSince: now });
  await mk("s2", "No show"); // furou: parado na etapa de No show (sem motivo de perda)
  await repo.create("activities", { id: "won_s1", saas: "leverads", lead: "s1", type: "stage", author: "u_clo", at: now, meta: { from: "Call agendada", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.callsBooked, 2);
  assert.equal(s.noShow, 1);       // s2 pela ETAPA
  assert.equal(s.shown, 1);        // s1
  assert.equal(s.showRate, 50);
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.calls, 2);
  assert.equal(c.callsShown, 1);   // a call do s2 não aconteceu
  assert.equal(sb.team.noShow, 1);
  assert.equal(sb.team.showRate, 50);
  await app.close();
});

test("Funil do TIME: contato humano, agendamento, comparecimento, call→ganho e ponta a ponta", async () => {
  const { app, repo } = await buildApp();
  // 4 leads que viraram call na janela (safra de calls), sem recorte por pessoa.
  // Contatado = lead com TOQUE (whatsapp/call/…) — a mesma régua da Análise de
  // Pace (funnelCounts); um lead agendado teve toque antes.
  const mkBooked = async (id, stage, extra = {}) => {
    await repo.create("leads", { id, saas: "leverads", stage, createdAt: now, callAt: now, ...extra });
    await repo.create("activities", { id: `tq_${id}`, saas: "leverads", lead: id, type: "whatsapp", author: "u_sdr", at: now });
    await repo.create("activities", { id: `st_${id}`, saas: "leverads", lead: id, type: "stage", author: "u_sdr", at: now, meta: { from: "Qualificando", to: "Call agendada" } });
  };
  await mkBooked("t1", "Ganho", { amount: 800, stageSince: now });                  // compareceu + fechou
  await mkBooked("t2", "Follow-up");                                                // compareceu, não fechou
  await mkBooked("t3", "Perdido", { lostReason: "nao_compareceu", stageSince: now }); // NÃO compareceu
  await mkBooked("t4", "Call agendada");                                            // ainda não resolvido
  await repo.create("activities", { id: "won_t1", saas: "leverads", lead: "t1", type: "stage", author: "u_clo", at: now, meta: { from: "Call agendada", to: "Ganho" } });
  // lead só CONTATADO (toque, sem call)
  await repo.create("leads", { id: "t5", saas: "leverads", stage: "Qualificando", createdAt: now });
  await repo.create("activities", { id: "tq_t5", saas: "leverads", lead: "t5", type: "whatsapp", author: "u_sdr", at: now });
  // lead sem toque nenhum: não conta como contatado
  await repo.create("leads", { id: "t6", saas: "leverads", stage: "Novo lead", createdAt: now });
  // meta de TAXA role-scope anexada pra colorir a régua da Visão geral
  await repo.create("goals", { id: "gb", saas: "leverads", scope: "role", key: "sdr", metric: "bookingRate", target: 35, period: "month" });

  const t = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().team;
  assert.equal(t.leadsNew, 6);
  assert.equal(t.contacted, 5);      // t1..t5 têm toque; t6 não
  assert.equal(t.callsBooked, 4);
  assert.equal(t.bookingRate, 80);   // 4 calls ÷ 5 contatados
  assert.equal(t.shown, 2);          // t1, t2 aconteceram
  assert.equal(t.noShow, 2);         // t3 (nao_compareceu) + t4 (call vencida parada, não veio)
  assert.equal(t.pending, 0);        // nenhuma call marcada pro futuro
  assert.equal(t.showRate, 50);      // realizadas ÷ (realizadas + não compareceram) = 2 ÷ 4
  assert.equal(t.wonFromCalls, 1);   // t1
  assert.equal(t.callWinRate, 25);   // 1 ÷ 4 agendadas
  assert.equal(t.closeRate, 50);     // 1 ÷ 2 realizadas
  assert.equal(t.won, 1);            // ganhos totais no período (transição do t1)
  assert.equal(t.revenue, 800);
  assert.equal(t.leadToWin, 16.67);  // 1 ganho ÷ 6 leads criados
  assert.equal(t.paceAdjust, null);  // sem histórico pré-cockpit neste produto
  assert.equal(t.goals.bookingRate.target, 35);
  await app.close();
});

// Call marcada pro FUTURO não é no-show (Leo, 25/07): o gap agendadas−realizadas
// é no-show + futuro; separar deixa o comparecimento medir só o que já passou.
test("Funil do TIME: call futura conta como agendada PENDENTE, não como no-show", async () => {
  const { app, repo } = await buildApp(); // hoje = 28/07
  // call que já aconteceu (compareceu, avançou)
  await repo.create("leads", { id: "past", saas: "leverads", owner: "u_sdr", stage: "Follow-up", createdAt: now, callAt: "2026-07-20T12:00:00.000Z" });
  // call marcada pro futuro (30/07): ainda vai acontecer
  await repo.create("leads", { id: "fut", saas: "leverads", owner: "u_sdr", stage: "Call agendada", createdAt: now, callAt: "2026-07-30T12:00:00.000Z" });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const t = sb.team;
  assert.equal(t.callsBooked, 2);   // as duas agendadas (agendadas = realizadas + não-veio + futuro)
  assert.equal(t.shown, 1);         // só a que já aconteceu
  assert.equal(t.noShow, 0);        // a futura NÃO é no-show
  assert.equal(t.pending, 1);       // a futura fica pendente
  assert.equal(t.showRate, 100);    // 1 ÷ (1 realizada + 0 não-veio) — a futura fora da conta
  const s = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s.pending, 1);
  assert.equal(s.showRate, 100);    // SDR único = o número do funil
  await app.close();
});

// A régua do funil é ATIVIDADE no período, não a coorte de entrada: um lead que
// ENTROU antes da janela mas foi tocado / marcou call / fechou DENTRO dela conta
// no funil (senão o topo ficava MENOR que a soma dos cards, que contam a
// atividade toda) — é o conserto que o Leo pediu (24/07).
test("Funil do TIME: conta a atividade do período, não só a safra que entrou", async () => {
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "old1", saas: "leverads", stage: "Ganho", amount: 900, createdAt: "2026-05-01T10:00:00.000Z", callAt: now, stageSince: now });
  await repo.create("activities", { id: "tq_old1", saas: "leverads", lead: "old1", type: "whatsapp", author: "u_sdr", at: now });
  await repo.create("activities", { id: "st_old1", saas: "leverads", lead: "old1", type: "stage", author: "u_sdr", at: now, meta: { from: "Qualificando", to: "Call agendada" } });
  await repo.create("activities", { id: "won_old1", saas: "leverads", lead: "old1", type: "stage", author: "u_clo", at: now, meta: { from: "Call agendada", to: "Ganho" } });

  const t = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json().team;
  assert.equal(t.leadsNew, 0);      // entrou em maio: fora da janela de leads novos
  assert.equal(t.contacted, 1);     // mas foi TOCADO na janela → conta na atividade
  assert.equal(t.callsBooked, 1);   // marcou call na janela → conta
  assert.equal(t.shown, 1);         // compareceu
  assert.equal(t.wonFromCalls, 1);  // e fechou pela call
  assert.equal(t.won, 1);           // ganho no período
  await app.close();
});

// Com um ÚNICO SDR na vaga, TODO contato humano credita nele (Leo, 25/07): o
// funil de prospecção é dele, mesmo quando um closer respondeu o lead. A soma
// segue fechando exata com o total; com 2+ SDRs volta a atribuição por autor.
test("Funil do TIME: contactedBy credita tudo no SDR único (closer que tocou conta pro SDR)", async () => {
  const { app, repo } = await buildApp();
  // l1: SDR tocou às 9h, closer ligou às 10h → conta 1x, atribuído ao SDR.
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", stage: "Qualificando", createdAt: now });
  await repo.create("activities", { id: "c1", saas: "leverads", lead: "l1", type: "whatsapp", author: "u_sdr", at: "2026-07-10T09:00:00.000Z" });
  await repo.create("activities", { id: "c2", saas: "leverads", lead: "l1", type: "call", author: "u_clo", at: "2026-07-10T10:00:00.000Z" });
  // l2: só o closer ligou (follow-up dele).
  await repo.create("leads", { id: "l2", saas: "leverads", owner: "u_sdr", stage: "Follow-up", createdAt: now });
  await repo.create("activities", { id: "c3", saas: "leverads", lead: "l2", type: "call", author: "u_clo", at: "2026-07-10T11:00:00.000Z" });
  // l3: só mensagem ENVIADA no inbox pelo closer (sem atividade na timeline).
  await repo.create("leads", { id: "l3", saas: "leverads", owner: "", stage: "Novo lead", createdAt: now });
  await repo.create("wa_messages", { id: "w1", saas: "leverads", leadId: "l3", direction: "out", author: "u_clo", at: "2026-07-10T12:00:00.000Z" });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  assert.equal(sb.team.contacted, 3);
  // u_sdr é o ÚNICO SDR: os toques do closer (l1 também, l2, l3) creditam nele.
  assert.deepEqual(sb.team.contactedBy, [{ user: "u_sdr", name: "Sara SDR", leads: 3 }]);
  assert.equal(sb.sdr.find((x) => x.user === "u_sdr").contacted, 3); // card = funil
  await app.close();
});

test("Funil do TIME: histórico pré-cockpit (product.paceAdjust) soma ao funil da Visão geral", async () => {
  const { app, repo } = await buildApp();
  await repo.update("products", "leverads", { paceAdjust: { contacted: 80, booked: 10, shown: 10, won: 7 } });
  await repo.create("leads", { id: "a1", saas: "leverads", stage: "Ganho", amount: 500, createdAt: now, callAt: now, stageSince: now });
  await repo.create("activities", { id: "tq_a1", saas: "leverads", lead: "a1", type: "whatsapp", author: "u_sdr", at: now });
  await repo.create("activities", { id: "st_a1", saas: "leverads", lead: "a1", type: "stage", author: "u_sdr", at: now, meta: { from: "Qualificando", to: "Call agendada" } });
  await repo.create("activities", { id: "wa1", saas: "leverads", lead: "a1", type: "stage", author: "u_clo", at: now, meta: { from: "Call agendada", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const t = sb.team;
  // `won` do ajuste é IGNORADO (ganho segue os registros, decisão do Leo 24/07:
  // as vendas pré-cockpit têm wonAt real — somar de novo contaria em dobro).
  assert.deepEqual(t.paceAdjust, { contacted: 80, booked: 10, shown: 10 });
  assert.equal(t.leadsNew, 1);        // 1 lead logado (sem ajuste de leads)
  assert.equal(t.contacted, 81);      // 1 + 80
  assert.equal(t.callsBooked, 11);    // 1 + 10
  assert.equal(t.shown, 11);          // 1 + 10
  assert.equal(t.wonFromCalls, 1);    // SEM +7: só a safra registrada
  assert.equal(t.won, 1);             // ganhos do período = registros = soma dos closers
  // Histórico nas PESSOAS (Leo, 24-25/07): contato E agendadas no SDR (o card
  // dele = topo do funil), realizadas nos closers — a soma fecha com o funil.
  const sdrC = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(sdrC.contacted, 81);            // 1 orgânico + 80
  assert.equal(sdrC.callsBooked, 11);          // 1 orgânico + 10 (= tile do funil)
  assert.deepEqual(t.contactedBy, [{ user: "u_sdr", name: "Sara SDR", leads: 81 }]);
  const clo = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(clo.calls, 0);         // agendadas são do SDR; o closer só as que aconteceram com ele
  // "Calls realizadas" do card MOSTRA o histórico (Leo quer manter o número);
  // a Call→ganho divide por ele, então o card fecha e o funil = soma deles.
  assert.equal(clo.callsShown, 10);   // 0 real + 10 do histórico de REALIZADAS
  assert.equal(t.shown, 11);          // 1 real + 10 histórico = soma dos closers
  await app.close();
});

// O pré-cockpit compensa leads trabalhados ANTES do time registrar atividade no
// cockpit. Numa janela recente (que começa no/depois do 1º registro), o funil
// tem que seguir o filtro e mostrar só o dado real — senão "ontem" aparecia com
// contatados > leads. Época = 1º dia com atividade do produto (aqui, 07-10).
test("Funil do TIME: janela recente (a partir do 1º registro) NÃO soma o pré-cockpit", async () => {
  const { app, repo } = await buildApp();
  await repo.update("products", "leverads", { paceAdjust: { contacted: 80, booked: 10, shown: 10, won: 7 } });
  await repo.create("leads", { id: "a1", saas: "leverads", stage: "Ganho", amount: 500, createdAt: now, callAt: now, stageSince: now });
  await repo.create("activities", { id: "tq_a1", saas: "leverads", lead: "a1", type: "whatsapp", author: "u_sdr", at: now });
  await repo.create("activities", { id: "st_a1", saas: "leverads", lead: "a1", type: "stage", author: "u_sdr", at: now, meta: { from: "Qualificando", to: "Call agendada" } });
  await repo.create("activities", { id: "wa1", saas: "leverads", lead: "a1", type: "stage", author: "u_clo", at: now, meta: { from: "Call agendada", to: "Ganho" } });

  // Janela que começa NO dia do 1º registro (07-10): não alcança o pré-cockpit.
  const t = (await app.inject({ url: `/api/scoreboard/leverads?since=2026-07-10&until=2026-07-31` })).json().team;
  assert.equal(t.paceAdjust, null);   // ajuste some quando a janela não alcança a época
  assert.equal(t.contacted, 1);       // só o real (sem +80)
  assert.equal(t.callsBooked, 1);     // sem +10
  assert.equal(t.shown, 1);           // sem +10
  assert.equal(t.wonFromCalls, 1);    // sem +7
  await app.close();
});

// A data de corte pode ser fixada em product.paceAdjust.before (vence a época
// derivada): útil quando há atividade backdated que mexeria no 1º registro.
test("Funil do TIME: paceAdjust.before fixa a data de corte do histórico", async () => {
  const { app, repo } = await buildApp();
  await repo.update("products", "leverads", { paceAdjust: { contacted: 80, before: "2026-07-05" } });
  await repo.create("leads", { id: "a1", saas: "leverads", stage: "Qualificando", createdAt: now, stageSince: now });
  await repo.create("activities", { id: "tq_a1", saas: "leverads", lead: "a1", type: "whatsapp", author: "u_sdr", at: now });

  // since=07-01 < before(07-05) → aplica; since=07-05 (==before) → não aplica.
  const applied = (await app.inject({ url: `/api/scoreboard/leverads?since=2026-07-01&until=2026-07-31` })).json().team;
  assert.equal(applied.contacted, 81);           // 1 + 80
  const skipped = (await app.inject({ url: `/api/scoreboard/leverads?since=2026-07-05&until=2026-07-31` })).json().team;
  assert.equal(skipped.paceAdjust, null);
  assert.equal(skipped.contacted, 1);            // só o real
  await app.close();
});

test("404 pra produto inexistente", async () => {
  const { app } = await buildApp();
  assert.equal((await app.inject({ url: "/api/scoreboard/nada" })).statusCode, 404);
  await app.close();
});

// Meta de vaga = alvo do TIME: o placar cobra a parte de cada um, senão 2
// closers com "24 ganhos" perseguem 48 e a empresa só precisa de 24.
test("meta de VAGA é do time e reparte entre as pessoas; taxa e ticket não se repartem", async () => {
  const { app, repo } = await buildApp();
  await repo.create("users", { id: "u_clo2", name: "Cida Closer", roles: ["closer"] }); // 2 closers
  await repo.create("users", { id: "u_kids", name: "Ana Kids", roles: ["closer"], saas: "uniquekids" }); // outro produto: não dilui
  // 24 ganhos e R$ 120k do TIME; ticket e win rate são de cada um.
  await repo.create("goals", { id: "gw", saas: "leverads", scope: "role", key: "closer", metric: "won", target: 24, period: "month" });
  await repo.create("goals", { id: "gr", saas: "leverads", scope: "role", key: "closer", metric: "revenue", target: 120000, period: "month" });
  await repo.create("goals", { id: "gt", saas: "leverads", scope: "role", key: "closer", metric: "ticket", target: 5000, period: "month" });
  await repo.create("goals", { id: "gwr", saas: "leverads", scope: "role", key: "closer", metric: "winRateCall", target: 25, period: "month" });
  await repo.create("leads", { id: "w1", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });
  await repo.create("activities", { id: "st_w1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });

  // Rateio de volume comprovado numa métrica FORA do plano de remuneração
  // (contacts do SDR): won/revenue passaram a seguir o plano, por pessoa.
  await repo.create("users", { id: "u_sdr2", name: "Sofia SDR", roles: ["sdr"] });
  await repo.create("goals", { id: "gc", saas: "leverads", scope: "role", key: "sdr", metric: "contacts", target: 100, period: "month" });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  // Plano de remuneração (06/08): contratos/receita são POR PESSOA pelo nível
  // (default 1 = 20 · 90k) e VENCEM a meta de vaga digitada (24/120k acima).
  assert.equal(c.goals.won.target, 20, "plano de remuneração (nível 1) vence a vaga digitada");
  assert.equal(c.goals.won.scope, "remuneracao");
  assert.equal(c.goals.revenue.target, 90000);
  assert.equal(c.goals.ticket.target, 5000, "média não se reparte");
  assert.equal(c.goals.winRateCall.target, 25, "taxa não se reparte");
  const s1 = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s1.goals.contacts.target, 50, "100 do time ÷ 2 SDRs (rateio segue vivo fora do plano)");
  assert.equal(s1.goals.contacts.teamTarget, 100);
  await app.close();
});

test("meta por PESSOA passa inteira (já é individual) e não vira rateio", async () => {
  const { app, repo } = await buildApp();
  await repo.create("users", { id: "u_clo2", name: "Cida Closer", roles: ["closer"] });
  await repo.create("goals", { id: "gw", saas: "leverads", scope: "role", key: "closer", metric: "won", target: 24, period: "month" });
  await repo.create("goals", { id: "gu", saas: "leverads", scope: "user", key: "u_clo", metric: "won", target: 20, period: "month" });
  await repo.create("leads", { id: "w1", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });
  await repo.create("activities", { id: "st_w1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.goals.won.target, 20);
  assert.equal(c.goals.won.scope, "user");
  assert.equal(c.goals.won.teamTarget, undefined);
  await app.close();
});

test("vaga com uma pessoa só mantém a meta inteira (não muda o que já valia)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("goals", { id: "gb", saas: "leverads", scope: "role", key: "sdr", metric: "callsBooked", target: 40, period: "month" });
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: now });
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  assert.equal(sb.sdr.find((x) => x.user === "u_sdr").goals.callsBooked.target, 40);
  await app.close();
});

// Uma taxa de fechamento só. A conversão sobre as calls AGENDADAS é CONTA
// (comparecimento × fechamento), não meta digitada: com as duas editáveis dava
// pra configurar 25% das agendadas e 25% das que aconteceram ao mesmo tempo,
// que é impossível quando o comparecimento não é 100%.
test("conversão sobre as AGENDADAS é derivada de comparecimento × fechamento", async () => {
  const { app, repo } = await buildApp();
  await repo.create("goals", { id: "gs", saas: "leverads", scope: "role", key: "sdr", metric: "showRate", target: 75, period: "month" });
  await repo.create("goals", { id: "gc", saas: "leverads", scope: "role", key: "closer", metric: "conversaoCall", target: 40, period: "month" });
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", closer: "u_clo", stage: "Novo lead", createdAt: now });
  await repo.create("leads", { id: "w1", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });
  await repo.create("activities", { id: "st_w1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  assert.equal(sb.closer.find((x) => x.user === "u_clo").goals.conversaoCall.target, 40);
  assert.equal(sb.closer.find((x) => x.user === "u_clo").goals.winRateCall.target, 30, "75% × 40%");
  assert.equal(sb.closer.find((x) => x.user === "u_clo").goals.winRateCall.scope, "derived");
  assert.equal(sb.sdr.find((x) => x.user === "u_sdr").goals.callWinRate.target, 30, "mesma conta no card do SDR");
  assert.equal(sb.team.goals.callWinRate.target, 30);
  assert.equal(sb.team.goals.closeRate.target, 40, "a régua de fechamento da Visão geral enfim tem meta");
  await app.close();
});

test("sem meta configurada a derivada cai nos benchmarks (75% × 33%)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "l1", saas: "leverads", owner: "u_sdr", stage: "Novo lead", createdAt: now });
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  assert.equal(sb.sdr.find((x) => x.user === "u_sdr").goals.callWinRate.target, 24.75);
  await app.close();
});

// O cartão de cada pessoa mostra AS METAS DA VAGA dela com o realizado no
// período — é o que a Visão geral cobra, pessoa a pessoa.
test("targets por PESSOA: metas da vaga com o realizado dela e a parte do rateio", async (t) => {
  // O placar recebe `now` (28/07, buildApp), mas o pace que dá o ticket médio
  // (cachedPipelinePace em scoreboard.js) usa o relógio real: sem venda no mês
  // anterior o ticket cai nos ganhos dos últimos 90 dias, e o ganho de 10/07 só
  // está nessa janela com o relógio parado no mesmo 28/07.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-28T12:00:00.000Z") });
  const { app, repo } = await buildApp();
  await repo.create("users", { id: "u_clo2", name: "Cida Closer", roles: ["closer"] });
  for (const [id, key, metric, target] of [
    ["g1", "closer", "won", 24],
    ["g2", "closer", "revenue", 120000],
    ["g3", "closer", "conversaoCall", 40],
    ["g4", "sdr", "contacts", 300],
    ["g5", "sdr", "showRate", 75],
  ]) await repo.create("goals", { id, saas: "leverads", scope: "role", key, metric, target, period: "month" });

  await repo.create("leads", { id: "w1", saas: "leverads", owner: "u_sdr", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, callAt: now, stageSince: now });
  await repo.create("activities", { id: "t_w1", saas: "leverads", lead: "w1", type: "call", author: "u_sdr", at: now });
  await repo.create("activities", { id: "st_w1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const clo = Object.fromEntries(sb.closer.find((x) => x.user === "u_clo").targets.map((t) => [t.metric, t]));
  assert.equal(clo.won.target, 20, "plano de remuneração (nível 1), por pessoa — vaga digitada 24 fica atrás");
  assert.equal(clo.won.teamTarget, null, "meta do plano não é rateio de time");
  assert.equal(clo.won.value, 1, "realizado DELE, não do time");
  assert.equal(clo.won.kind, "flow", "só fluxo pode ser reescalado pra janela");
  assert.equal(clo.revenue.target, 90000);
  assert.equal(clo.conversaoCall.target, 40, "taxa não se reparte");
  assert.equal(clo.conversaoCall.kind, "rate");
  assert.equal(clo.ticket.target, null, "sem meta, mas com valor medido, ainda aparece");
  assert.equal(clo.ticket.value, 500);

  const sdr = Object.fromEntries(sb.sdr.find((x) => x.user === "u_sdr").targets.map((t) => [t.metric, t]));
  assert.equal(sdr.contacts.target, 300, "1 SDR só: a meta do time é dele inteira");
  assert.equal(sdr.contacts.value, 1);
  assert.equal(sdr.showRate.target, 75);
  // As duas pernas no card do SDR: contratos/receita das oportunidades DELE
  // (owner do lead ganho) contra a meta do NÍVEL dele no plano de remuneração
  // (10/12/2026, como o closer): júnior = 20 contratos e R$ 90 mil. A meta do
  // mês da equipe (120k e 240 contratos aqui) não entra mais no card do SDR.
  assert.equal(sdr.won.target, 20);
  assert.equal(sdr.won.teamTarget, null, "meta do plano não é rateio de time");
  assert.equal(sdr.won.value, 1);
  assert.equal(sdr.revenue.target, 90000);
  assert.equal(sdr.revenue.value, 500);
  // métrica sem meta E sem valor medido não vira linha vazia no cartão
  assert.equal(sdr.bookingRate.value, 100);
  await app.close();
});

test("Ana (só UniqueKids) não entra no placar da LeverAds", async () => {
  const { app, repo } = await buildApp();
  await repo.create("users", { id: "ana", name: "Ana", roles: ["closer", "integrator", "social"], saas: "uniquekids" });
  await repo.create("goals", { id: "g1", saas: "leverads", scope: "role", key: "closer", metric: "callsShown", target: 73, period: "month" });
  await repo.create("leads", { id: "w1", saas: "leverads", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });
  await repo.create("activities", { id: "st_w1", saas: "leverads", lead: "w1", type: "stage", at: now, meta: { from: "Follow-up", to: "Ganho" } });
  await repo.create("customers", { id: "c1", saas: "leverads", owner: "u_cs", startedAt: now });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  for (const role of ["sdr", "closer", "cs", "social"]) {
    assert.equal(sb[role].some((x) => x.user === "ana"), false, `ana não pode aparecer em ${role}`);
  }
  // e não dilui a meta do time daqui: 1 closer da LeverAds persegue os 73 inteiros
  assert.equal(sb.closer.find((x) => x.user === "u_clo").targets.find((t) => t.metric === "callsShown").target, 73);
  await app.close();
});

test("plano de remuneração: meta por NÍVEL da pessoa, doc salvo sobrescreve o padrão e user-scope vence tudo", async () => {
  const { app, repo } = await buildApp();
  await repo.update("users", "u_clo", { compLevel: 2 });
  // Doc salvo na tela Remuneração muda o nível 2 do closer (30 · 150k).
  await repo.create("comp_plans", { id: "cp1", role: "closer", plan: { levels: [{ n: 2, metaContracts: 30, metaRevenue: 150000 }] } });
  // Ajuste POR PESSOA na tela Metas ainda vence o plano (SDR com won = 7).
  await repo.create("goals", { id: "gu", saas: "leverads", scope: "user", key: "u_sdr", metric: "won", target: 7, period: "month" });
  await repo.create("leads", { id: "w1", saas: "leverads", owner: "u_sdr", closer: "u_clo", stage: "Ganho", amount: 500, createdAt: now, stageSince: now });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.goals.won.target, 30, "nível 2 do doc salvo (não o default 25)");
  assert.equal(c.goals.won.level, 2);
  assert.equal(c.goals.revenue.target, 150000);
  const s1 = sb.sdr.find((x) => x.user === "u_sdr");
  assert.equal(s1.goals.won.target, 7, "meta digitada POR PESSOA vence a meta do mês da equipe");
  assert.equal(s1.goals.won.scope, "user");
  // SDR sem ajuste pessoal: o plano por NÍVEL, como o closer (10/12/2026) —
  // júnior do padrão (90k), não mais a meta de receita do mês da equipe.
  assert.equal(s1.goals.revenue.target, 90000, "sem ajuste pessoal, vale a receita do nível da pessoa");
  assert.equal(s1.goals.revenue.scope, "remuneracao");
  assert.equal(s1.goals.revenue.level, 1);
  await app.close();
});

test("SDR: contratos e receita seguem o NÍVEL da pessoa, como o closer; sem trilha de nível, a meta do mês da equipe", async () => {
  const { app, repo } = await buildApp();
  await repo.update("products", "leverads", { monthlyCashTarget: 100000 });
  await repo.create("users", { id: "u_sdr2", name: "Sofia SDR", roles: ["sdr"], compLevel: 3 }); // 2 SDRs: Sara júnior (sem campo), Sofia sênior
  // Quem aparece no placar de SDR sem ser SDR nem closer (o Robô SDR): dono de um lead do mês.
  await repo.create("users", { id: "u_bot", name: "Robô SDR", roles: [] });
  await repo.create("leads", { id: "lb", saas: "leverads", owner: "u_bot", stage: "Novo lead", createdAt: now });
  // Sem venda no mês anterior o ticket cai no configurado: 100k ÷ 5k = 20 contratos.
  await repo.create("goals", { id: "gt", saas: "leverads", scope: "role", key: "closer", metric: "ticket", target: 5000, period: "month" });
  // Meta de VAGA digitada pro SDR não vale pra essas duas pernas: o nível manda.
  await repo.create("goals", { id: "gw", saas: "leverads", scope: "role", key: "sdr", metric: "won", target: 4, period: "month" });

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  // Regra de 10/12/2026 (igual ao CRM novo): a meta do nível, inteira, sem rateio.
  for (const [uid, level, won, revenue] of [["u_sdr", 1, 20, 90000], ["u_sdr2", 3, 35, 180000]]) {
    const s = sb.sdr.find((x) => x.user === uid);
    assert.equal(s.goals.won.target, won, `${uid}: contratos do nível ${level}`);
    assert.equal(s.goals.won.scope, "remuneracao");
    assert.equal(s.goals.won.level, level);
    assert.equal(s.goals.revenue.target, revenue, `${uid}: receita do nível ${level}`);
    assert.equal(s.goals.revenue.scope, "remuneracao");
  }
  // Sem trilha de nível: a meta do mês da equipe, inteira (a regra de 06/10/2026).
  const bot = sb.sdr.find((x) => x.user === "u_bot");
  assert.ok(bot, "o dono de lead sem papel aparece no placar de SDR");
  assert.equal(bot.goals.won.target, 20, "contratos = receita do mês ÷ ticket, inteiro");
  assert.equal(bot.goals.won.scope, "team");
  assert.equal(bot.goals.revenue.target, 100000, "receita = meta do mês da empresa");
  assert.equal(bot.goals.revenue.scope, "team");
  assert.ok(!bot.goals.won.level, "sem nível");
  await app.close();
});

test("regra do pagamento (produto com paymentRuleSince): o ganho de depois do corte só entra no placar com o 1º pagamento, no mês dele", async () => {
  const { app, repo } = await buildApp();
  await repo.update("products", "leverads", { paymentRuleSince: "2026-12-02T19:52:40.000Z" });
  const ganho = (id, wonAt, amount, extra = {}) => repo.create("leads", {
    id, saas: "leverads", owner: "u_sdr", closer: "u_clo", stage: "Ganho", amount, createdAt: "2026-11-20T12:00:00.000Z", stageSince: wonAt, wonAt, ...extra,
  });
  await ganho("antes", "2026-12-02T15:00:00.000Z", 1000);                                            // antes do corte: conta no ganho
  await ganho("semPagar", "2026-12-03T14:00:00.000Z", 2000);                                          // fechou e não pagou: não é venda
  await ganho("pago", "2026-12-03T15:00:00.000Z", 3000, { firstPaidAt: "2026-12-05T13:00:00.000Z" }); // venda de 05/12
  await ganho("pagaEmJaneiro", "2026-12-20T15:00:00.000Z", 4000, { firstPaidAt: "2027-01-04T13:00:00.000Z" });

  const dez = (await app.inject({ url: "/api/scoreboard/leverads?since=2026-12-01&until=2026-12-31" })).json();
  const clo = dez.closer.find((x) => x.user === "u_clo");
  assert.equal(clo.won, 2, "o ganho de antes do corte e o pago em dezembro");
  assert.equal(clo.revenue, 4000);
  const sdr = dez.sdr.find((x) => x.user === "u_sdr");
  assert.equal(sdr.won, 2);
  assert.equal(sdr.revenue, 4000);

  // a venda paga em janeiro é de janeiro, mesmo ganha em dezembro
  const jan = (await app.inject({ url: "/api/scoreboard/leverads?since=2027-01-01&until=2027-01-31" })).json();
  assert.equal(jan.closer.find((x) => x.user === "u_clo").won, 1);
  assert.equal(jan.closer.find((x) => x.user === "u_clo").revenue, 4000);

  // sem o campo no produto a regra não vale: os quatro ganhos contam no dia do ganho
  await repo.update("products", "leverads", { paymentRuleSince: "" });
  const semRegra = (await app.inject({ url: "/api/scoreboard/leverads?since=2026-12-01&until=2026-12-31&fresh=1" })).json();
  assert.equal(semRegra.closer.find((x) => x.user === "u_clo").won, 4);
  assert.equal(semRegra.closer.find((x) => x.user === "u_clo").revenue, 10000);
  await app.close();
});

test("conversão da call por SAFRA: das calls realizadas na janela, quantas já viraram venda; venda de call antiga não entra e a taxa não passa de 100%", async () => {
  // Leo, 10/12/2026: 3 vendas pagas em dezembro (calls de agosto e novembro) sobre 1 call feita em dezembro davam 300%.
  const { app, repo } = await buildApp({ now: "2026-12-10T13:00:00.000Z" });
  await repo.update("products", "leverads", { paymentRuleSince: "2026-12-02T19:52:40.000Z" });
  const lead = (id, callAt, extra = {}) => repo.create("leads", { id, saas: "leverads", owner: "u_sdr", closer: "u_clo", stage: "Call agendada", amount: 1000, createdAt: "2026-08-10T12:00:00.000Z", callAt, ...extra });
  const ganho = (wonAt, firstPaidAt) => ({ stage: "Ganho", stageSince: wonAt, wonAt, ...(firstPaidAt ? { firstPaidAt } : {}) });
  await lead("deAgosto", "2026-08-17T18:00:00.000Z", ganho("2026-12-08T15:00:00.000Z", "2026-12-09T13:00:00.000Z"));   // call de agosto, paga em dezembro
  await lead("deNovembro", "2026-11-18T16:00:00.000Z", ganho("2026-12-04T15:00:00.000Z", "2026-12-04T19:00:00.000Z")); // call de novembro, paga em dezembro
  await lead("fechouSemPagar", "2026-12-09T13:00:00.000Z", ganho("2026-12-09T15:00:00.000Z"));                          // call de dezembro: fechou, não pagou
  await lead("emFollowup", "2026-12-05T13:00:00.000Z", { stage: "Follow-up" });                                         // call de dezembro: aconteceu, não fechou
  await lead("pagou", "2026-12-06T13:00:00.000Z", ganho("2026-12-06T15:00:00.000Z", "2026-12-07T13:00:00.000Z"));      // call de dezembro que virou venda
  await lead("deHoje", "2026-12-10T19:00:00.000Z");                                                                     // call de hoje à tarde: ainda vai acontecer

  const dez = (await app.inject({ url: "/api/scoreboard/leverads?since=2026-12-01&until=2026-12-31" })).json();
  const c = dez.closer.find((x) => x.user === "u_clo");
  assert.equal(c.won, 3, "as três vendas pagas em dezembro seguem nos ganhos do mês");
  assert.equal(c.calls, 4);
  assert.equal(c.pending, 1, "a call de hoje não é falta");
  assert.equal(c.noShow, 0);
  assert.equal(c.callsShown, 3);
  assert.equal(c.wonFromCalls, 1, "das calls de dezembro, só uma virou venda paga");
  assert.equal(c.conversaoCall, 33.33, "1 de 3 calls realizadas (antes: 3 vendas ÷ 3 calls = 100%, com vendas de outras calls)");
  assert.equal(c.winRateCall, 25);
  assert.equal(dez.team.closeRate, 33.33);
  assert.equal(dez.team.wonFromCalls, 1);
  assert.equal(dez.team.pending, 1);
  assert.equal(dez.team.showRate, 100, "comparecimento só sobre as que já deviam ter acontecido");

  // a venda de follow-up entra na taxa do mês em que a call aconteceu
  const nov = (await app.inject({ url: "/api/scoreboard/leverads?since=2026-11-01&until=2026-11-30" })).json();
  const n = nov.closer.find((x) => x.user === "u_clo");
  assert.equal(n.won, 0, "a venda é de dezembro (dia do pagamento)");
  assert.equal(n.callsShown, 1);
  assert.equal(n.conversaoCall, 100, "a call de novembro virou venda");
  await app.close();
});

test("closer: calls REALIZADAS entram como meta e o realizado ignora o no-show", async () => {
  const { app, repo } = await buildApp();
  await repo.create("goals", { id: "g1", saas: "leverads", scope: "role", key: "closer", metric: "callsShown", target: 73, period: "month" });
  const mk = async (id, stage, extra) => {
    await repo.create("leads", { id, saas: "leverads", closer: "u_clo", createdAt: now, callAt: now, stage, ...extra });
  };
  await mk("c1", "Follow-up", {});                                              // aconteceu
  await mk("c2", "Perdido", { lostReason: "preco", stageSince: now });          // aconteceu (perdeu por outro motivo)
  await mk("c3", "Perdido", { lostReason: "nao_compareceu", stageSince: now }); // NÃO aconteceu

  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const row = sb.closer.find((x) => x.user === "u_clo");
  const t = row.targets.find((x) => x.metric === "callsShown");
  assert.equal(row.calls, 3, "3 agendadas");
  assert.equal(t.value, 2, "só as que aconteceram (o no-show é do comparecimento do SDR)");
  assert.equal(t.target, 73, "1 closer: a meta do time é dele inteira");
  assert.equal(t.kind, "flow", "acumula, então reescala pra janela");
  await app.close();
});

// ── Conta grande (Leo, 18/08 e 19/08) ───────────────────────────────────────
// Galante e CRGroup fecharam R$ 120 mil e R$ 300 mil no meio de vendas de R$ 3
// a 7 mil. Em 18/08 a regra tirava a conta grande só das MÉDIAS; em 19/08, ao
// ver julho "batendo" 182% da meta com 120,8k vindos de um negócio só, o Leo
// tirou ela do RESULTADO comercial inteiro: won, receita e as taxas que saem
// deles. O valor não some — volta em keyWon/keyRevenue (pessoa) e
// team.keyAccount (rodapé), e o caixa/Financeiro segue cheio.
test("conta grande fica FORA do resultado do closer e volta como rodapé", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNNEL });
  await repo.create("users", { id: "jon", name: "Jonathan", roles: ["closer"] });
  // Duas vendas normais e uma conta grande, todas dele, no mesmo mês.
  await repo.create("customers", { id: "cu_big", saas: "leverads", name: "CRGroup", leadId: "l_big", keyAccount: true, startedAt: "2026-08-05T12:00:00.000Z" });
  await repo.create("customers", { id: "cu_a", saas: "leverads", name: "Loja A", leadId: "l_a", startedAt: "2026-08-06T12:00:00.000Z" });
  await repo.create("leads", { id: "l_big", saas: "leverads", closer: "jon", stage: "Ganho", amount: 300000, customerId: "cu_big", wonAt: "2026-08-05T12:00:00.000Z", createdAt: "2026-08-01T12:00:00.000Z" });
  await repo.create("leads", { id: "l_a", saas: "leverads", closer: "jon", stage: "Ganho", amount: 7000, customerId: "cu_a", wonAt: "2026-08-06T12:00:00.000Z", createdAt: "2026-08-01T12:00:00.000Z" });
  await repo.create("leads", { id: "l_b", saas: "leverads", closer: "jon", stage: "Ganho", amount: 5000, customerId: "cu_b", wonAt: "2026-08-07T12:00:00.000Z", createdAt: "2026-08-01T12:00:00.000Z" });
  await repo.create("customers", { id: "cu_b", saas: "leverads", name: "Loja B", leadId: "l_b", startedAt: "2026-08-07T12:00:00.000Z" });

  const app = Fastify();
  registerRoutes(app, repo, { scoreboard: { now: () => new Date("2026-08-18T15:00:00.000Z") } });
  const sb = (await app.inject({ url: "/api/scoreboard/leverads?since=2026-08-01&until=2026-08-31" })).json();
  const jon = sb.closer.find((c) => c.user === "jon");

  assert.equal(jon.won, 2);                 // resultado = só o núcleo
  assert.equal(jon.revenue, 12000);
  assert.equal(jon.ticket, 6000);           // (7.000 + 5.000) ÷ 2 — a mesma base do revenue
  assert.equal(jon.keyWon, 1);              // o que ficou de fora, pra tela mostrar no rodapé
  assert.equal(jon.keyRevenue, 300000);
  assert.equal(sb.team.won, 2);             // o funil segue a mesma régua
  assert.equal(sb.team.revenue, 12000);
  assert.equal(sb.team.keyAccount.won, 1);
  assert.equal(sb.team.keyAccount.revenue, 300000);
  assert.deepEqual(sb.team.keyAccount.names, ["CRGroup"]);
  await app.close();
});

test("follow-up em dia é pelo DIA do próximo contato (o de hoje não atrasa à 00:00)", async () => {
  const { app, repo } = await buildApp(); // agora = 28/07 09:00 de Brasília
  await repo.create("leads", { id: "f1", saas: "leverads", closer: "u_clo", stage: "Follow-up", followupAt: "2026-07-28", nextActionAt: "2026-07-28T03:00:00.000Z" });
  await repo.create("leads", { id: "f2", saas: "leverads", closer: "u_clo", stage: "Follow-up", followupAt: "2026-07-30" });
  await repo.create("leads", { id: "f3", saas: "leverads", closer: "u_clo", stage: "Follow-up", followupAt: "2026-07-27" });
  await repo.create("leads", { id: "f4", saas: "leverads", closer: "u_clo", stage: "Follow-up", followupAt: "", nextActionAt: "" });
  const sb = (await app.inject({ url: `/api/scoreboard/leverads${win}` })).json();
  const c = sb.closer.find((x) => x.user === "u_clo");
  assert.equal(c.followupNow, 4);
  assert.equal(c.followupOnTime, 2, "hoje e depois de amanhã; ontem e sem dia atrasados");
  await app.close();
});
