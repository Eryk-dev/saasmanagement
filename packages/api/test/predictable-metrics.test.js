// Réguas do Receita Previsível no metrics-core: classes de lead (Semente/Rede/
// Alvo), caixa em 3 baldes e o firstAt do contactAttribution (SLA de 1º toque).
// Invariante central: a soma das classes/baldes fecha com o total — nenhuma
// tela pode mostrar um recorte que não some no tile ao lado.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  leadClassOf, LEAD_CLASSES, classCounts, cashBucketsIn, cashCollectedIn,
  contactAttribution, dayKey, callOutcome, callWitness, callCohortIn, witnessVerdict,
} from "../src/metrics/metrics-core.js";

const inWin = (iso) => !!iso && dayKey(iso) >= "2026-08-01" && dayKey(iso) <= "2026-08-31";

test("leadClassOf: indicação vira Semente, outbound vira Alvo, o resto é Rede", () => {
  assert.equal(leadClassOf({ source: "Indicação" }), "semente");
  assert.equal(leadClassOf({ utm: { source: "indicacao-cliente" } }), "semente");
  assert.equal(leadClassOf({ source: "Outbound · radar ML" }), "alvo");
  assert.equal(leadClassOf({ utm: { medium: "outbound" } }), "alvo");
  assert.equal(leadClassOf({ outbound: true }), "alvo");
  assert.equal(leadClassOf({ source: "Form · Diagnóstico LeverAds", utm: { source: "meta", medium: "paid" } }), "rede");
  assert.equal(leadClassOf({}), "rede");
  // Indicação vence mesmo se o lead também tiver marca de outbound (a régua
  // isReferralLead decide primeiro — semente é a classe mais valiosa).
  assert.equal(leadClassOf({ source: "Indicação", outbound: true }), "semente");
});

test("classCounts: soma das classes fecha com o total de leads e de ganhos", () => {
  const leads = [
    { id: "a", source: "Indicação", createdAt: "2026-08-02T12:00:00Z", amount: 5000 },
    { id: "b", source: "Form · Diagnóstico", utm: { medium: "paid" }, createdAt: "2026-08-03T12:00:00Z", amount: 7000 },
    { id: "c", source: "Outbound · radar", createdAt: "2026-08-04T12:00:00Z", amount: 12000 },
    { id: "d", utm: { medium: "paid" }, createdAt: "2026-07-10T12:00:00Z", amount: 9000 }, // fora da janela
  ];
  const winAt = new Map([["b", "2026-08-10T12:00:00Z"], ["c", "2026-08-12T12:00:00Z"]]);
  const by = classCounts(leads, inWin, winAt);
  const totalLeads = LEAD_CLASSES.reduce((a, c) => a + by[c].leads, 0);
  const totalWon = LEAD_CLASSES.reduce((a, c) => a + by[c].won, 0);
  const totalRevenue = LEAD_CLASSES.reduce((a, c) => a + by[c].revenue, 0);
  assert.equal(totalLeads, 3); // a, b, c (d entrou fora da janela)
  assert.equal(totalWon, winAt.size);
  assert.equal(totalRevenue, 19000);
  assert.deepEqual(by.semente, { leads: 1, won: 0, revenue: 0 });
  assert.deepEqual(by.rede, { leads: 1, won: 1, revenue: 7000 });
  assert.deepEqual(by.alvo, { leads: 1, won: 1, revenue: 12000 });
});

test("cashBucketsIn: novos + upsell + renovação = caixa da janela", () => {
  const customers = [
    { id: "c_novo", startedAt: "2026-08-05T12:00:00Z" },  // começou NA janela
    { id: "c_velho", startedAt: "2026-06-01T12:00:00Z" }, // base antiga
  ];
  const invoices = [
    { saas: "x", customer: "c_novo", status: "paid", paidAt: "2026-08-06T12:00:00Z", amount: 7000 },
    { saas: "x", customer: "c_velho", status: "paid", paidAt: "2026-08-10T12:00:00Z", amount: 599 },
    { saas: "x", customer: "c_velho", status: "paid", paidAt: "2026-08-11T12:00:00Z", amount: 1200, kind: "upsell" },
    { saas: "x", customer: "c_velho", status: "open", dueDate: "2026-08-20", amount: 400 },        // não paga: fora
    { saas: "x", customer: "c_velho", status: "paid", paidAt: "2026-07-10T12:00:00Z", amount: 900 }, // fora da janela
  ];
  const b = cashBucketsIn(invoices, customers, inWin);
  assert.deepEqual(b, { novos: 7000, upsell: 1200, renovacao: 599, total: 8799 });
  // O total dos baldes é o MESMO caixa da régua oficial do mês (fatura paga).
  assert.equal(b.total, cashCollectedIn(invoices, "2026-08"));
});

// ── A testemunha da call (Leo, 03/08): transcrição decide compareceu/furou ───
const PROD = {
  funnel: [
    { stage: "Call agendada", kind: "call" },
    { stage: "Follow-up", kind: "followup" },
    { stage: "No show", kind: "contato" },
    { stage: "Desqualificado", kind: "desqualificado" },
    { stage: "Ganho", kind: "ganho" },
  ],
};
// `compareceu` (10/12): a presença que o resumo novo diz em separado da temperatura; sem ele é o resumo de antes da marca.
const sum = (at, temperatura, kind = "call", compareceu = undefined) =>
  ({ at, type: "system", meta: { event: "call_summary", kind, summary: { temperatura, ...(compareceu === undefined ? {} : { compareceu }) } } });

test("callOutcome: testemunha FRIA de antes da marca vira no-show mesmo com card desqualificado por outro motivo", () => {
  const l = { id: "a", stage: "Desqualificado", lostReason: "sem_fit", callAt: "2026-07-17T14:00:00-03:00" };
  const acts = { a: [sum("2026-07-17T17:57:00-03:00", "frio")] };
  const r = callOutcome(PROD, [l], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 0, noShow: 1, pending: 0, won: 0, sold: 0 }); // sem a testemunha contaria shown
});

test("callOutcome: frio com `compareceu` é call realizada (o cliente veio e não se interessou), mesmo com o card parado", () => {
  // Leo, 10/12: "às vezes o cliente não tem interesse e compareceu". Antes frio era sempre furo.
  const parado = { id: "p", stage: "Call agendada", callAt: "2026-07-17T14:00:00-03:00" };
  const desq = { id: "d", stage: "Desqualificado", lostReason: "outro", callAt: "2026-07-17T15:00:00-03:00" };
  const acts = { p: [sum("2026-07-17T17:57:00-03:00", "frio", "call", true)], d: [sum("2026-07-17T18:10:00-03:00", "frio", "call", true)] };
  const r = callOutcome(PROD, [parado, desq], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 2, noShow: 0, pending: 0, won: 0, sold: 0 });
});

test("callOutcome: `compareceu` falso é furo mesmo com o card desqualificado por outro motivo ou avançado", () => {
  // "Desqualificado: outro" depois da sala vazia era contado como realizada pelo card.
  const desq = { id: "d", stage: "Desqualificado", lostReason: "outro", callAt: "2026-07-17T15:00:00-03:00" };
  const fu = { id: "f", stage: "Follow-up", callAt: "2026-07-18T15:00:00-03:00" };
  const acts = { d: [sum("2026-07-17T18:10:00-03:00", "frio", "call", false)], f: [sum("2026-07-18T18:10:00-03:00", "frio", "call", false)] };
  const r = callOutcome(PROD, [desq, fu], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 0, noShow: 2, pending: 0, won: 0, sold: 0 });
  assert.equal(witnessVerdict(callWitness(acts.d)), "noShow");
  assert.equal(witnessVerdict({ temperatura: "frio", compareceu: true }), "shown");
  assert.equal(witnessVerdict({ temperatura: "", compareceu: null }), null);
});

test("callOutcome: a call de HOJE ainda vai acontecer; só a de ontem que não virou nada é furo", () => {
  // Leo, 10/12: com `>` a call marcada para as 13h já era falta às 10h da manhã.
  const hoje = { id: "h", stage: "Call agendada", callAt: "2026-08-03T13:00:00-03:00" };
  const ontem = { id: "o", stage: "Call agendada", callAt: "2026-08-02T13:00:00-03:00" };
  const furoHoje = { id: "n", stage: "No show", callAt: "2026-08-03T09:00:00-03:00" };
  const feitaHoje = { id: "q", stage: "Call agendada", callAt: "2026-08-03T09:30:00-03:00" };
  const acts = { q: [sum("2026-08-03T10:20:00-03:00", "morno", "call", true)] };
  const r = callOutcome(PROD, [hoje, ontem, furoHoje, feitaHoje], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 1, noShow: 2, pending: 1, won: 0, sold: 0 });
});

test("callOutcome: testemunha MORNA vira realizada mesmo com card parado em call vencida", () => {
  const l = { id: "b", stage: "Call agendada", callAt: "2026-07-23T09:00:00-03:00" };
  const acts = { b: [sum("2026-07-23T13:12:00-03:00", "morno")] };
  const r = callOutcome(PROD, [l], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 1, noShow: 0, pending: 0, won: 0, sold: 0 }); // sem a testemunha contaria no-show
});

test("callOutcome: GANHO vence a testemunha; sem testemunha vale o card (futuro = a realizar)", () => {
  const won = { id: "w", stage: "Ganho", customerId: "cu_1", callAt: "2026-07-16T10:00:00-03:00" };
  const future = { id: "f", stage: "Call agendada", callAt: "2026-08-10T10:00:00-03:00" };
  const acts = { w: [sum("2026-07-16T13:00:00-03:00", "frio")] }; // ruído: quem fechou apareceu
  const r = callOutcome(PROD, [won, future], (id) => acts[id] || [], "2026-08-03");
  assert.deepEqual(r, { shown: 1, noShow: 0, pending: 1, won: 1, sold: 1 });
});

test("callWitness: pega o resumo de call mais recente e ignora o de integração", () => {
  const acts = [
    sum("2026-07-10T10:00:00Z", "frio"),
    sum("2026-07-20T10:00:00Z", "morno"),
    sum("2026-07-25T10:00:00Z", "quente", "integracao"), // outra conversa, fora
  ];
  assert.equal(callWitness(acts)?.temperatura, "morno");
  assert.equal(callWitness([]), null);
});

test("callOutcome: testemunha de OUTRA janela não fala — remarcada pro mês seguinte fica 'a realizar'", () => {
  // Call feita em julho (resumo morno), remarcada pra 10/08. Na janela de
  // AGOSTO o resumo de julho não vale: a call nova ainda não aconteceu.
  const inAug = (iso) => !!iso && dayKey(iso) >= "2026-08-01" && dayKey(iso) <= "2026-08-31";
  const l = { id: "r", stage: "Call agendada", callAt: "2026-08-10T08:00:00-03:00" };
  const acts = { r: [sum("2026-07-20T12:55:00-03:00", "morno")] };
  const r = callOutcome(PROD, [l], (id) => acts[id] || [], "2026-08-03", inAug);
  assert.deepEqual(r, { shown: 0, noShow: 0, pending: 1, won: 0, sold: 0 }); // não conta como realizada nesta janela
});

test("callCohortIn: call transcrita entra na safra mesmo com callAt remarcado ou limpo", () => {
  const inWin = (iso) => !!iso && dayKey(iso) >= "2026-07-05" && dayKey(iso) <= "2026-08-03";
  const leads = [
    { id: "x", callAt: "2026-07-20T10:00:00-03:00" },              // na janela pelo callAt
    { id: "y", callAt: "" },                                        // callAt LIMPO, call transcrita 28/07
    { id: "z", callAt: "2026-08-10T08:00:00-03:00" },               // REMARCADA pro futuro, call transcrita 20/07
    { id: "k", callAt: "" },                                        // só resumo de integração: fora
    { id: "n", callAt: "" },                                        // nada: fora
  ];
  const acts = {
    y: [sum("2026-07-28T13:09:00-03:00", "quente")],
    z: [sum("2026-07-20T12:55:00-03:00", "morno")],
    k: [sum("2026-07-22T12:00:00-03:00", "quente", "integracao")],
  };
  const ids = callCohortIn(leads, (id) => acts[id] || [], inWin).map((l) => l.id);
  assert.deepEqual(ids.sort(), ["x", "y", "z"]);
});

test("contactAttribution devolve firstAt (base do SLA de 1º toque)", () => {
  const leads = [{ id: "l1", createdAt: "2026-08-03T12:00:00Z" }];
  const acts = {
    l1: [
      { type: "whatsapp", at: "2026-08-03T12:04:00Z", author: "sdr" },
      { type: "call", at: "2026-08-03T13:00:00Z", author: "sdr" },
    ],
  };
  const { firstAt, leadIds } = contactAttribution({
    leads, actsOf: (id) => acts[id] || [], waMessages: [], saas: "x", inWin,
    humanIds: new Set(["sdr"]),
  });
  assert.ok(leadIds.has("l1"));
  assert.equal(firstAt.get("l1"), "2026-08-03T12:04:00Z"); // o PRIMEIRO toque humano
});
