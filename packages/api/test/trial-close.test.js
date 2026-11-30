// Teste grátis do Lever Price (Leo, 28/10/2026): o cliente usa 15 dias sem
// pagar e decide depois. Segue o fluxo do Ganho, mas NÃO é venda (30/11/2026):
// vale R$ 0, e a venda conta no dia em que ele converte. Sem assinatura, sem fatura, arr 0 e o
// pagamento "Não pago" até ele converter. A modalidade é um PLANO do catálogo
// (price_teste, `trial.days`), vendido pelo gate como plano de fechamento
// "teste"; uma venda já lançada paga que vira teste perde a assinatura e as
// faturas que não eram dinheiro real.

import test from "node:test";
import assert from "node:assert/strict";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { CLOSED_PLAN_DAYS, isTrialPlan, trialEndsAt, TRIAL_PLAN } from "../src/shared/plan-cycles.js";
import { closedSubscriptionSpec } from "../src/billing/billing.js";
import { dealCatalogFromPlans, ensureAdsTrialPlan, ensurePlansCatalog, ensurePriceTrialPlan, plansToCatalog, slimPlan } from "../src/billing/plan-catalog.js";
import { convertWonLead, syncWonLeadDeal, isTrialDeal } from "../src/crm/won-lead.js";
import { ADS_TRIAL_KEY, TRIAL_KEY } from "../src/proposals/proposal-catalog.js";
import { callResultOf, isSoldLead, isWonLead, referralCredit, winsIn } from "../src/metrics/metrics-core.js";

const { ensureProposalCatalog, migrateCatalogPricing } = await import("../src/platform/migrations.js");
const capi = { sendPurchase: async () => {} };

async function seededRepo() {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [{ stage: "Novo lead", conv: 1 }, { stage: "Ganho", kind: "ganho" }] });
  await repo.create("proposal_templates", { id: "pt_leverads", saas: "leverads", status: "draft", calc: {}, slides: [] });
  await ensureProposalCatalog(repo);
  await migrateCatalogPricing(repo);
  await ensurePlansCatalog(repo);
  return repo;
}

test("régua: 'teste' é plano de fechamento sem ciclo (spec null), 15 dias, fim contado da venda", () => {
  assert.equal(isTrialPlan(TRIAL_PLAN), true);
  assert.equal(isTrialPlan("anual"), false);
  assert.equal(CLOSED_PLAN_DAYS.teste, 15);
  assert.equal(closedSubscriptionSpec({ planClosed: "teste", amount: 0, paymentMethod: "" }), null);
  assert.equal(closedSubscriptionSpec({ planClosed: "teste", amount: 9564, paymentMethod: "cartao12x" }), null, "teste nunca vira assinatura, mesmo com valor digitado");
  assert.equal(trialEndsAt("2026-10-28T18:02:43.206Z", "teste"), "2026-11-12T18:02:43.206Z");
  assert.equal(trialEndsAt("2026-10-28T18:02:43.206Z", "anual"), "");
});

test("catálogo: o plano de teste nasce do Essencial uma vez, sai no gate com R$ 0/plano 'teste' e fica fora do deck", async () => {
  const repo = await seededRepo();
  assert.equal(await ensurePriceTrialPlan(repo), 1);
  assert.equal(await ensurePriceTrialPlan(repo), 0, "idempotente");
  const plan = await repo.get("plans", "plan_leverads_price_teste");
  assert.equal(plan.code, TRIAL_KEY);
  assert.equal(plan.name, "Lever Price · Teste grátis");
  assert.equal(plan.product, "leverprice");
  assert.equal(plan.access.product, "leverprice");
  assert.deepEqual(plan.trial, { days: 15 });
  assert.deepEqual(plan.limits, (await repo.get("plans", "plan_leverads_price_essencial")).limits, "mesmos limites do Essencial");
  assert.deepEqual(plan.prices, {});
  assert.deepEqual(slimPlan(plan).trial, { days: 15 });
  const plans = await repo.list("plans");
  const row = dealCatalogFromPlans(plans).find((r) => r.id === TRIAL_KEY);
  assert.deepEqual(row, { id: TRIAL_KEY, label: "Lever Price · Teste grátis", group: "Lever Price", trial: 15, prices: [{ plan: "teste", label: "Teste grátis · 15 dias", value: 0 }] });
  // Projeção pros templates de proposta: o teste não vira produto do deck.
  const cat = plansToCatalog(plans, null, (await repo.get("proposal_templates", "pt_leverads")).calc.catalog);
  assert.equal(TRIAL_KEY in cat.products, false);
  assert.ok("price_essencial" in cat.products);
});

test("ganho em teste grátis: cliente nasce sem assinatura nem fatura, arr 0, 'Não pago' e com o fim do teste", async () => {
  const repo = await seededRepo();
  await ensurePriceTrialPlan(repo);
  const lead = await repo.create("leads", {
    id: "l1", saas: "leverads", name: "Rodrigo", company: "Roma", stage: "Ganho",
    dealProduct: TRIAL_KEY, planClosed: "teste", amount: 0, paymentMethod: "cartao12x", closer: "leonardo",
  });
  assert.equal(isTrialDeal(lead), true);
  const customer = await convertWonLead(repo, lead, { metaCapi: capi });
  const saved = await repo.get("customers", customer.id);
  assert.equal(saved.plan, "Lever Price · Teste grátis · 15 dias");
  assert.equal(saved.planCode, TRIAL_KEY);
  assert.equal(saved.arr, 0);
  assert.equal(saved.paymentStatus, "unpaid");
  assert.equal(saved.trialEndsAt, trialEndsAt(saved.startedAt, "teste"));
  assert.deepEqual(await repo.list("subscriptions"), []);
  assert.deepEqual(await repo.list("invoices"), []);
});

test("venda lançada paga que vira teste: assinatura cancelada, faturas presumidas/abertas somem, arr 0, 'Não pago'", async () => {
  const repo = await seededRepo();
  await ensurePriceTrialPlan(repo);
  const lead0 = await repo.create("leads", {
    id: "l1", saas: "leverads", name: "Rodrigo", company: "Roma", stage: "Ganho",
    dealProduct: "price_essencial", planClosed: "anual", amount: 5964, paymentMethod: "cartao12x", closer: "leonardo",
  });
  const customer = await convertWonLead(repo, lead0, { metaCapi: capi });
  const [sub] = await repo.list("subscriptions");
  assert.equal(sub.status, "active");
  // Pró-rata aberta de uma troca de plano no meio + a inicial presumida.
  await repo.create("invoices", { customer: customer.id, saas: "leverads", subscription: sub.id, kind: "prorata", amount: 3590, status: "open", dueDate: "2026-10-28" });
  // Fatura com pagamento REAL do MP é fato: fica.
  await repo.create("invoices", { customer: customer.id, saas: "leverads", subscription: sub.id, kind: "renewal", amount: 100, status: "paid", mpPaymentId: "mp1", paidAt: "2026-10-01", dueDate: "2026-10-01", paidProof: { kind: "mp" } });
  assert.equal((await repo.list("invoices")).length, 3);
  assert.equal((await repo.get("customers", customer.id)).arr, 5964);

  const lead = await repo.update("leads", lead0.id, { dealProduct: TRIAL_KEY, planClosed: "teste", amount: 0 });
  await syncWonLeadDeal(repo, lead);
  const saved = await repo.get("customers", customer.id);
  assert.equal(saved.arr, 0);
  assert.equal(saved.paymentStatus, "unpaid");
  assert.equal(saved.planCode, TRIAL_KEY);
  assert.equal(saved.plan, "Lever Price · Teste grátis · 15 dias");
  assert.ok(saved.trialEndsAt);
  assert.equal((await repo.get("subscriptions", sub.id)).status, "canceled");
  const left = await repo.list("invoices");
  assert.deepEqual(left.map((i) => i.mpPaymentId), ["mp1"], "só a fatura com dinheiro real do MP fica");

  // Converteu depois do teste: reeditar pro plano pago volta a ser venda normal.
  const paid = await repo.update("leads", lead.id, { dealProduct: "price_essencial", planClosed: "anual", amount: 7164 });
  await syncWonLeadDeal(repo, paid);
  const after = await repo.get("customers", customer.id);
  assert.equal(after.arr, 7164);
  assert.equal(after.trialEndsAt, "", "deixou de ser teste");
  assert.equal((await repo.list("subscriptions")).filter((s) => s.status !== "canceled").length, 1);
});

test("catálogo: o teste grátis do LeverAds nasce do Ads Essencial uma vez, libera o LeverAds e fica fora do deck", async () => {
  const repo = await seededRepo();
  assert.equal(await ensureAdsTrialPlan(repo), 1);
  assert.equal(await ensureAdsTrialPlan(repo), 0, "idempotente");
  const base = await repo.get("plans", "plan_leverads_ads_essencial");
  const plan = await repo.get("plans", "plan_leverads_ads_teste");
  assert.equal(plan.code, ADS_TRIAL_KEY);
  assert.equal(plan.name, "LeverAds · Teste grátis");
  assert.equal(plan.product, "leverads");
  assert.equal(plan.access.product, "leverads");
  assert.deepEqual(plan.trial, { days: 15 });
  assert.deepEqual(plan.prices, {});
  assert.deepEqual(plan.limits, base.limits, "mesmos limites do Essencial");
  const plans = await repo.list("plans");
  const row = dealCatalogFromPlans(plans).find((r) => r.id === ADS_TRIAL_KEY);
  assert.deepEqual([row.trial, row.prices], [15, [{ plan: "teste", label: "Teste grátis · 15 dias", value: 0 }]]);
  const cat = plansToCatalog(plans, null, (await repo.get("proposal_templates", "pt_leverads")).calc.catalog);
  assert.equal(ADS_TRIAL_KEY in cat.products, false);
  // plano que o time arquivou não volta
  await repo.update("plans", plan.id, { status: "archived" });
  assert.equal(await ensureAdsTrialPlan(repo), 0);
  assert.equal((await repo.get("plans", plan.id)).status, "archived");
});

test("teste grátis é ganho para o fluxo, mas não é venda: fora do winsIn, a call conta como realizada e a indicação só como reunião", async () => {
  const repo = await seededRepo();
  const product = await repo.get("products", "leverads");
  const base = { saas: "leverads", stage: "Ganho", customerId: "c1", wonAt: "2026-11-20T12:00:00.000Z", callAt: "2026-11-20T10:00", referredByCustomer: "c9", referralCollectedBy: "ana" };
  const trial = { ...base, id: "t", planClosed: "teste", dealProduct: ADS_TRIAL_KEY, amount: 0 };
  const paid = { ...base, id: "p", planClosed: "anual", dealProduct: "ads_essencial", amount: 7188 };
  // um item pago no meio é venda; só itens de teste, não
  const misto = { ...base, id: "m", planClosed: "teste", amount: 7188, dealItems: [{ product: TRIAL_KEY, planClosed: "teste", amount: 0 }, { product: "ads_essencial", planClosed: "anual", amount: 7188 }] };
  const doisTestes = { ...base, id: "d", planClosed: "teste", amount: 0, dealItems: [{ product: TRIAL_KEY, planClosed: "teste" }, { product: ADS_TRIAL_KEY, planClosed: "teste" }] };
  assert.equal(isWonLead(product, trial), true);
  assert.equal(isSoldLead(product, trial), false);
  assert.deepEqual([...winsIn(product, [trial, paid, misto, doisTestes], () => true).keys()], ["p", "m"]);
  const semToques = () => [];
  assert.equal(callResultOf(product, trial, semToques), "shown");
  assert.equal(callResultOf(product, paid, semToques), "won");
  assert.equal(referralCredit(product, trial, semToques), "meeting");
  assert.equal(referralCredit(product, paid, semToques), "closed");
});

test("conversão: a venda é datada no dia em que virou pagante e o Purchase sai uma vez, com o valor; nada sai no começo do teste", async () => {
  const repo = await seededRepo();
  await ensureAdsTrialPlan(repo);
  const product = await repo.get("products", "leverads");
  const sent = [];
  const metaCapi = { sendPurchase: async (e) => { sent.push([e.eventId, e.value]); } };
  const lead0 = await repo.create("leads", {
    id: "l1", saas: "leverads", name: "Rodrigo", company: "Roma", stage: "Ganho",
    dealProduct: ADS_TRIAL_KEY, planClosed: "teste", amount: 0, paymentMethod: "", closer: "leonardo",
  });
  const customer = await convertWonLead(repo, lead0, { metaCapi });
  assert.deepEqual(sent, []);
  // o teste começou no mês passado
  const inicio = "2026-10-05T12:00:00.000Z";
  await repo.update("leads", "l1", { wonAt: inicio });
  // reeditar ainda em teste não mexe na data nem manda nada
  await syncWonLeadDeal(repo, await repo.update("leads", "l1", { paymentMethod: "pix" }), { metaCapi });
  assert.equal((await repo.get("leads", "l1")).wonAt, inicio);
  assert.deepEqual(sent, []);

  const antes = Date.now();
  await syncWonLeadDeal(repo, await repo.update("leads", "l1", { dealProduct: "ads_essencial", planClosed: "anual", amount: 7188, paymentMethod: "pix" }), { metaCapi });
  const pago = await repo.get("leads", "l1");
  assert.ok(new Date(pago.wonAt).getTime() >= antes, "venda datada na conversão");
  assert.equal(isSoldLead(product, pago), true);
  assert.deepEqual(sent, [["won:l1", 7188]]);
  const [sub] = (await repo.list("subscriptions")).filter((x) => x.customer === customer.id && x.status !== "canceled");
  assert.ok(sub, "a assinatura nasce na conversão");

  // reeditar a venda já convertida não muda a data nem repete o Purchase
  await syncWonLeadDeal(repo, await repo.update("leads", "l1", { amount: 6990 }), { metaCapi });
  assert.equal((await repo.get("leads", "l1")).wonAt, pago.wonAt);
  assert.equal(sent.length, 1);
});

test("teste de antes desta regra (já mandou o Purchase de R$ 0) converte com a data nova e sem outro Purchase", async () => {
  const repo = await seededRepo();
  const sent = [];
  await repo.create("customers", { id: "c1", saas: "leverads", name: "Roma", leadId: "l1", startedAt: "2026-11-05T12:00:00.000Z", trialEndsAt: "2026-11-20T12:00:00.000Z" });
  const lead = await repo.create("leads", {
    id: "l1", saas: "leverads", name: "Rodrigo", stage: "Ganho", customerId: "c1", wonAt: "2026-11-05T12:00:00.000Z",
    dealProduct: "price_essencial", planClosed: "anual", amount: 7164, paymentMethod: "pix",
  });
  await syncWonLeadDeal(repo, lead, { metaCapi: { sendPurchase: async (e) => { sent.push(e); } } });
  assert.notEqual((await repo.get("leads", "l1")).wonAt, "2026-11-05T12:00:00.000Z");
  assert.deepEqual(sent, []);
});
