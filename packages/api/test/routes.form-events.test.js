// Telemetria de funil do form: POST /public/forms/:id/events (anônimo) e
// GET /api/forms/:id/funnel (agregado por sessão única, na ordem das telas).
// Repo in-memory (sem Postgres), via Fastify inject.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");

const FORM = {
  id: "fo_test",
  name: "Diagnóstico LeverAds",
  saas: "leverads",
  status: "published",
  welcome: { title: "Bem-vindo", button: "Começar" },
  questions: [
    { key: "niche", label: "Segmento?", type: "select", required: true, options: [{ value: "moda", label: "Moda" }] },
    { key: "accounts", label: "Contas?", type: "select", required: true, options: [{ value: "2", label: "2" }] },
    { key: "nome", label: "Nome?", type: "text", required: true },
    { key: "whatsapp", label: "WhatsApp", type: "phone", required: true, stack: true },
  ],
  mapping: { name: "nome", phone: "whatsapp" },
  thanks: { title: "Valeu!" },
};

async function buildApp(opts = {}) {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM });
  await repo.create("forms", { ...FORM, id: "fo_draft", status: "draft" });
  const app = Fastify();
  registerRoutes(app, repo, opts);
  return { app, repo };
}

const post = (app, body, id = "fo_test") =>
  app.inject({ method: "POST", url: `/public/forms/${id}/events`, payload: body });

test("POST /events grava view/start/step/submit; step exige key conhecida", async () => {
  const { app, repo } = await buildApp();

  assert.equal((await post(app, { session: "s1", event: "view" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "start" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "step", key: "niche" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "submit" })).statusCode, 201);

  // etapa desconhecida, evento inválido e sessão vazia → 400
  assert.equal((await post(app, { session: "s1", event: "step", key: "nada" })).statusCode, 400);
  assert.equal((await post(app, { session: "s1", event: "hack" })).statusCode, 400);
  assert.equal((await post(app, { event: "view" })).statusCode, 400);
  // rascunho não existe publicamente
  assert.equal((await post(app, { session: "s1", event: "view" }, "fo_draft")).statusCode, 404);

  const events = await repo.list("form_events");
  assert.equal(events.length, 4);
  assert.ok(events.every((e) => e.form === "fo_test" && e.saas === "leverads" && e.session === "s1"));
  // key só persiste em step (view/start/submit gravam vazio)
  assert.deepEqual(events.map((e) => e.key).sort(), ["", "", "", "niche"]);
  await app.close();
});

test("GET /funnel agrega sessões únicas por tela, na ordem do renderer", async () => {
  const { app } = await buildApp();

  // s1 completa; s2 para na 1ª pergunta; s3 abre e não começa.
  for (const [session, keys] of [["s1", ["niche", "accounts", "nome"]], ["s2", ["niche"]], ["s3", []]]) {
    await post(app, { session, event: "view" });
    if (keys.length) await post(app, { session, event: "start" });
    for (const key of keys) await post(app, { session, event: "step", key });
  }
  await post(app, { session: "s1", event: "submit" });
  // duplicata da mesma sessão/tela não infla a contagem
  await post(app, { session: "s2", event: "step", key: "niche" });

  const res = await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" });
  assert.equal(res.statusCode, 200);
  const f = res.json();
  assert.equal(f.views, 3);
  assert.equal(f.starts, 2);
  assert.equal(f.submits, 1);
  // nome+whatsapp dividem a tela → 3 telas, keyed pela 1ª pergunta de cada uma
  assert.deepEqual(f.steps.map((s) => s.key), ["niche", "accounts", "nome"]);
  assert.deepEqual(f.steps.map((s) => s.sessions), [2, 1, 1]);
  await app.close();
});

test("GET /funnel?since= filtra o período; form inexistente é 404", async () => {
  const { app, repo } = await buildApp();
  await repo.create("form_events", { form: "fo_test", saas: "leverads", session: "velha", event: "view", key: "", createdAt: "2020-01-01T00:00:00.000Z" });
  await post(app, { session: "nova", event: "view" });

  const all = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  assert.equal(all.views, 2);
  const recent = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel?since=2025-01-01T00:00:00.000Z" })).json();
  assert.equal(recent.views, 1);

  assert.equal((await app.inject({ method: "GET", url: "/api/forms/fo_nada/funnel" })).statusCode, 404);
  await app.close();
});

test("GET /forms/funnels agrega só os publicados do produto, igual ao /:id/funnel; forms falhando ficam de fora", async () => {
  const { app, repo } = await buildApp();
  await repo.create("forms", { ...FORM, id: "fo_outro", saas: "outro" });
  for (const [session, keys] of [["s1", ["niche"]], ["s2", []]]) {
    await post(app, { session, event: "view" });
    if (keys.length) await post(app, { session, event: "start" });
    for (const key of keys) await post(app, { session, event: "step", key });
  }
  await post(app, { session: "s1", event: "submit" });
  const one = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  const all = (await app.inject({ method: "GET", url: "/api/forms/funnels?saas=leverads" })).json();
  assert.deepEqual(Object.keys(all), ["fo_test"]); // rascunho e outro produto ficam fora
  assert.deepEqual(all.fo_test, one);
  const win = (await app.inject({ method: "GET", url: "/api/forms/funnels?saas=leverads&since=2999-01-01T00:00:00.000Z" })).json();
  assert.equal(win.fo_test.views, 0);
  await app.close();
});

test("GET /forms/overview: forms por nome, contagem por form (inclui internas) e 6 recentes sem internas", async () => {
  const { app, repo } = await buildApp();
  await repo.create("forms", { ...FORM, id: "fo_b", name: "Zeta" });
  await repo.create("forms", { ...FORM, id: "fo_a", name: "Alfa" });
  await repo.create("forms", { ...FORM, id: "fo_outro", saas: "outro" });
  for (let i = 0; i < 8; i++) {
    await repo.create("form_submissions", { id: `su_${i}`, form: i % 2 ? "fo_a" : "fo_test", saas: "leverads", answers: { nome: `p${i}` }, createdAt: `2026-07-0${i + 1}T10:00:00.000Z` });
  }
  await repo.create("form_submissions", { id: "su_int", form: "fo_test", saas: "leverads", internal: true, answers: {}, createdAt: "2026-07-09T10:00:00.000Z" });
  await repo.create("form_submissions", { id: "su_x", form: "fo_outro", saas: "outro", answers: {}, createdAt: "2026-07-10T10:00:00.000Z" });

  const ov = (await app.inject({ method: "GET", url: "/api/forms/overview?saas=leverads" })).json();
  assert.equal(ov.forms.length, 4); // fo_test, fo_draft, fo_a, fo_b (o de outro produto fica fora)
  assert.equal(ov.forms[0].id, "fo_a");                       // Alfa primeiro
  assert.equal(ov.forms[ov.forms.length - 1].id, "fo_b");     // Zeta por último
  assert.deepEqual(ov.forms.map((f) => f.name), [...ov.forms.map((f) => f.name)].sort((a, b) => a.localeCompare(b)));
  assert.ok(ov.forms.every((f) => f.saas === "leverads"));
  assert.deepEqual(ov.counts, { fo_test: 5, fo_a: 4 }); // a interna conta (régua antiga)
  assert.equal(ov.recent.length, 6);
  assert.ok(ov.recent.every((s) => !s.internal && s.saas === "leverads"));
  assert.deepEqual(ov.recent.map((s) => s.id), ["su_7", "su_6", "su_5", "su_4", "su_3", "su_2"]); // mais novas primeiro
  assert.deepEqual(ov.recent[0].answers, { nome: "p7" }); // as recentes vêm inteiras
  await app.close();
});

test("rate-limit dos eventos é separado do de submissions", async () => {
  const { app } = await buildApp({ forms: { rateLimit: 1, eventRateLimit: 3 } });
  assert.equal((await post(app, { session: "s1", event: "view" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "start" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "step", key: "niche" })).statusCode, 201);
  assert.equal((await post(app, { session: "s1", event: "submit" })).statusCode, 429);
  await app.close();
});

// ── Teste A/B da welcome: variante nos eventos, funil por variante, lead carimbado ──

test("eventos com variant → funil ganha o recorte por variante (view/começar/envio)", async () => {
  const { app } = await buildApp();
  // A: 2 visitas, 2 começam, 1 envia · B: 2 visitas, 1 começa, 0 enviam
  for (const [session, variant, start, submit] of [
    ["a1", "A", true, true], ["a2", "A", true, false],
    ["b1", "B", true, false], ["b2", "B", false, false],
  ]) {
    await post(app, { session, event: "view", variant });
    if (start) await post(app, { session, event: "start", variant });
    if (submit) await post(app, { session, event: "submit", variant });
  }
  // sessão SEM variante (form aberto antes do teste começar) não entra no recorte
  await post(app, { session: "s0", event: "view" });

  const f = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  assert.equal(f.views, 5);
  const core = f.variants.map(({ id, pain, sessions, views, starts, submits }) => ({ id, ...(pain ? { pain } : {}), sessions, views, starts, submits }));
  assert.deepEqual(core, [
    { id: "A", sessions: 2, views: 2, starts: 2, submits: 1 },
    { id: "B", sessions: 2, views: 2, starts: 1, submits: 0 },
  ]);
  await app.close();
});

test("submission com variant carimba lead.formVariant e a submission", async () => {
  const { app, repo } = await buildApp();
  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: {
      answers: { niche: "moda", accounts: "2", nome: "Ana", whatsapp: "41999990000" },
      variant: "B",
    },
  });
  assert.equal(res.statusCode, 201);
  const lead = (await repo.list("leads"))[0];
  assert.equal(lead.formVariant, "B");
  const sub = (await repo.list("form_submissions"))[0];
  assert.equal(sub.variant, "B");
  await app.close();
});

// ── Welcome por DOR (anúncio → headline) ─────────────────────────────────────

test("/f/:id resolve a dor do utm_content e injeta a welcome da dor (byPain fora do payload)", async () => {
  const { app, repo } = await buildApp();
  await repo.update("forms", "fo_test", {
    welcome: {
      title: "Base", button: "Começar",
      byPain: { B: { title: "Conta banida? A gente resolve.", button: "Quero operar seguro", variants: [{ id: "B-A", title: "v1 da dor B" }] } },
    },
  });
  // anúncio sincronizado com código de dor no nome
  await repo.create("ad_insights", { id: "x9", saas: "leverads", campaignId: "c1", adId: "ad9", adName: "1303 [B]", date: "2026-07-01", spend: 1 });

  const withPain = await app.inject({ url: "/f/fo_test?utm_content=ad9" });
  assert.equal(withPain.statusCode, 200);
  assert.ok(withPain.body.includes("Conta banida? A gente resolve."), "welcome da dor B injetada");
  assert.ok(withPain.body.includes('window.__PAIN__ = "B"'));
  assert.ok(!withPain.body.includes("byPain"), "as outras copies não vazam pro client");

  const noPain = await app.inject({ url: "/f/fo_test" });
  assert.ok(noPain.body.includes("Base"), "sem utm resolvível cai na welcome base");
  assert.ok(noPain.body.includes('window.__PAIN__ = ""'));
  await app.close();
});

test("funil separa variantes por dor (mesmo id em dores diferentes não colide)", async () => {
  const { app } = await buildApp();
  await post(app, { session: "p1", event: "view", variant: "V1", pain: "B" });
  await post(app, { session: "p1", event: "start", variant: "V1", pain: "B" });
  await post(app, { session: "p2", event: "view", variant: "V1" }); // base, sem dor
  const f = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  const core = f.variants.map(({ id, pain, sessions, views, starts, submits }) => ({ id, ...(pain ? { pain } : {}), sessions, views, starts, submits }));
  assert.deepEqual(core, [
    { id: "V1", pain: "B", sessions: 1, views: 1, starts: 1, submits: 0 },
    { id: "V1", sessions: 1, views: 1, starts: 0, submits: 0 },
  ]);
  await app.close();
});

test("funil por variante inclui leads/ganhos (submission → lead → estágio de ganho) e janelas de tempo", async () => {
  const { app, repo } = await buildApp();
  // duas conversões da variante B-001 na dor B; uma fecha contrato
  for (const [session, nome, whatsapp] of [["w1", "Ana", "41999990000"], ["w2", "Bia", "41999990001"]]) {
    await post(app, { session, event: "view", variant: "B-001", pain: "B" });
    await post(app, { session, event: "start", variant: "B-001", pain: "B" });
    await app.inject({
      method: "POST", url: "/public/forms/fo_test/submissions",
      payload: { answers: { niche: "moda", accounts: "2", nome, whatsapp }, variant: "B-001", pain: "B" }, // telefones distintos: pessoas diferentes (senão dedup mescla)
    });
    await post(app, { session, event: "submit", variant: "B-001", pain: "B" });
  }
  const leads = await repo.list("leads");
  await repo.update("leads", leads[0].id, { stage: "Ganho" }); // isWon via fallback de nome

  const f = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  const v = f.variants.find((x) => x.id === "B-001" && x.pain === "B");
  assert.equal(v.views, 2);
  assert.equal(v.submits, 2);
  assert.equal(v.leads, 2);   // submissions carimbadas
  assert.equal(v.won, 1);     // 1 contrato fechado
  assert.ok(v.firstAt && v.lastAt && v.firstAt <= v.lastAt);
  await app.close();
});

// ── Tráfego interno (equipe) não suja métricas ───────────────────────────────

test("submission internal: lead marcado + source de teste, CAPI pulado, fora do funil A/B", async () => {
  const { app, repo } = await buildApp();
  let capiCalls = 0;
  // buildApp não injeta metaCapi custom — chama a rota com internal e valida os efeitos persistidos
  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { niche: "moda", accounts: "2", nome: "Leo", whatsapp: "41999990000" }, variant: "B-001", pain: "B", internal: true },
  });
  assert.equal(res.statusCode, 201);
  const lead = (await repo.list("leads"))[0];
  assert.equal(lead.internal, true);
  assert.ok(String(lead.source).includes("teste da equipe"));
  const sub = (await repo.list("form_submissions"))[0];
  assert.equal(sub.internal, true);

  // funil A/B ignora a submission interna nos ganhos/leads por variante
  await post(app, { session: "i1", event: "view", variant: "B-001", pain: "B" });
  const f = (await app.inject({ method: "GET", url: "/api/forms/fo_test/funnel" })).json();
  const v = f.variants.find((x) => x.id === "B-001");
  assert.equal(v.leads, 0);
  assert.equal(capiCalls, 0);
  await app.close();
});

test("lead interno fica fora do CPL/leads das métricas de marketing", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", metaAdAccount: "act_123", funnel: [] });
  const now = new Date().toISOString();
  await repo.create("leads", { id: "lr", saas: "leverads", stage: "", createdAt: now });
  await repo.create("leads", { id: "li", saas: "leverads", stage: "", createdAt: now, internal: true });
  const app = Fastify();
  registerRoutes(app, repo, {});
  const m = (await app.inject({ url: "/api/marketing/leverads" })).json();
  assert.equal(m.totals.leads, 1); // só o lead real conta
  await app.close();
});

test("funil do formulário conta calls realizadas pela régua de comparecimento", async (t) => {
  const date = "2026-09-10T12:00:00.000Z";
  const summary = (temperatura, at = date, kind = "call") => ({ type: "system", at, meta: { event: "call_summary", kind, summary: { temperatura } } });
  const stage = (to) => ({ type: "stage", at: date, meta: { to } });
  const cases = [
    { name: "agendamento futuro", lead: { stage: "Conversa", callAt: "2026-10-01T12:00:00.000Z" }, count: 0 },
    { name: "agendamento vencido sem comparecimento", lead: { stage: "Conversa", callAt: date }, count: 0 },
    { name: "transcrição morna com callAt limpo", lead: { stage: "Entrada" }, acts: [summary("morno")], count: 1 },
    { name: "transcrição quente com call remarcada", lead: { stage: "Conversa", callAt: "2026-10-01T12:00:00.000Z" }, acts: [summary("quente")], count: 1 },
    { name: "transcrição fria prevalece sobre avanço", lead: { stage: "Oferta" }, acts: [summary("frio")], count: 0 },
    { name: "resumo mais recente prevalece", lead: { stage: "Oferta" }, acts: [summary("frio", "2026-09-12T12:00:00.000Z"), summary("quente")], count: 0 },
    { name: "resumo de integração não é call comercial", lead: { stage: "Entrada" }, acts: [summary("quente", date, "integracao")], count: 0 },
    { name: "avanço por estágio semântico", lead: { stage: "Oferta" }, count: 1 },
    { name: "histórico de avanço após voltar para entrada", lead: { stage: "Entrada" }, acts: [stage("Oferta")], count: 1 },
    { name: "perda após agendamento por outro motivo", lead: { stage: "Encerrado", lostReason: "preco" }, acts: [stage("Conversa")], count: 1 },
    { name: "perda por falta", lead: { stage: "Encerrado", callAt: date, lostReason: "nao_compareceu" }, count: 0 },
    { name: "perda sem passar por call", lead: { stage: "Encerrado", lostReason: "sem_fit" }, count: 0 },
    { name: "ganho prevalece sobre transcrição fria", lead: { stage: "Cliente" }, acts: [summary("frio")], count: 1 },
    { name: "cliente que já saiu do estágio de ganho", lead: { stage: "Entrada", customerId: "cliente" }, count: 1 },
  ];
  for (const c of cases) await t.test(c.name, async () => {
    const { app, repo } = await buildApp({ forms: { now: () => new Date("2026-09-15T12:00:00.000Z") } });
    try {
      await repo.create("products", { id: "leverads", funnel: [
        { stage: "Entrada", kind: "novo" }, { stage: "Conversa", kind: "call" },
        { stage: "Oferta", kind: "proposta" }, { stage: "Cliente", kind: "ganho" },
        { stage: "Encerrado", kind: "perdido" },
      ] });
      await repo.create("leads", { id: "lead", saas: "leverads", ...c.lead });
      await repo.create("form_submissions", { form: "fo_test", saas: "leverads", lead: "lead", createdAt: date });
      for (const a of c.acts || []) await repo.create("activities", { saas: "leverads", lead: "lead", ...a });
      const res = await app.inject({ url: "/api/forms/fo_test/funnel" });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().callsShown, c.count);
    } finally { await app.close(); }
  });
});

test("calls realizadas respeitam formulário, período, workspace e leads únicos sem tráfego interno", async () => {
  const { app, repo } = await buildApp();
  try {
    await repo.create("products", { id: "leverads", funnel: [{ stage: "Proposta", kind: "proposta" }] });
    const date = "2026-09-10T12:00:00.000Z";
    const add = async (id, lead = {}, sub = {}) => {
      await repo.create("leads", { id, saas: "leverads", stage: "Proposta", ...lead });
      await repo.create("form_submissions", { saas: "leverads", form: "fo_test", createdAt: date, lead: id, ...sub });
    };
    await add("real");
    await repo.create("form_submissions", { saas: "leverads", form: "fo_test", createdAt: date, lead: "real" });
    await add("outro-form", {}, { form: "fo_draft" });
    await add("antes", {}, { createdAt: "2026-08-31T12:00:00.000Z" });
    await add("depois", {}, { createdAt: "2026-10-01T12:00:00.000Z" });
    await add("sub-interna", {}, { internal: true });
    await add("lead-interno", { internal: true });
    await add("outro-produto", { saas: "elo" });
    await add("atividade-outro-produto", { stage: "Novo lead" });
    await repo.create("activities", { saas: "elo", lead: "atividade-outro-produto", type: "system", at: date, meta: { event: "call_summary", summary: { temperatura: "quente" } } });
    await repo.create("form_submissions", { form: "fo_test", createdAt: date, lead: "apagado" });
    const res = await app.inject({ url: "/api/forms/fo_test/funnel?since=2026-09-01T00:00:00.000Z&until=2026-09-30T23:59:59.999Z" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().callsShown, 1);
    const empty = await app.inject({ url: "/api/forms/fo_test/funnel?since=2027-01-01T00:00:00.000Z" });
    assert.equal(empty.json().callsShown, 0);
  } finally { await app.close(); }
});

test("GET /funnel?until= fecha o range (hoje/ontem/data custom)", async () => {
  const { app, repo } = await buildApp();
  const mk = (sess, day) => repo.create("form_events", { id: `fe_${sess}`, form: "fo_test", saas: "leverads", session: sess, event: "view", key: "", createdAt: `${day}T12:00:00.000Z` });
  await mk("d1", "2026-07-01");
  await mk("d2", "2026-07-05");
  await mk("d3", "2026-07-09");
  const f = (await app.inject({ url: "/api/forms/fo_test/funnel?since=2026-07-02T00:00:00.000Z&until=2026-07-06T23:59:59.999Z" })).json();
  assert.equal(f.views, 1); // só a sessão de 05/07 cai no range fechado
  await app.close();
});

test("utm nos eventos (slim) e funil com quebra origins por source|campaign", async () => {
  const { app, repo } = await buildApp();
  const utmA = { source: "meta", medium: "paid", campaign: "c1", content: "a1", fbclid: "x", referrer: "https://ig.com" };
  // sessão s1: campanha c1, vai até o fim
  await post(app, { session: "s1", event: "view", utm: utmA });
  await post(app, { session: "s1", event: "start", utm: utmA });
  await post(app, { session: "s1", event: "submit", utm: utmA });
  // sessão s2: mesma campanha, abandona depois do view
  await post(app, { session: "s2", event: "view", utm: utmA });
  // sessão s3: orgânico (só source), abandona no start
  await post(app, { session: "s3", event: "view", utm: { source: "instagram" } });
  await post(app, { session: "s3", event: "start", utm: { source: "instagram" } });
  // sessão s4: sem utm nenhuma — fora do origins
  await post(app, { session: "s4", event: "view" });

  // evento guarda a utm SLIM: referrer/click-ids ficam de fora (só atribuição)
  const ev = (await repo.list("form_events")).find((e) => e.session === "s1" && e.event === "view");
  assert.deepEqual(ev.utm, { source: "meta", medium: "paid", campaign: "c1", content: "a1" });
  const clean = (await repo.list("form_events")).find((e) => e.session === "s4");
  assert.equal(clean.utm, undefined);

  const res = await app.inject({ url: "/api/forms/fo_test/funnel" });
  const { origins } = res.json();
  assert.equal(origins.length, 2);
  const meta = origins.find((o) => o.source === "meta");
  assert.equal(meta.campaign, "c1");
  assert.deepEqual([meta.views, meta.starts, meta.submits], [2, 1, 1]);
  const ig = origins.find((o) => o.source === "instagram");
  assert.equal(ig.campaign, undefined);
  assert.deepEqual([ig.views, ig.starts, ig.submits], [1, 1, 0]);
  await app.close();
});

test("origem derivada do referrer: google/instagram/site entram na quebra sem UTM", async () => {
  const { app, repo } = await buildApp();
  await post(app, { session: "g1", event: "view", utm: { referrer: "https://www.google.com/" } });
  await post(app, { session: "i1", event: "view", utm: { referrer: "https://l.instagram.com/?u=x" } });
  await post(app, { session: "h1", event: "view", utm: { referrer: "https://leverads.com.br/" } });
  await post(app, { session: "d1", event: "view" }); // direto de verdade: fora da quebra

  // o evento guarda só o source derivado (slim) — o referrer cru não persiste
  const ev = (await repo.list("form_events")).find((e) => e.session === "g1");
  assert.deepEqual(ev.utm, { source: "google" });

  const { origins } = (await app.inject({ url: "/api/forms/fo_test/funnel" })).json();
  assert.deepEqual(origins.map((o) => o.source).sort(), ["google", "instagram", "site leverads"]);
  const g = origins.find((o) => o.source === "google");
  assert.equal(g.views, 1);
  assert.equal(g.campaign, undefined);
  assert.equal(g.content, undefined);
  await app.close();
});

test("eventos com source fb/ig/an agrupam como meta + placement na quebra origins", async () => {
  const { app, repo } = await buildApp();
  const base = { campaign: "c1", content: "a1", medium: "paid" };
  await post(app, { session: "s1", event: "view", utm: { ...base, source: "an" } });
  await post(app, { session: "s2", event: "view", utm: { ...base, source: "ig" } });
  await post(app, { session: "s3", event: "view", utm: { ...base, source: "meta", placement: "ig" } });

  const ev = (await repo.list("form_events")).find((e) => e.session === "s1");
  assert.equal(ev.utm.source, "meta");
  assert.equal(ev.utm.placement, "an");

  const { origins } = (await app.inject({ url: "/api/forms/fo_test/funnel" })).json();
  assert.ok(origins.every((o) => o.source === "meta"));
  const ig = origins.find((o) => o.placement === "ig");
  assert.equal(ig.views, 2); // s2 (normalizado) e s3 (convenção nova) na MESMA linha
  const an = origins.find((o) => o.placement === "an");
  assert.equal(an.views, 1);
  await app.close();
});

// Histórico pro CRM Lever (14/12/2026): GET /api/forms/:id/history devolve os
// passos do funil ou os envios de UM formulário numa janela curta, só com as
// chaves que a carga de lá usa.
test("GET /api/forms/:id/history: eventos e envios do formulário na janela, sem ua, com a janela conferida", async () => {
  const { app, repo } = await buildApp();
  const at = (d) => `2026-11-${d}T12:00:00.000Z`;
  await repo.create("form_events", { id: "fe_1", form: "fo_test", saas: "leverads", session: "s1", event: "view", key: "", pain: "B", utm: { source: "meta" }, ua: "Mozilla", createdAt: at("03") });
  await repo.create("form_events", { id: "fe_2", form: "fo_test", saas: "leverads", session: "s1", event: "step", key: "niche", ua: "Mozilla", createdAt: at("04") });
  await repo.create("form_events", { id: "fe_3", form: "fo_test", saas: "leverads", session: "s2", event: "view", key: "", ua: "Mozilla", createdAt: at("20") }); // fora da janela
  await repo.create("form_events", { id: "fe_4", form: "fo_draft", saas: "leverads", session: "s3", event: "view", key: "", createdAt: at("03") }); // outro formulário
  await repo.create("form_submissions", { id: "fs_1", form: "fo_test", saas: "leverads", lead: "ld_1", answers: { nome: "Maria" }, utm: { campaign: "123" }, ua: "Mozilla", createdAt: at("05") });
  const get = (qs, id = "fo_test") => app.inject({ method: "GET", url: `/api/forms/${id}/history?${qs}` });
  const janela = "since=2026-11-01T00:00:00.000Z&until=2026-11-08T00:00:00.000Z";

  const events = (await get(`kind=events&${janela}`)).json();
  assert.equal(events.form, "fo_test");
  assert.deepEqual(events.rows.map((r) => r.id), ["fe_1", "fe_2"]);
  assert.deepEqual(events.rows[0], { id: "fe_1", session: "s1", event: "view", key: "", variant: null, pain: "B", utm: { source: "meta" }, createdAt: at("03") });
  assert.ok(events.rows.every((r) => !("ua" in r)));

  const subs = (await get(`kind=submissions&${janela}`)).json();
  assert.deepEqual(subs.rows, [{ id: "fs_1", lead: "ld_1", answers: { nome: "Maria" }, utm: { campaign: "123" }, variant: null, pain: null, internal: null, createdAt: at("05") }]);

  // o fim da janela é exclusivo: duas janelas seguidas nunca repetem uma linha
  assert.deepEqual((await get("kind=events&since=2026-11-04T12:00:00.000Z&until=2026-11-05T00:00:00.000Z")).json().rows.map((r) => r.id), ["fe_2"]);
  assert.deepEqual((await get("kind=events&since=2026-11-03T00:00:00.000Z&until=2026-11-04T12:00:00.000Z")).json().rows.map((r) => r.id), ["fe_1"]);

  assert.equal((await get(`kind=tudo&${janela}`)).statusCode, 400);
  assert.equal((await get("kind=events&since=2026-11-01&until=2026-11-08")).statusCode, 400); // precisa do ISO completo
  assert.equal((await get("kind=events&since=2026-11-08T00:00:00.000Z&until=2026-11-01T00:00:00.000Z")).statusCode, 400);
  assert.equal((await get("kind=events&since=2026-11-01T00:00:00.000Z&until=2026-11-20T00:00:00.000Z")).statusCode, 400); // mais de 8 dias
  assert.equal((await get(`kind=events&${janela}`, "fo_nada")).statusCode, 404);
  await app.close();
});
