// Placar por pessoa e por papel (SDR / Closer / CS) — a base do cockpit de
// gestão da Visão geral. Agrupa os leads por `owner` (SDR) e `closer`, e os
// clientes por `owner` (CS), e devolve, no período, as métricas que interessam
// a cada função + a meta configurada (coleção `goals`).
//
// Só LEITURA/agregação sobre o que o CRM já grava (lead.owner/closer/stage/
// stageSince/callAt/amount, activities de stage/toque, customers, proposals).
// Retenção lê o evento de churn do cliente (customer.endedAt — churn.js).

import { careerRuleOf, compGoalFor, compLevelOf, leveledRoleOf, promotionEligibility, teamBonusProducts } from "../comp/comp-plan.js";
import { RATE_BENCHMARKS, cachedPipelinePace, computeWindowGoal } from "./pipeline-pace.js";
import { DAY_MS as DAY, REFERRAL_RATES, callCohortIn, callOutcome as coreCallOutcome, callResultOf as coreCallResultOf, cashBucketsIn, churnRateIn, classCounts, contactAttribution, customerStartMap, dayKey, firstResponseAttribution, followupTouches, gradeBasis, gradeRulesOf, isIcpLead, isKeyAccountLead, isKeyAccountUpsell, isPartnerSaleLead, isRealLead, isReferralLead, isSaleLead, isSocialSellingLead, isClosedLead, keyAccountIds, partnerSaleOf, mentoriaScore, npsIndex, rangeFromQuery, referralsByCollector, revenueOf, round2, saleValuer, tcvOf, unansweredContacts, upsellContractedOf, upsellRevenueOf, upsellSalesIn, upsellValuer, winsIn } from "./metrics-core.js";
import { metricsReader } from "./metrics-reader.js";
import { META_CATALOG, TEAM_METRICS, deriveGoalsFromPace } from "./metas.js";
import { isMentoriaLead } from "../customers/mentoria.js";
import { TOUCH_TYPES, cadenceOf, firstStage, isLoss, kindOf } from "../crm/stages.js";
import { followupDayOf, todayBrt } from "../shared/followup-contacts.js";
import { isChurnedCustomer } from "../billing/churn.js";

const HOUR = 3_600_000;

// Meta de indicação do CS: o alvo escala com a BASE (cresce sozinho conforme a
// carteira aumenta), mas como FRAÇÃO da carteira por mês, não múltiplo dela.
//
// Era 7 × a carteira, o que numa base de 90 clientes pedia centenas de
// indicações por mês: meta impossível é meta que ninguém persegue, e foi por
// isso que o canal ficou em 1 lead indicado em 2.122 (Leo, 12/09/2026). 20% da
// carteira é perseguível: um CS com 45 contas tem alvo 9 no mês.
const REFERRALS_PER_CUSTOMER = 0.2;

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return round2(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

// Placar completo do produto na janela `query` (since/until/prevSince/
// prevUntil, o mesmo contrato da rota). Extraído da rota pra ser chamável de
// dentro do servidor (fechamento do mês em comp-months.js): a rota só resolve
// o produto e responde 404. O corpo mantém a indentação da época da rota de
// propósito, pra preservar o blame e não brigar com os outros PRs em voo.
// Estado do bônus de time no mês de uma data: a meta de venda da empresa foi
// batida E o churn ficou abaixo do limiar? Mês ainda correndo devolve o mesmo
// formato com `source: "live"` (é o "no ritmo" que a Visão geral mostra).
export async function teamBonusStatus(repo, product, until, { customers = null, compDocs = null, now = new Date() } = {}) {
  const docs = compDocs || await repo.list("comp_plans").catch(() => []);
  if (!teamBonusProducts(docs).includes(product.id)) return { applies: false };
  const mes = String(until).slice(0, 7);
  const ini = `${mes}-01`;
  const fimDate = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0));
  const fim = fimDate.toISOString().slice(0, 10);
  const hoje = new Date(now.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  const fechado = fim < hoje;
  const alvoFim = fechado ? fim : hoje;

  const goal = await computeWindowGoal(repo, product, ini, alvoFim, now);
  const base = customers || await repo.list("customers").catch(() => []);
  const churn = churnRateIn(base.filter((c) => c.saas === product.id), { since: ini, until: alvoFim });
  const csPlan = (docs.find((d) => d && d.role === "cs")?.plan) || {};
  const churnMax = Number(csPlan.churnMax) > 0 ? Number(csPlan.churnMax) : 15;

  const cashOk = goal.sale.target > 0 && goal.sale.sold >= goal.sale.target;
  const churnOk = churn.pct == null || churn.pct < churnMax;
  return {
    applies: true,
    month: mes,
    cash: { sold: goal.sale.sold, target: goal.sale.target, ok: cashOk },
    churn: { churned: churn.churned, base: churn.base, pct: churn.pct, max: churnMax, ok: churnOk },
    ok: cashOk && churnOk,
    source: fechado ? "closed" : "live",
  };
}

export async function computeScoreboard(repo, product, query = {}, { now = () => new Date() } = {}) {
  const gradeRules = gradeRulesOf(product);
    repo = metricsReader(repo, product.id);
    const { since, until } = rangeFromQuery(query || {});
    // Hoje (dia do negócio): separa call já VENCIDA (não veio) de call marcada
    // pro FUTURO (ainda vai acontecer) no comparecimento — ver callOutcome.
    const today = dayKey(now());
    const inWin = (iso) => iso && dayKey(iso) >= since && dayKey(iso) <= until;
    // Janela ANTERIOR (semana/mês passado) — base da meta dinâmica de calls do
    // SDR: a meta da semana atual sai do volume de leads da semana passada
    // (completa), que é estável (a semana atual ainda não fechou).
    const prevSince = String(query?.prevSince || "");
    const prevUntil = String(query?.prevUntil || "");
    const hasPrev = /^\d{4}-\d{2}-\d{2}$/.test(prevSince) && /^\d{4}-\d{2}-\d{2}$/.test(prevUntil);
    const inPrev = (iso) => iso && dayKey(iso) >= prevSince && dayKey(iso) <= prevUntil;

    const [allLeads, allActs, allCustomers, users, goalsAll, npsAll, waMessages, invoicesAll, compPlansAll, mpPaymentsAll] = await Promise.all([
      repo.list("leads"),
      repo.list("activities"),
      repo.list("customers"),
      repo.list("users").catch(() => []),
      repo.list("goals"),
      repo.list("nps").catch(() => []),
      repo.list("wa_messages").catch(() => []),
      repo.list("invoices").catch(() => []),
      repo.list("comp_plans").catch(() => []), // plano de remuneração (metas por nível)
      repo.list("mp_payments").catch(() => []), // espelho do MP (metade da régua do recebido)
    ]);
    // Lead interno (teste) fora de tudo — régua oficial do metrics-core.
    const leads = allLeads.filter((l) => l.saas === product.id && isRealLead(l));
    const leadById = new Map(leads.map((l) => [l.id, l]));
    // Base do DINHEIRO (Leo, 16/08): a mentoria entra normal, como contrato e
    // receita, pra pessoa e pro time. O `leads` acima segue sendo a base do
    // FUNIL e das TAXAS — a mentoria não passa por call agendada da plataforma,
    // então contá-la nos denominadores inflaria conversão e comparecimento. Os
    // números dela têm bloco próprio (mentoria), e o dinheiro soma nos dois.
    const saleLeads = allLeads.filter((l) => l.saas === product.id && isSaleLead(l));
    const saleById = new Map(saleLeads.map((l) => [l.id, l]));
    const customers = allCustomers.filter((c) => c.saas === product.id);
    // Conta grande (Galante, CRGroup): o dinheiro dela conta, a MÉDIA não.
    const keyIds = keyAccountIds(customers);
    // Venda de parceiro (26/11/2026, metrics-core): sai do resultado do time
    // pela mesma régua da conta grande e volta em balde próprio. Ela vence a
    // conta grande, pra a mesma venda nunca entrar nos dois baldes.
    const isPartner = (l) => isPartnerSaleLead(l);
    const isKey = (l) => !isPartner(l) && isKeyAccountLead(keyIds, l);
    const isCore = (l) => !isKey(l) && !isPartner(l);
    // R$ da venda pela régua do metrics-core (Leo, 29/08): à vista conta cheio,
    // faturado/recorrente conta só o que ENTROU na janela. Um valuer só pro
    // placar inteiro — SDR, closer, time, mentoria e classes somam pela mesma
    // conta, então os blocos da tela nunca divergem entre si.
    const valueOf = saleValuer({
      invoices: invoicesAll.filter((i) => i.saas === product.id),
      mpPayments: mpPaymentsAll, customers, inWin,
    });
    // UPSELL É VENDA (Leo, 09/09): fatura kind:"upsell" registrada na ficha do
    // cliente conta como fechamento de quem vendeu (soldBy) — nº e R$ (só o que
    // caiu) — no card do closer e no time. As taxas do funil ficam na
    // plataforma (upsell não nasce de call). Régua no metrics-core.
    const upsellSales = upsellSalesIn(invoicesAll, inWin, { saas: product.id });
    const upsellValue = upsellValuer(inWin);
    const isKeyUpsell = (i) => isKeyAccountUpsell(keyIds, i);
    const upsellsOf = (uid) => upsellSales.filter((i) => (i.soldBy || "") === uid);

    const actsByLead = new Map();
    for (const a of allActs) {
      if (a.saas !== product.id || !a.lead) continue;
      if (!actsByLead.has(a.lead)) actsByLead.set(a.lead, []);
      actsByLead.get(a.lead).push(a);
    }
    for (const arr of actsByLead.values()) arr.sort((x, y) => String(x.at || "").localeCompare(String(y.at || "")));

    // Meta por métrica: user-scope vence role-scope; período default "month".
    //
    // Meta de VAGA é o alvo do TIME (é assim que ela fecha com a meta da empresa:
    // a Metas deriva "24 ganhos no mês" da meta de venda ÷ ticket). O placar cobra
    // a PARTE de cada um, então divide pelas pessoas da vaga: 2 closers = 12 pra
    // cada, somando os 24. Só as métricas de volume (TEAM_METRICS) se repartem —
    // taxa é a mesma pra todo mundo e ticket/NPS são média/índice. Meta por PESSOA
    // já é individual: passa inteira.
    const goals = goalsAll.filter((g) => !g.saas || g.saas === product.id);
    // Escopo de produto no headcount: quem atende só outro produto (ex.: Ana na
    // UniqueKids) não pode diluir a meta do time daqui.
    const inProduct = (u) => !u.saas || u.saas === product.id;
    const headcount = (role) => Math.max(1, users.filter((u) => inProduct(u) && (u.roles || []).includes(role)).length);
    // Clientes por dono (pro alvo de indicação = 7 × carteira do CS).
    const custByOwner = new Map();
    for (const c of customers) if (c.owner) custByOwner.set(c.owner, (custByOwner.get(c.owner) || 0) + 1);
    // Meta DERIVADA da meta de venda do mês: o que a empresa precisa desdobrado
    // pela mesma cadeia da tela Metas (venda ÷ ticket = ganhos, ÷ fechamento =
    // calls, e por aí). Vale como fallback do campo em branco, então trocar a
    // meta do mês reajusta a régua de todo mundo sozinho — inclusive quando o
    // mês vira e entra o alvo agendado pro mês novo.
    let derivado = {};
    let derivedChain = null; // a cadeia inteira (leads→contatos→calls→ganhos) — vira team.monthTargets
    try {
      const d = deriveGoalsFromPace(await cachedPipelinePace(repo, product), { contractsTarget: product.monthlyContractsTarget });
      derivado = Object.fromEntries((d?.goals || []).map((g) => [`${g.role}.${g.metric}`, Number(g.target)]));
      derivedChain = d;
    } catch { derivado = {}; }

    const goalFor = (userId, role, metric) => {
      const u = goals.find((g) => g.scope === "user" && g.key === userId && g.metric === metric);
      if (u) return { target: Number(u.target) || 0, period: u.period || "month", scope: "user" };
      // O plano de REMUNERAÇÃO manda em contratos (won) e receita de SDR e closer
      // (Leo, 06/08): meta POR PESSOA pelo nível dela (user.compLevel, 1 sem
      // campo), sem repartir por headcount — vence a meta de vaga digitada e a
      // derivada do pace; só o ajuste por PESSOA (acima) fica na frente.
      //
      // SDR (Leo, 10/12/2026: "deixe as regras do antigo igual deixamos do
      // novo"): contratos e receita seguem o NÍVEL da pessoa, como o closer e
      // como o CRM novo (ADR 0036 de lá). De 06/10 a 10/12 o SDR perseguia a
      // meta do mês da equipe inteira, e o placar dos dois CRMs mostrava metas
      // diferentes pra mesma pessoa. A meta do mês da equipe (receita do mês
      // da empresa e os contratos que saem dela) continua valendo pra quem
      // aparece no placar de SDR SEM trilha de nível — o Robô SDR, um admin
      // dono de lead — e pro nível sem meta no plano: é o "sem nível, a meta da
      // casa" de lá.
      const pessoa = users.find((x) => x.id === userId);
      const daEquipe = () => {
        if (role !== "sdr" || (metric !== "won" && metric !== "revenue")) return null;
        const t = metric === "won" ? derivedChain?.won : derivedChain?.target;
        return Number(t) > 0 ? { target: round2(Number(t)), period: "month", scope: "team", teamTarget: round2(Number(t)), people: 1 } : null;
      };
      if (role === "sdr" && !leveledRoleOf(pessoa)) {
        const equipe = daEquipe();
        if (equipe) return equipe;
      }
      const comp = compGoalFor(compPlansAll, role, metric, compLevelOf(pessoa));
      if (comp) return comp;
      const equipe = daEquipe();
      if (equipe) return equipe;
      const r = goals.find((g) => g.scope === "role" && g.key === role && g.metric === metric);
      if (!r) {
        // Indicação: alvo derivado da BASE — cada cliente precisa render N
        // indicações (regra do Leo), então o alvo do CS = N × a carteira DELE, e
        // escala sozinho conforme a base cresce. Manual (user/role) ainda vence.
        if (metric === "referrals") {
          const custs = custByOwner.get(userId) || 0;
          const t = custs > 0 ? Math.max(1, Math.round(REFERRALS_PER_CUSTOMER * custs)) : 0;
          return t > 0 ? { target: t, period: "month", scope: "derived", perCustomer: REFERRALS_PER_CUSTOMER, customers: custs } : null;
        }
        // Só VOLUME de time se deriva. Ticket e taxa entram na cadeia como
        // premissa (vêm do histórico), então virar meta seria dizer "seu alvo é
        // o que você já faz" — alvo que ninguém persegue.
        const auto = derivado[`${role}.${metric}`];
        if (!(Number(auto) > 0) || !TEAM_METRICS.has(metric)) return null;
        const people = headcount(role);
        return { target: round2(auto / people), period: "month", scope: "derived", teamTarget: auto, people };
      }
      const total = Number(r.target) || 0;
      const period = r.period || "month";
      if (!TEAM_METRICS.has(metric)) return { target: total, period, scope: "role" };
      const people = headcount(role);
      // teamTarget/people ficam no payload pra UI poder dizer "12 dos 24 do time".
      return { target: round2(total / people), period, scope: "role", teamTarget: total, people };
    };
    // Conversão sobre as calls AGENDADAS (o placar chama de callWinRate no SDR e
    // winRateCall no closer) NÃO é meta digitada: é CONTA — comparecimento ×
    // fechamento. Ter as três editáveis é o que deixava o card do closer se
    // contradizendo: 25% das agendadas com 75% de comparecimento são 33% das que
    // aconteceram, nunca 25%. Meta por PESSOA legada nesse campo ainda vence.
    const rateGoal = (role, metric, fallback) => {
      const g = goalFor("", role, metric);
      return Number(g?.target) > 0 ? Number(g.target) / 100 : fallback;
    };
    const bookedWinGoal = (uid, role) => goalFor(uid, role, role === "sdr" ? "callWinRate" : "winRateCall") || {
      target: round2(rateGoal("sdr", "showRate", RATE_BENCHMARKS.showRate) * rateGoal("closer", "conversaoCall", RATE_BENCHMARKS.closeRate) * 100),
      period: "month", scope: "derived", from: ["showRate", "conversaoCall"],
    };
    const nameOf = (id) => users.find((u) => u.id === id)?.name || id;
    // Escopo de PRODUTO: quem atende só outro workspace (a Ana é só UniqueKids)
    // não entra no placar daqui. Quem tem lead/cliente deste produto entra de
    // qualquer jeito — as listas abaixo somam owner/closer dos registros.
    const withRole = (role) => users.filter((u) => inProduct(u) && (u.roles || []).includes(role)).map((u) => u.id);
    const goalMap = (uid, role, metrics) => Object.fromEntries(metrics.map((m) => [m, goalFor(uid, role, m)]).filter(([, g]) => g));

    // Metas da vaga com o realizado DA PESSOA — é o que o cartão dela mostra na
    // Visão geral. Sai daqui (e não de um mapa no front) pra o valor ser o MESMO
    // que o resto do placar já calculou pra ela. Entra a métrica que tem meta OU
    // valor medido: meta em branco e sem medição não vira linha vazia no cartão.
    const personTargets = (uid, role, values) => (META_CATALOG.find((c) => c.role === role)?.metrics || []).flatMap((m) => {
      const goal = goalFor(uid, role, m.metric);
      const target = Number(goal?.target) > 0 ? Number(goal.target) : null;
      const value = values[m.metric] ?? null;
      if (target == null && value == null) return [];
      return [{
        metric: m.metric, label: m.label, unit: m.unit, kind: m.kind, hint: m.hint || "",
        // `target` já é a PARTE desta pessoa (goalFor reparte a meta do time);
        // `kind` diz se a tela pode reescalar a meta do mês pra janela.
        target, period: goal?.period || "month",
        teamTarget: goal?.teamTarget ?? null, people: goal?.people ?? 1,
        value,
      }];
    });

    // ── Réguas do metrics-core amarradas ao dataset da requisição ─────────────
    // Safra de calls, resolução compareceu/furo/vendeu e fechamentos na janela
    // moram no metrics-core.js — regra nova entra LÁ. Fechamento segue a régua
    // oficial da venda como fato do lead (isWonLead + wonAt), com fallback pro
    // lead legado sem carimbo (startedAt do cliente vinculado).
    const actsOf = (id) => actsByLead.get(id) || [];
    // `inWin` vai junto: a testemunha (resumo de call) só decide compareceu/
    // furou quando o resumo é DESTA janela (ver callOutcome no metrics-core).
    const callOutcome = (list) => coreCallOutcome(product, list, actsOf, today, inWin);
    // QUAIS leads furaram (mesma régua da contagem) — a Análise de Desempenho
    // lista os nomes na revisão do dia. Teto de 50 pra o payload não inchar.
    const callResult = (l) => coreCallResultOf(product, l, actsOf, today, inWin);
    const LIST_MAX = 50;
    const refs = (list) => list.slice(0, LIST_MAX).map((l) => ({ id: l.id, name: l.name || "" }));
    const noShowRefs = (list) => refs(list.filter((l) => callResult(l) === "noShow"));
    const customerStartByLead = customerStartMap(customers);
    const winTransitionsFor = (list) => winsIn(product, list, inWin, customerStartByLead);

    // ── Histórico pré-cockpit e atribuição de contato (régua única) ───────────
    // O ajuste (product.paceAdjust) só entra quando a JANELA alcança a época
    // anterior ao 1º registro de atividade (senão "ontem" inflava). Época = 1º
    // dia com atividade do produto (ou product.paceAdjust.before, se fixado).
    let activityEpoch = null;
    for (const a of allActs) {
      if (a.saas !== product.id) continue;
      const d = dayKey(a.at);
      if (d && (!activityEpoch || d < activityEpoch)) activityEpoch = d;
    }
    const adjCutoff = product.paceAdjust?.before || activityEpoch;
    const teamAdjust = product.paceAdjust && (!adjCutoff || since < adjCutoff) ? product.paceAdjust : null;
    const adjN = (k) => (teamAdjust && Number(teamAdjust[k]) > 0 ? Math.round(Number(teamAdjust[k])) : 0);
    // GANHO nunca usa ajuste (decisão do Leo, 24/07: "o ganho segue pelo que
    // foi preenchido no cliente") — as vendas pré-cockpit foram registradas com
    // wonAt real (#293), então somar um "+won" contaria em dobro. O campo fica
    // fora da lista mesmo que exista no product.paceAdjust.
    const adjApplied = teamAdjust
      ? ["leads", "contacted", "booked", "shown"].reduce((o, k) => (adjN(k) ? { ...o, [k]: adjN(k) } : o), null)
      : null;
    // O histórico mora nas PESSOAS (decisão do Leo, 24/07): os contatos antigos
    // foram trabalho do SDR e as calls dos closers, então o ajuste soma nos
    // VOLUMES dos cards deles (e nos buckets do funil) — o funil segue sendo a
    // soma dos cards também no histórico. Taxa nenhuma usa o histórico (não há
    // registro do resultado daquelas calls). Ganhos antigos ficam FORA dos
    // cards: seguem o que está preenchido nos registros (lead.closer/cliente).
    const histShare = (total, ids) => {
      const map = new Map();
      if (!(total > 0) || !ids.length) return map;
      const base = Math.floor(total / ids.length);
      let rest = total - base * ids.length;
      for (const id of [...ids].sort()) map.set(id, base + (rest-- > 0 ? 1 : 0));
      return map;
    };
    // Histórico da AGENDA: contato e agendadas somam no SDR (o card dele = topo
    // do funil). As REALIZADAS históricas voltam pros closers (Leo, 25/07:
    // "mantém as calls realizadas e ajusta só a %") — o número exibido no card
    // fica cheio e a Call→ganho passa a dividir por ELE (won ÷ realizadas
    // mostradas), então o card fecha e o funil = soma dos closers.
    const contactedHist = histShare(adjN("contacted"), withRole("sdr"));
    const bookedHist = histShare(adjN("booked"), withRole("sdr"));
    const shownHist = histShare(adjN("shown"), withRole("closer"));
    // O histórico de REALIZADAS (shown) NÃO entra nos cards dos closers: aquelas
    // calls pré-cockpit não têm ganho registrado, então inflariam "Calls
    // realizadas" sem inflar "Ganhos" e a Call→ganho do card não bateria
    // (Leo, 25/07: "25/8 não é 40"). Fica só no TILE do funil (com o aviso),
    // que é team-level. O card do closer conta as calls REAIS dele.
    // Contato = ação HUMANA — régua única do metrics-core (a automação fica de
    // fora do total, em automationReached). Com um ÚNICO SDR na vaga, TODO
    // contato humano credita NELE (decisão do Leo, 25/07): o funil de
    // prospecção é dele, mesmo quando um closer respondeu o lead. Com mais de
    // um SDR volta a atribuição pelo autor do 1º contato.
    const sdrRoleIds = withRole("sdr");
    const soloSdr = sdrRoleIds.length === 1 ? sdrRoleIds[0] : null;
    const humanIds = new Set(users.map((u) => u.id));
    const contact = contactAttribution({ leads, actsOf, waMessages, saas: product.id, inWin, humanIds, creditAllTo: soloSdr || undefined });
    const contactsOf = (uid) => contact.byAuthor.get(uid) || 0;
    // Contatos SEM resposta (Análise de Desempenho, 10/09): dos leads que a
    // pessoa contatou na janela, quais nunca responderam no WhatsApp depois do
    // 1º contato. Mesma atribuição do `contacted` (contactAttribution, SDR
    // único herda tudo), então "sem resposta" ⊆ "contatados" por construção.
    const unanswered = unansweredContacts({ contact, waMessages, saas: product.id });
    // Follow-ups EXECUTADOS pelo closer: toque humano em lead em Follow-up na
    // janela, 1 por lead por dia (régua no metrics-core).
    const fuTouches = followupTouches({ product, leads, actsOf, waMessages, inWin, humanIds });
    // ALCANCE por QUALQUER canal (sdr-bot incluído) — desde 03/09 (Leo) é a
    // régua do FUNIL e das taxas de cobertura: com o SDR automatizado atendendo
    // todo lead no 1º minuto, "contatado = só humano" lia 40% com cobertura real
    // de 100%. O contato HUMANO (contactAttribution acima) segue sendo a régua
    // dos CARDS por pessoa e do workload `contacted` (cobrança do time).
    const anyFirst = firstResponseAttribution({ leads, actsOf, waMessages, saas: product.id, inWin, humanIds });
    // Safra de calls do TIME — callAt na janela OU call com transcrição na
    // janela (callCohortIn): a testemunha resgata a call feita cujo callAt foi
    // remarcado/limpo depois (Leo, 03/08). O funil e o card do SDR único leem
    // DESTA safra (call sem dono também credita no SDR).
    const teamBooked = callCohortIn(leads, actsOf, inWin);
    const teamOutcome = callOutcome(teamBooked);
    // COBERTURA da safra (a "taxa de contato" honesta): dos leads que ENTRARAM
    // na janela, quantos foram alcançados — é o que o rótulo promete ("dos
    // leads novos, quantos você alcança"). Alcance por QUALQUER canal (robô
    // incluído, Leo 03/09). Restrita à COORTE, então nunca passa de 100%. O
    // tile "Contatados" é WORKLOAD (inclui lead antigo trabalhado agora +
    // histórico pré-cockpit), a TAXA não — daí a divergência que o Leo viu
    // (347 contatados vs 302 que entraram = "126%" sem sentido).
    const cohortRate = (list) => {
      const entered = list.filter((l) => inWin(l.createdAt));
      const reached = entered.filter((l) => anyFirst.has(l.id)).length;
      return entered.length > 0 ? round2((reached / entered.length) * 100) : null;
    };
    const teamContactRate = cohortRate(leads);

    // ── Mentoria (a segunda fila, do SDR) ─────────────────────────────────────
    // Conta FORA do funil, com atribuição própria: o lead da mentoria não entra
    // no `leads` acima (isRealLead o exclui de propósito), então o 1º contato
    // dele precisa de uma passada própria do contactAttribution. Régua em
    // metrics-core (mentoriaScore) pra tela e placar lerem o mesmo número.
    const mentoriaLeads = allLeads.filter((l) => l.saas === product.id && isMentoriaLead(l) && !l.internal);
    const mentoriaContact = contactAttribution({
      leads: mentoriaLeads, actsOf, waMessages, saas: product.id, inWin, humanIds,
      creditAllTo: soloSdr || undefined,
    });
    const mentoria = mentoriaScore(product, mentoriaLeads, {
      inWin, startByLead: customerStartByLead,
      contactedIds: mentoriaContact.leadIds, authorOf: mentoriaContact.authorOf, valueOf,
    });
    const mentoriaOf = (uid) => mentoria.byUser.find((b) => b.user === uid)
      || { queue: 0, contacted: 0, won: 0, revenue: 0 };

    // ── SDR (agrupado por owner) ──────────────────────────────────────────────
    const slaMs = (Number(cadenceOf(product, firstStage(product)).firstTouchHours) || 48) * HOUR;
    const sdrRole = new Set(withRole("sdr")); // membro do papel SDR sempre aparece (pra ver a meta)
    const sdrIds = [...new Set([...sdrRole, ...leads.map((l) => l.owner).filter(Boolean)])];
    const sdr = sdrIds.map((uid) => {
      const mine = leads.filter((l) => l.owner === uid);
      const cohort = mine.filter((l) => inWin(l.createdAt));
      const touchHours = [];
      let breached = 0;
      for (const l of cohort) {
        const t = (actsByLead.get(l.id) || []).find((a) => TOUCH_TYPES.has(a.type));
        if (t) {
          const h = (new Date(t.at) - new Date(l.createdAt)) / HOUR;
          if (Number.isFinite(h) && h >= 0) touchHours.push(h);
        } else if (Date.now() - new Date(l.createdAt).getTime() > slaMs) {
          breached++;
        }
      }
      // Calls agendadas = calls dos leads DELE (owner) pela DATA DA CALL — a
      // MESMA régua do funil (callAt na janela; régua única, Leo 24/07), com o
      // resgate da testemunha (callCohortIn: call transcrita na janela conta
      // mesmo com callAt remarcado/limpo — Leo, 03/08). Call SEM dono credita
      // no SDR único (Leo, 25/07). O COUNT mostrado soma a parte histórica
      // (booked pré-cockpit) pra bater com o tile do funil; as TAXAS usam só o
      // orgânico (histórico não tem resultado registrado).
      const booked = callCohortIn(leads.filter((l) => l.owner === uid || (!l.owner && uid === soloSdr)), actsOf, inWin);
      const callsBookedOrganic = booked.length;
      const callsBooked = callsBookedOrganic + (bookedHist.get(uid) || 0);
      // Das agendadas, quantas são ICP (nota S/A/B — a faixa que vai pro closer
      // sênior). Só orgânico: o histórico não tem nota.
      const icpBooked = booked.filter((l) => isIcpLead(l, gradeRules));
      // Social selling que VIROU lead: lead com origem "Social selling" criado
      // na janela com ela de dona (o executado vem do registro diário, na
      // rota /api/desempenho).
      const ssLeads = mine.filter((l) => inWin(l.createdAt) && isSocialSellingLead(l));
      const noReplyOf = unanswered.get(uid) || { count: 0, leadIds: [] };

      // Show-rate e calls→ganho sobre o cohort de calls agendadas (callOutcome).
      // `sold`: das calls da safra, as que já viraram VENDA (com a regra do pagamento, só depois do 1º pagamento).
      const { shown, noShow, pending, sold: wonFromCalls } = callOutcome(booked);
      const leadsNew = cohort.length;
      const leadsPrev = hasPrev ? mine.filter((l) => inPrev(l.createdAt)).length : null;
      // Contatados = a MESMA régua do funil (24/07): leads cujo 1º contato
      // humano da janela foi DELE (contactAttribution — vale qualquer lead, não
      // só os que têm ele de owner) + a parte dele do histórico pré-cockpit.
      // Mover etapa deixou de contar como contato; as TAXAS usam só o orgânico.
      const contactedOrganic = contactsOf(uid);
      const contacted = contactedOrganic + (contactedHist.get(uid) || 0);
      // Remarcações = calls que o cliente pediu pra mudar de horário na confirmação
      // e o SDR remarcou (toque com meta.event="reschedule"). Conta EVENTOS (um lead
      // pode remarcar mais de uma vez).
      let reschedules = 0;
      for (const l of mine) {
        for (const a of actsByLead.get(l.id) || []) {
          if (inWin(a.at) && a.author === uid && a.meta?.event === "reschedule") reschedules++;
        }
      }
      // Taxa de contato = COBERTURA da safra (dos leads que ENTRARAM, quantos
      // alcançou) — nunca passa de 100% (o rótulo diz "dos leads novos, quantos
      // você alcança"). Pro SDR único é a mesma do funil.
      const contactRate = uid === soloSdr ? teamContactRate : cohortRate(mine);
      // Contratos e receita DAS OPORTUNIDADES DELE (owner) na janela — as duas
      // pernas do plano de remuneração do SDR (a receita dele é a fechada das
      // oportunidades que ELE gerou, regra 3 do plano de 04/08). Base do
      // dinheiro: inclui a mentoria (Leo, 16/08).
      const mineSale = saleLeads.filter((l) => l.owner === uid);
      const winMineAt = winTransitionsFor(mineSale);
      // Conta grande fora do RESULTADO (Leo, 19/08): um contrato de R$ 120 mil
      // no meio de vendas de 3 a 7 mil faz o placar da pessoa (e a meta do mês)
      // parecerem batidos sem a operação ter rodado. Sai do que é cobrado; o
      // que ela fechou volta em campo próprio (`key*`) pro rodapé da tela.
      const wonMineAll = [...winMineAt.keys()].map((id) => saleById.get(id)).filter(Boolean);
      const wonMineLeads = wonMineAll.filter(isCore);
      const keyMineLeads = wonMineAll.filter(isKey);
      const partnerMineLeads = wonMineAll.filter(isPartner);
      const wonMine = wonMineLeads.length;
      // Receita RECONHECIDA (faturado/recorrente entra só pelo recebido) — é
      // ela que a meta cobra. O contratado segue ao lado, pro card mostrar
      // "vendeu 12 mil, entrou 1 mil" em vez de sumir com a diferença.
      const revenueMine = revenueOf(wonMineLeads, valueOf);
      const contractedMine = tcvOf(wonMineLeads);
      const keyRevenueMine = revenueOf(keyMineLeads, valueOf);
      // Taxa de agendamento em COORTE (régua #650): das leads DA JANELA cujo 1º
      // contato foi dele, quantas viraram call. Workload (lead antigo tocado
      // pela nutrição) segue no COUNT, mas não afunda mais a taxa.
      const cohortContactedMine = leads.filter((l) => inWin(l.createdAt) && contact.authorOf?.get(l.id) === uid).length;
      const bookedCohortMine = booked.filter((l) => inWin(l.createdAt)).length;
      const bookingRate = cohortContactedMine > 0 ? round2((bookedCohortMine / cohortContactedMine) * 100) : null;
      // Comparecimento = das que JÁ deveriam ter acontecido (realizadas + não
      // compareceram), quantas aconteceram — exclui as calls FUTURAS (Leo,
      // 25/07). Pro SDR único é o MESMO número do funil (safra do time +
      // histórico, sem as futuras).
      const showNum = uid === soloSdr ? teamOutcome.shown + adjN("shown") : shown;
      const showDen = uid === soloSdr
        ? teamOutcome.shown + adjN("shown") + teamOutcome.noShow
        : shown + noShow;
      const showRate = showDen > 0 ? round2((showNum / showDen) * 100) : null;
      // Mentoria: a segunda fila do SDR (Leo, 16/08). Fica em campo PRÓPRIO, de
      // fora das duas pernas do plano de remuneração — contabilizar é uma
      // decisão, pagar comissão em cima é outra, e essa é do Leo.
      const men = mentoriaOf(uid);
      return {
        user: uid, name: nameOf(uid),
        contactRate,
        targets: personTargets(uid, "sdr", { contactRate, bookingRate, showRate, contacts: contacted, callsBooked, won: wonMine, revenue: revenueMine }),
        won: wonMine, revenue: revenueMine, // as duas pernas do plano (oportunidades DELE)
        contracted: contractedMine,         // o mesmo em CONTRATO cheio (faturado inteiro)
        keyWon: keyMineLeads.length, keyRevenue: keyRevenueMine, // conta grande fora do placar
        partnerWon: partnerMineLeads.length, partnerRevenue: revenueOf(partnerMineLeads, valueOf), // venda de parceiro fora do placar
        mentoriaQueue: men.queue, mentoriaContacted: men.contacted,
        mentoriaWon: men.won, mentoriaRevenue: men.revenue,
        leadsNew,
        leadsPrev, // leads da janela anterior (base da meta dinâmica de calls)
        contacted,
        reschedules,
        callsBooked,
        callsBookedIcp: icpBooked.length,   // das agendadas, as com nota de ICP da régua do produto
        icpBasis: gradeBasis(booked, gradeRules), // de qual método da régua veio a nota das agendadas
        noReply: noReplyOf.count,           // contatados por ela que nunca responderam
        socialSellingLeads: ssLeads.length, // leads nascidos do social selling dela
        bookingRate,
        firstTouchMedianH: median(touchHours),
        withinSla: touchHours.filter((h) => h <= slaMs / HOUR).length,
        breached, // novos que estouraram o SLA e seguem sem toque
        showRate,
        shown, // compareceram (dos leads dele; o % do SDR único usa a safra do time)
        noShow, // não compareceram (call vencida sem acontecer)
        pending, // agendadas pro futuro (ainda vão acontecer)
        wonFromCalls,
        callWinRate: callsBookedOrganic > 0 ? round2((wonFromCalls / callsBookedOrganic) * 100) : null,
        // Quem é quem (Análise de Desempenho): até 50 refs por lista.
        detail: {
          noShow: noShowRefs(booked),
          icp: refs(icpBooked),
          noReply: refs(noReplyOf.leadIds.map((id) => leadById.get(id)).filter(Boolean)),
          socialSelling: refs(ssLeads),
        },
        // Metas por TAXA (o alvo absoluto de calls sai de leads × bookingRate na
        // UI); callsBooked absoluto fica de fallback se alguém preferir fixo.
        goals: { ...goalMap(uid, "sdr", ["contactRate", "bookingRate", "showRate", "callsBooked", "contacts", "won", "revenue", "mentoriaWon", "mentoriaRevenue"]), callWinRate: bookedWinGoal(uid, "sdr") },
      };
    }).filter((p) => sdrRole.has(p.user) || p.leadsNew > 0 || p.callsBooked > 0 || p.contacted > 0) // ghost/owner legado só com atividade; SDR real sempre
      .sort((a, b) => b.callsBooked - a.callsBooked);

    // ── Closer (agrupado por closer) ──────────────────────────────────────────
    // Quem está no campo `closer` de um lead conta — inclusive o CS/integrador
    // que fechou um negócio (o papel não censura o placar; o fechamento dele
    // aparece aqui E as contas dele seguem no painel de CS). O filtro final
    // (calls > 0 || won > 0) já esconde quem não tem movimento.
    const closerRole = new Set(withRole("closer")); // membro do papel closer sempre aparece (pra ver a meta)
    // Quem vendeu upsell na janela também entra (é venda dele, mesmo sendo CS).
    const closerIds = [...new Set([...closerRole, ...leads.map((l) => l.closer).filter(Boolean), ...upsellSales.map((i) => i.soldBy).filter(Boolean)])];
    // ── Follow-up do closer (submetas da Visão geral) ─────────────────────────
    // "Follow-ups em dia" = estado ATUAL: leads dele parados em etapa de kind
    // followup cujo dia do próximo contato (followupAt; sem ele, o GPS) ainda
    // não passou — sem dia conta como atrasado (o "sem próximo passo").
    // "Resgate" = dos leads que CAÍRAM em follow-up na janela (transição de
    // etapa nas activities, ou o card parado lá com stageSince na janela),
    // quantos viraram ganho (régua oficial isWonLead) — não importa quando.
    const nowMs = now().getTime();
    const followupCohortOf = (mine) => {
      const ids = new Set();
      for (const l of mine) {
        if (kindOf(product, l.stage) === "followup" && inWin(l.stageSince)) { ids.add(l.id); continue; }
        for (const a of actsByLead.get(l.id) || []) {
          if (a.type === "stage" && inWin(a.at) && kindOf(product, a.meta?.to) === "followup") { ids.add(l.id); break; }
        }
      }
      return [...ids].map((id) => leadById.get(id)).filter(Boolean);
    };
    const closer = closerIds.map((uid) => {
      const mine = leads.filter((l) => l.closer === uid);
      // Calls agendadas (pela data da call) e quantas ACONTECERAM (compareceram):
      // avançou pra frente OU perdeu por outro motivo; no-show não conta. As
      // AGENDADAS (agenda) são do SDR — o closer conta só as que aconteceram com
      // ele (`calls` = orgânico dele). "Calls realizadas" MOSTRA o real + a parte
      // dele do histórico (o número que o Leo quer manter), e a Call→ganho
      // divide por ESSE mesmo número, então o card fecha.
      const callLeads = callCohortIn(mine, actsOf, inWin);
      const calls = callLeads.length;
      // Compareceu/furo pela MESMA régua da safra (callOutcome do metrics-core).
      const callOut = callOutcome(callLeads);
      const callsShown = callOut.shown + (shownHist.get(uid) || 0);
      const fuDone = fuTouches.get(uid) || { count: 0, leadIds: [] };
      // GANHO do closer = venda na janela pela régua oficial (isWonLead +
      // wonAt, metrics-core). O valor do negócio é lançado no fechamento
      // (ver stage-move/DestinoSection).
      // O dinheiro (as duas pernas do plano) inclui a mentoria que ELE fechou;
      // as TAXAS abaixo dividem pelas calls da plataforma, então usam o ganho
      // da plataforma — senão a conversão passaria de 100% com uma venda de
      // mentoria, que não nasce de call agendada aqui.
      const mineSale = saleLeads.filter((l) => l.closer === uid);
      const winAt = winTransitionsFor(mineSale);
      // CONTA GRANDE FORA DO RESULTADO (Leo, 19/08 — antes só as médias
      // ignoravam): um bespoke de R$ 120 mil no meio de vendas de 3 a 7 mil
      // faz o placar bater sem a operação ter rodado. Agora won/revenue e a
      // conversão da call são do NÚCLEO; o que ele fechou de conta grande sai
      // em `keyWon`/`keyRevenue` pro rodapé, e o dinheiro segue cheio no caixa.
      const wonAll = [...winAt.keys()].map((id) => saleById.get(id)).filter(Boolean);
      const keyWonLeads = wonAll.filter(isKey);
      const partnerWonLeads = wonAll.filter(isPartner); // venda de parceiro: fora como a conta grande
      const wonLeads = wonAll.filter(isCore);
      // Upsells que ELE vendeu na janela: entram no nº e no R$ (só o que caiu),
      // fora das taxas de call. Conta grande vai pro rodapé, como o lead.
      const upsMineAll = upsellsOf(uid);
      const upsMine = upsMineAll.filter((i) => !isKeyUpsell(i));
      const keyUpsMine = upsMineAll.filter(isKeyUpsell);
      const upsellN = upsMine.length;
      const upsellRevenue = upsellRevenueOf(upsMine, upsellValue);
      const wonN = wonLeads.length + upsellN;
      // Receita RECONHECIDA da janela (régua do metrics-core): faturado e
      // assinatura recorrente entram só pelo que ENTROU. Ticket e R$/call saem
      // dela também, senão o card não fecha (won × ticket ≠ receita); o
      // contrato cheio fica em `contracted`, ao lado.
      const revenue = round2(revenueOf(wonLeads, valueOf) + upsellRevenue);
      const contracted = round2(tcvOf(wonLeads) + upsellContractedOf(upsMine));
      const coreWonN = wonN;
      const coreRevenue = revenue;
      // Ciclo CALL → GANHO: dias da call marcada até o fechamento (integração).
      const cycle = wonAll.map((l) => (l.callAt ? (new Date(winAt.get(l.id)) - new Date(l.callAt)) / DAY : null))
        .filter((d) => Number.isFinite(d) && d >= 0);
      const lost = mine.filter((l) => isLoss(product, l.stage) && inWin(l.stageSince));
      const reasonCount = {};
      for (const l of lost) { const r = l.lostReason || "nao_informado"; reasonCount[r] = (reasonCount[r] || 0) + 1; }
      const lossReasons = Object.entries(reasonCount).map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
      // Conversão na call POR SAFRA (Leo, 10/12): das calls REALIZADAS dele na
      // janela, quantas já viraram venda (`sold`: com a regra do pagamento, só
      // depois do 1º pagamento). Antes era ganhos DA JANELA ÷ calls realizadas
      // NA JANELA (Leo, 25/07), negócios diferentes em cima e embaixo: com a
      // venda contando no dia do pagamento, 3 vendas de calls de agosto e
      // novembro sobre 1 call de dezembro deram 300%. Agora nunca passa de
      // 100%; a venda de follow-up entra na taxa do mês em que a CALL
      // aconteceu (sobe a taxa daquele mês quando paga) e segue em `won` e
      // `revenue` do mês em que pagou. O denominador é o MESMO callsShown do
      // card (inclui o histórico, que não tem venda).
      const wonFromCalls = callOut.sold;
      const conversao = callsShown > 0 ? round2((wonFromCalls / callsShown) * 100) : null;
      // Follow-up: fila atual em dia + resgate da janela (réguas no bloco acima).
      const fuNow = mine.filter((l) => kindOf(product, l.stage) === "followup");
      // Follow-up é por DIA (followup-contacts.js): em dia enquanto o dia do
      // próximo contato (ou do GPS, depois do 4º) não passou em Brasília.
      const hojeBrt = todayBrt(new Date(nowMs));
      const followupOnTime = fuNow.filter((l) => {
        const day = followupDayOf(l.followupAt) || followupDayOf(l.nextActionAt);
        return !!day && day >= hojeBrt;
      }).length;
      const fuCohort = followupCohortOf(mine);
      const followupWon = fuCohort.filter((l) => isClosedLead(product, l)).length; // resgate = fechou (pago ou não: é desfecho, não venda datada)
      return {
        user: uid, name: nameOf(uid),
        targets: personTargets(uid, "closer", {
          conversaoCall: conversao,
          callsShown,
          won: wonN, revenue: round2(revenue), ticket: coreWonN > 0 ? round2(coreRevenue / coreWonN) : null,
        }),
        calls, callsShown,
        noShow: callOut.noShow,   // calls dele que furaram (mesma régua do SDR)
        pending: callOut.pending, // marcadas pro futuro (ainda vão acontecer)
        followupsDone: fuDone.count, // follow-ups executados (toque em lead em Follow-up, 1/lead/dia)
        won: wonN, revenue: round2(revenue), contracted, lost: lost.length,
        upsells: upsellN, upsellRevenue, // a parte do won/revenue que veio de upsell (venda pra cliente atual)
        conversaoCall: conversao,
        wonFromCalls, // das calls dele da janela, quantas já viraram venda (numerador da conversão)
        winRateCall: calls > 0 ? round2((wonFromCalls / calls) * 100) : null,
        revenuePerCall: calls > 0 ? round2(coreRevenue / calls) : null,
        ticket: coreWonN > 0 ? round2(coreRevenue / coreWonN) : null,
        keyWon: keyWonLeads.length + keyUpsMine.length,                // contas grandes que ELE fechou na janela (upsell incluso)
        keyRevenue: round2(revenueOf(keyWonLeads, valueOf) + upsellRevenueOf(keyUpsMine, upsellValue)),
        partnerWon: partnerWonLeads.length,                             // vendas de parceiro com ele de closer (fora do placar)
        partnerRevenue: revenueOf(partnerWonLeads, valueOf),
        cycleDays: median(cycle),
        lossReasons,
        followupNow: fuNow.length,           // leads dele em follow-up agora
        followupOnTime,                      // desses, com o GPS em dia
        followupCohort: fuCohort.length,     // caíram em follow-up na janela
        followupWon,                         // desses, resgatados pra ganho
        followupWinRate: fuCohort.length > 0 ? round2((followupWon / fuCohort.length) * 100) : null,
        detail: {
          noShow: noShowRefs(callLeads),
          followups: refs(fuDone.leadIds.map((id) => leadById.get(id)).filter(Boolean)),
        },
        goals: { ...goalMap(uid, "closer", ["won", "revenue", "conversaoCall", "ticket", "followupWinRate", "callsShown"]), winRateCall: bookedWinGoal(uid, "closer") },
      };
    }).filter((p) => closerRole.has(p.user) || p.calls > 0 || p.won > 0) // closer legado (ex.: CS que fechou) só com movimento; closer real sempre
      .sort((a, b) => b.revenue - a.revenue);

    // ── CS / retenção (agrupado por customer.owner) ───────────────────────────
    const csRole = new Set(withRole("integrator")); // membros do papel CS sempre aparecem (pra ver a meta)
    // Quem vendeu um upsell (invoice.soldBy) também ganha card, mesmo sem carteira.
    const upsellInvoices = invoicesAll.filter((i) => i.saas === product.id && i.kind === "upsell");
    const csIds = [...new Set([...csRole, ...customers.map((c) => c.owner).filter(Boolean), ...upsellInvoices.map((i) => i.soldBy).filter(Boolean)])];
    const npsSaas = npsAll.filter((n) => !n.saas || n.saas === product.id);
    // Upsells do produto: fatura kind:"upsell" (registrada na ficha do cliente,
    // upsell.js). Atribuída a QUEM VENDEU (invoice.soldBy); fatura antiga sem o
    // carimbo cai no dono do cliente, igual ao resto do bloco.
    // Indicações recebidas na janela: o TOTAL do time segue existindo pro rodapé
    // e pro tile da Visão geral (régua isReferralLead, que conta também a
    // indicação legada, marcada só no texto da origem).
    const teamReferrals = leads.filter((l) => isReferralLead(l) && inWin(l.createdAt)).length;
    // Por PESSOA (Leo, 12/09/2026): desde que o prêmio da coleta é do
    // colaborador (R$ 100 na reunião feita, R$ 500 no fechamento), o número
    // precisa ter dono — antes o mesmo total do time aparecia em todo card de
    // CS, o que não dava pra conferir nem pagar. Só indicação estruturada
    // (cliente indicador + coletor) entra aqui; a régua é do metrics-core.
    const refsBy = referralsByCollector(product, leads, actsOf, inWin, { today });
    const refsOf = (uid) => refsBy.get(uid) || { collected: 0, meetings: 0, closed: 0, value: 0 };
    const cs = csIds.map((uid) => {
      const mine = customers.filter((c) => c.owner === uid);
      // Contas ativas = sem churn (endedAt no passado); as churnadas continuam
      // no `mine` pra NPS/upsell históricos, mas saem do placar de carteira.
      const mineActive = mine.filter((c) => !isChurnedCustomer(c));
      const mineIds = new Set(mine.map((c) => c.id));
      const newAccounts = mine.filter((c) => inWin(c.startedAt)).length;
      // Churn agora é evento do CLIENTE (customer.endedAt — botão da ficha ou
      // cancelamento da recorrência no MP), não mais inferido da assinatura.
      // Retenção = 100 − churn% sobre a base (ativas no fim da janela +
      // churnadas nela); sem churn = 100% (honesto). A régua é a churnRateIn
      // do metrics-core, a MESMA do churn da empresa (bônus de time).
      const { churned, retentionRate } = churnRateIn(mine, { since, until });
      // NPS das contas dele: ÍNDICE clássico (promotores − detratores), a régua
      // do npsIndex no metrics-core — é o que o bônus de NPS >= 80 do plano de
      // remuneração cobra. Sem resposta → null.
      const scores = npsSaas.filter((n) => mineIds.has(n.customer) && Number.isFinite(Number(n.score))).map((n) => Number(n.score));
      const npsStats = npsIndex(scores);
      const nps = npsStats.index;
      // Upsells dele na janela: nº = registros (pago ou a receber, pela data do
      // registro/pagamento); R$ = só o que CAIU (fatura paga), a mesma régua de
      // receita reconhecida do resto do cockpit.
      const myUpsells = upsellInvoices.filter((i) => (i.soldBy ? i.soldBy === uid : mineIds.has(i.customer)) && inWin(i.paidAt || i.dueDate || i.createdAt));
      const upsells = myUpsells.length;
      const upsellRevenue = round2(myUpsells.filter((i) => i.status === "paid").reduce((a, i) => a + (Number(i.amount) || 0), 0));
      return {
        user: uid, name: nameOf(uid),
        targets: personTargets(uid, "integrator", { retentionRate, nps, newAccounts, activeAccounts: mineActive.length, upsells, upsellRevenue, referrals: refsOf(uid).collected }),
        activeAccounts: mineActive.length,
        newAccounts,
        churned,
        retentionRate,
        nps, npsCount: npsStats.count, npsPromoters: npsStats.promoters, npsDetractors: npsStats.detractors,
        upsells, upsellRevenue, referrals: refsOf(uid).collected,
        goals: goalMap(uid, "integrator", ["newAccounts", "activeAccounts", "retentionRate", "nps", "upsells", "upsellRevenue", "referrals"]),
      };
    }).filter((p) => p.activeAccounts > 0 || p.newAccounts > 0 || csRole.has(p.user)) // responsável aparece mesmo sem conta (pra ver a meta)
      .sort((a, b) => b.activeAccounts - a.activeAccounts);

    // ── Mídia social (agregado por papel) ─────────────────────────────────────
    // A DEMANDA de conteúdo (posts/stories/ads) já está nas metas; a PRODUÇÃO
    // ainda não tem fonte de dados (posts/stories = tela de Mídia social; ads =
    // fluxo de criar-anúncio), então produzido = 0 por ora — o painel mostra o
    // alvo pra ele perseguir. Sempre exibe quem tem o papel social.
    const social = withRole("social").map((uid) => ({
      user: uid, name: nameOf(uid),
      postsPerMonth: 0, storiesPerMonth: 0, adsPerMonth: 0, // produção não conectada ainda
      targets: personTargets(uid, "social", { postsPerMonth: 0, storiesPerMonth: 0, adsPerMonth: 0 }),
      goals: goalMap(uid, "social", ["postsPerMonth", "storiesPerMonth", "adsPerMonth"]),
    }));

    // ── Funil do TIME (produto inteiro, mesma janela) ─────────────────────────
    // A régua de conversão da Visão geral: contatados → agendaram call →
    // compareceram → ganho, sem recorte por pessoa. Leo (24/07): é o TOTAL DE
    // ATIVIDADE do período — TODA call agendada/realizada e TODO lead tocado na
    // janela, NÃO só a "safra" que ENTROU no período. Antes o funil filtrava por
    // createdAt na janela (coorte), então uma call desta semana de um lead de
    // semanas atrás não entrava e o topo ficava MENOR que a soma dos cards por
    // pessoa (que contam a atividade toda). A coorte de aquisição (dos que
    // entraram → converteram) mora na tela de Aquisição, onde casa com ROAS/CAC.
    // O funil ENCADEIA: cada denominador é o passo anterior.
    // Dinheiro do time: inclui a mentoria (soma dos cards das pessoas, que
    // também a incluem). As TAXAS do funil abaixo (conversão do período,
    // lead→ganho) seguem no ganho da PLATAFORMA, porque os denominadores delas
    // (calls realizadas, leads novos) são da plataforma.
    // Funil e resultado do time SEM conta grande (Leo, 19/08): ganhos, receita e
    // as taxas que saem deles (fechamento do período, lead→ganho) usam a mesma
    // base do placar de cada pessoa — count e taxa NUNCA em bases diferentes.
    // As taxas de SAFRA da call (wonFromCalls/callWinRate) seguem cheias: elas
    // medem se a call converte, não o dinheiro do mês.
    const teamWonAll = [...winTransitionsFor(saleLeads).keys()].map((id) => saleById.get(id)).filter(Boolean);
    const teamKeyLeads = teamWonAll.filter(isKey);
    const teamWonLeads = teamWonAll.filter(isCore);
    const teamPartner = partnerSaleOf(teamWonAll, valueOf, product);
    const teamWonPlatform = teamWonLeads.filter((l) => isRealLead(l));
    // Contatados = a régua única (contactAttribution, lá em cima): leads
    // DISTINTOS com contato HUMANO na janela, cada um no autor do 1º contato.
    // O histórico pré-cockpit mora nos buckets das pessoas (80 no SDR etc.),
    // então a soma do "quem contatou" fecha EXATA com o total do tile.
    const contactedBy = [...contact.byAuthor.entries()]
      .map(([user, n]) => ({ user, name: nameOf(user), leads: n + (contactedHist.get(user) || 0) }));
    for (const [user, n] of contactedHist) {
      if (!contact.byAuthor.has(user)) contactedBy.push({ user, name: nameOf(user), leads: n });
    }
    contactedBy.sort((a, b) => b.leads - a.leads);
    // Quem agendou: as calls pelo DONO do lead (o SDR que prospecta) — o card
    // do SDR conta a MESMA fatia + o histórico das agendadas (também no SDR),
    // então o card = o tile. Call sem dono credita no SDR único (Leo, 25/07). A
    // safra (teamBooked/teamOutcome, callAt) está definida lá em cima — "Calls
    // realizadas" do funil bate com a soma dos cards dos closers (shown).
    const bookedByOwner = new Map();
    for (const l of teamBooked) {
      const dono = l.owner || soloSdr || "";
      bookedByOwner.set(dono, (bookedByOwner.get(dono) || 0) + 1);
    }
    const bookedBy = [...bookedByOwner.entries()]
      .map(([user, n]) => ({ user, name: user ? nameOf(user) : "sem dono", leads: n }))
      .sort((a, b) => b.leads - a.leads);
    const leadsNewN = leads.filter((l) => inWin(l.createdAt)).length + adjN("leads");
    const contactedN = contact.leadIds.size + adjN("contacted");
    // COORTE da janela: dos leads que ENTRARAM nela, quantos receberam contato
    // humano. É o número do FUNIL (funil precisa ser monotônico: 250 contatados
    // sobre 121 leads lia como bug — o workload segue no tile/tooltip). O ajuste
    // pré-cockpit entra igual ao de leads: o histórico é funil de coorte.
    const cohortContactedN = leads.filter((l) => inWin(l.createdAt) && contact.leadIds.has(l.id)).length + adjN("contacted");
    // ALCANÇADOS da coorte: 1ª resposta por QUALQUER canal (robô incluído) nos
    // leads que ENTRARAM na janela — o número do FUNIL desde 03/09 (Leo). O
    // recorte humano (cohortContactedN) segue no payload pro tooltip.
    const reachedCohortN = leads.filter((l) => inWin(l.createdAt) && anyFirst.has(l.id)).length + adjN("contacted");
    // Calls da coorte: das agendadas na janela, as de lead que ENTROU nela —
    // numerador da taxa de agendamento em coorte (workload inflado pela
    // nutrição em massa afundava a taxa: 30÷250 = 12% "vermelho" com o time
    // batendo 30÷97 = 31% na safra real).
    const bookedCohortN = teamBooked.filter((l) => inWin(l.createdAt)).length + adjN("booked");
    const bookedN = teamBooked.length + adjN("booked");
    const shownN = teamOutcome.shown + adjN("shown");
    // Não compareceram (call vencida sem virar call real) e a realizar (call
    // marcada pro futuro) — o histórico pré-cockpit não tem furo nem futuro
    // (10 agendadas = 10 realizadas), então só o orgânico entra aqui. Fecha:
    // agendadas (bookedN) = realizadas (shownN) + não-vieram (noShowN) + futuro.
    const noShowN = teamOutcome.noShow;
    const pendingN = teamOutcome.pending;
    // Base do comparecimento = só o que JÁ deveria ter acontecido (exclui as
    // calls futuras): realizadas + não compareceram.
    const dueN = shownN + noShowN;
    const wonFromCallsN = teamOutcome.sold; // SEM ajuste: ganho segue os registros (venda = paga, pela régua oficial)
    // Upsell do time: TODOS os registrados na janela (com ou sem soldBy) —
    // soma dos cards + os sem vendedor carimbado, pra meta da empresa fechar.
    const teamUpsAll = upsellSales;
    const teamUps = teamUpsAll.filter((i) => !isKeyUpsell(i));
    const teamKeyUps = teamUpsAll.filter(isKeyUpsell);
    const wonN = teamWonLeads.length + teamUps.length;
    const team = {
      leadsNew: leadsNewN,
      contacted: contactedN,               // WORKLOAD humano: leads trabalhados no período + histórico
      contactedInPeriod: contact.leadIds.size, // só o orgânico (sem histórico) — pro subtítulo do tile
      contactedCohort: cohortContactedN,   // COORTE do contato HUMANO — recorte do tooltip
      reachedCohort: reachedCohortN,       // COORTE alcançada por QUALQUER canal (robô incluído) — o número do funil
      callsBooked: bookedN,
      // Taxa de contato = COBERTURA da safra (dos leads que ENTRARAM, quantos
      // foram alcançados, robô incluído) — nunca passa de 100%. NÃO é
      // contacted÷leadsNew, que misturava workload com coorte e dava 126%.
      contactRate: teamContactRate,
      // Taxa de agendamento em COORTE encadeada (mesma régua do funil #650):
      // das leads da janela ALCANÇADAS (robô incluído), quantas marcaram call —
      // numerador e denominador na MESMA base (antes o robô marcava call de
      // lead que nunca entrava no denominador humano e a taxa inflava).
      bookingRate: reachedCohortN > 0 ? round2((bookedCohortN / reachedCohortN) * 100) : null,
      bookedCohort: bookedCohortN,         // calls marcadas de leads DA janela — hover do funil
      shown: shownN,
      noShow: noShowN,       // não compareceram (call vencida sem acontecer) — o gap real
      pending: pendingN,     // agendadas pro futuro (ainda vão acontecer)
      // Comparecimento = das que JÁ deveriam ter acontecido, quantas aconteceram
      // (exclui as futuras): realizadas ÷ (realizadas + não compareceram).
      showRate: dueN > 0 ? round2((shownN / dueN) * 100) : null,
      wonFromCalls: wonFromCallsN, // ganhos DA SAFRA (das calls deste período, quantas já viraram venda)
      // Call agendada → ganho (safra sobre agendadas) e o FECHAMENTO, que desde
      // 10/12 é o da SAFRA (das calls realizadas na janela, quantas já viraram
      // venda): a régua da Visão geral lê `closeRate`. `closeRatePeriod` (ganhos
      // do período ÷ calls realizadas no período) fica só de referência: mistura
      // venda de call antiga com call de agora e passa de 100%.
      callWinRate: bookedN > 0 ? round2((wonFromCallsN / bookedN) * 100) : null,
      closeRate: shownN > 0 ? round2((wonFromCallsN / shownN) * 100) : null,
      closeRatePeriod: shownN > 0 ? round2((teamWonPlatform.length / shownN) * 100) : null,
      won: wonN,             // ganhos do período (por transição + upsells) = soma dos closers, sem conta grande
      wonPlatform: teamWonPlatform.length, // só fechamentos de lead da plataforma (numerador das taxas)
      upsells: teamUps.length, // dos ganhos, quantos são upsell (venda pra cliente atual)
      // Receita do time = a mesma régua dos cards (recebido no faturado), pra
      // meta da empresa e placar individual nunca contarem coisas diferentes.
      revenue: round2(revenueOf(teamWonLeads, valueOf) + upsellRevenueOf(teamUps, upsellValue)),
      upsellRevenue: upsellRevenueOf(teamUps, upsellValue),
      contracted: round2(tcvOf(teamWonLeads) + upsellContractedOf(teamUps)), // contrato cheio do período (contexto)
      // O que a conta grande tirou do resultado (rodapé da tela, nunca some).
      keyAccount: teamKeyLeads.length || teamKeyUps.length ? {
        won: teamKeyLeads.length + teamKeyUps.length,
        revenue: round2(revenueOf(teamKeyLeads, valueOf) + upsellRevenueOf(teamKeyUps, upsellValue)),
        names: [...new Set([...teamKeyLeads.map((l) => l.customerId), ...teamKeyUps.map((i) => i.customer)].map((id) => customers.find((c) => c.id === id)?.name).filter(Boolean))],
      } : null,
      // Venda de parceiro (vendedor externo): fora do resultado, no rodapé.
      partnerSale: teamPartner ? { won: teamPartner.count, revenue: teamPartner.revenue, pending: teamPartner.pending, partners: teamPartner.partners, sellers: teamPartner.sellers } : null,
      // Lead → ganho: ganhos no período ÷ leads que entraram no período. Os dois
      // lados são da PLATAFORMA (a mentoria tem funil e bloco próprios).
      leadToWin: leadsNewN > 0 ? round2((teamWonPlatform.length / leadsNewN) * 100) : null,
      paceAdjust: adjApplied, // histórico pré-cockpit somado (null quando não há; nunca tem won)
      contactedBy,            // quem fez o 1º contato humano de cada lead (soma = total do tile)
      automationReached: contact.automationReached, // leads que a automação alcançou (fora do total)
      bookedBy,               // calls do período pelo DONO do lead (o card do SDR mostra a fatia dele)
      // Metas de TAXA por papel (role-scope) pra colorir a régua na UI.
      goals: {
        bookingRate: goalFor("", "sdr", "bookingRate"),
        showRate: goalFor("", "sdr", "showRate"),
        callWinRate: bookedWinGoal("", "sdr"),
        closeRate: goalFor("", "closer", "conversaoCall"),
      },
    };

    // ── Réguas do Receita Previsível (card "5 métricas" da Visão geral) ───────
    // 1. Leads por CLASSE (Semente/Rede/Alvo): classes nunca entram na mesma
    //    projeção (ciclo e taxa próprios). Soma das classes = leads que entraram
    //    e ganhos do período (a MESMA winTransitionsFor do resto do placar).
    team.classes = classCounts(leads, inWin, winTransitionsFor(leads), valueOf);
    // 2. Caixa do período em 3 baldes (novos · upsell · renovação) — mesma
    //    régua de fatura paga da faixa de meta, só que repartida.
    team.cash = cashBucketsIn(invoicesAll.filter((i) => i.saas === product.id), customers, inWin);
    // 3. Pipeline CRIADO no período ("o indicador mais importante para
    //    sinalizar a receita", p.218): oportunidade = call agendada na janela
    //    (quando o bastão passa pro closer). R$ = valor conhecido (amount) +
    //    ticket mediano dos ganhos de 90d pras oportunidades ainda sem valor.
    const since90 = dayKey(new Date(now().getTime() - 89 * DAY));
    const in90 = (iso) => iso && dayKey(iso) >= since90 && dayKey(iso) <= today;
    const wins90 = winsIn(product, leads, in90, customerStartByLead);
    const ticket90 = median([...wins90.keys()].map((id) => Number(leadById.get(id)?.amount) || 0).filter((v) => v > 0));
    const pipeKnown = teamBooked.reduce((a, l) => a + (Number(l.amount) || 0), 0);
    const pipeNoVal = teamBooked.filter((l) => !(Number(l.amount) > 0)).length;
    team.pipelineCreated = {
      count: teamBooked.length,
      // Requalificadas: das oportunidades da janela, quantas o closer já ACEITOU
      // (lead.oppAccepted, o aceite do drawer) — a régua do livro pro crédito.
      accepted: teamBooked.filter((l) => l.oppAccepted).length,
      valueKnown: round2(pipeKnown),
      ticketMedian90: ticket90,
      estimated: round2(pipeKnown + (ticket90 || 0) * pipeNoVal),
    };
    // 4. SLA de 1º TOQUE: minutos do cadastro até o 1º contato humano (mesma
    //    régua do contactAttribution) nos leads que ENTRARAM na janela. Meta de
    //    resposta: 5 minutos em horário comercial (lead de madrugada/fim de
    //    semana entra na mediana com a espera real — a fila abre 8h).
    const touchMins = [];
    let within5 = 0;
    const slaCohort = leads.filter((l) => inWin(l.createdAt));
    for (const l of slaCohort) {
      const at = contact.firstAt?.get(l.id);
      if (!at) continue;
      const m = (new Date(at) - new Date(l.createdAt)) / 60_000;
      if (!Number.isFinite(m) || m < 0) continue;
      touchMins.push(m);
      if (m <= 5) within5++;
    }
    team.firstTouch = {
      medianMin: touchMins.length ? round2(median(touchMins)) : null,
      within5m: within5,
      touched: touchMins.length,
      cohort: slaCohort.length,
      pct5m: touchMins.length ? round2((within5 / touchMins.length) * 100) : null,
    };
    // 4b. SLA de 1ª RESPOSTA por QUALQUER canal (sdr-bot incluído): a espera
    //     REAL do lead com o SDR automatizado no ar. A régua humana acima segue
    //     intacta (é a cobrança do time); esta mede máquina + time juntos, e
    //     `botFirst` diz em quantos leads o robô chegou antes de todo mundo.
    //     (`anyFirst` é o mesmo mapa que alimenta o funil, calculado lá em cima.)
    const respMins = [];
    let within5Any = 0, botFirst = 0;
    for (const l of slaCohort) {
      const r = anyFirst.get(l.id);
      if (!r) continue;
      const m = (new Date(r.at) - new Date(l.createdAt)) / 60_000;
      if (!Number.isFinite(m) || m < 0) continue;
      respMins.push(m);
      if (m <= 5) within5Any++;
      if (!r.human) botFirst++;
    }
    team.firstResponse = {
      medianMin: respMins.length ? round2(median(respMins)) : null,
      within5m: within5Any,
      responded: respMins.length,
      cohort: slaCohort.length,
      pct5m: respMins.length ? round2((within5Any / respMins.length) * 100) : null,
      botFirst,
    };
    // 5. ESTAGNADAS (faxina mensal, p.191): oportunidade em etapa ATIVA de
    //    venda parada há 14+ dias sem mudar de etapa — candidata a reativar,
    //    reciclar pra nutrição ou desqualificar. Independe da janela do topo.
    const STALL_KINDS = new Set(["qualificacao", "call", "proposta", "followup"]);
    const stalledLeads = leads
      .filter((l) => STALL_KINDS.has(kindOf(product, l.stage)) && l.stageSince && (nowMs - new Date(l.stageSince).getTime()) / DAY > 14)
      .map((l) => ({ id: l.id, name: l.name || l.nome || l.id, stage: l.stage, days: Math.floor((nowMs - new Date(l.stageSince).getTime()) / DAY) }))
      .sort((a, b) => b.days - a.days);
    team.stalled = { count: stalledLeads.length, items: stalledLeads.slice(0, 20) };
    // Metas do MÊS por etapa do funil (a cadeia derivada da meta da empresa,
    // deriveGoalsFromPace) — o "atual vs meta" do Funil do período na Visão
    // geral. A tela reescala pros dias úteis da janela (base 21,75/mês).
    team.monthTargets = derivedChain ? {
      leads: derivedChain.leads ?? null,
      contacts: derivedChain.contacts ?? null,
      callsBooked: derivedChain.callsBooked ?? null,
      callsShown: derivedChain.callsShown ?? null,
      won: derivedChain.won ?? null,
      revenue: derivedChain.target ?? null,
      wonSource: derivedChain.wonSource || "",  // company = meta de contratos digitada
      blockedBy: derivedChain.blockedBy || null,
    } : null;

    // Placar da COLETA de indicação, por pessoa e de qualquer papel (CS, SDR,
    // closer, social): quem colheu, o que virou reunião feita, o que fechou e
    // quanto isso rendeu em prêmio na janela. Fica num bloco próprio em vez de
    // dentro dos cards de papel porque a coleta não é atribuição de vaga: quem
    // trouxe o nome leva, seja quem for.
    const referrals = {
      rates: REFERRAL_RATES,
      people: [...refsBy.entries()]
        .map(([uid, r]) => ({ user: uid, name: nameOf(uid), ...r }))
        .sort((a, b) => b.value - a.value || b.collected - a.collected),
      team: teamReferrals,
    };

    // BÔNUS DE TIME (a parcela coletiva do plano): as duas condições do mês em
    // que `until` cai. A meta é a MESMA faixa "Meta do mês" da Visão geral
    // (computeWindowGoal), e o churn é a régua única do metrics-core. Só o
    // ESTADO vai no placar, nunca o valor: salário é dado privado da tela de
    // Remuneração, que é admin-only.
    team.teamBonus = await teamBonusStatus(repo, product, until, { customers: allCustomers, compDocs: compPlansAll, now: now() })
      .catch(() => null);

    // ELEGIBILIDADE A SUBIR DE NÍVEL: 3 meses fechados seguidos com 100% da
    // meta, lidos dos carimbos mensais (comp_months) — nunca recalculados aqui,
    // que é o ponto do carimbo. Só SDR e closer têm nível.
    const rule = careerRuleOf(compPlansAll);
    const stamps = await repo.listWhere("comp_months", { saas: product.id }).catch(() => []);
    const stampsBy = new Map();
    for (const st of stamps) {
      if (st.kind !== "person" || !st.uid) continue;
      if (!stampsBy.has(st.uid)) stampsBy.set(st.uid, []);
      stampsBy.get(st.uid).push(st);
    }
    const promoOf = (uid) => {
      const u = users.find((x) => x.id === uid);
      if (!u || !leveledRoleOf(u)) return null;
      const hist = Array.isArray(u.compLevelHistory) ? u.compLevelHistory : [];
      return promotionEligibility({
        stamps: stampsBy.get(uid) || [],
        level: compLevelOf(u),
        levelSince: hist.length ? hist[hist.length - 1].at : "",
        rule,
        today: until,
      });
    };
    for (const card of [...sdr, ...closer]) card.promo = promoOf(card.user);
    team.career = rule;

    return { saas: product.id, since, until, sdr, closer, cs, social, team, mentoria, referrals };
}
