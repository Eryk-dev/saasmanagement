// Superfície pública do form builder: definição publicada (sanitizada), página
// /f/:id, envio anônimo → lead + submission, validação estrita com branching,
// honeypot e rate-limit. Repo in-memory (sem Postgres), via Fastify inject.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");
const { variantHeadline, nameError, phoneError, publicForm, validateAnswers } = await import("../src/forms/forms.js");
const { formPageHtml } = await import("../src/forms/form-page.js");

// Form com branching: porte=small pula direto pro fim (faturamento nem aparece).
const FORM = {
  id: "fo_test",
  name: "Diagnóstico LeverAds",
  saas: "leverads",
  status: "published",
  theme: { accent: "#ff5500" },
  questions: [
    { key: "nome", label: "Seu nome?", type: "text", required: true },
    { key: "email", label: "Seu e-mail?", type: "email", required: true },
    {
      key: "porte", label: "Porte da operação?", type: "select", required: true,
      options: [{ value: "small", label: "Pequeno", to: "_end" }, { value: "big", label: "Grande" }],
    },
    { key: "faturamento", label: "Faturamento mensal?", type: "number", required: true },
  ],
  mapping: { name: "nome", email: "email", amount: "faturamento" },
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

const ANSWERS_FULL = { nome: "Ana", email: "ana@ex.com", porte: "big", faturamento: 12000 };

test("GET /public/forms/:id — publicado vem sanitizado; rascunho é 404", async () => {
  const { app } = await buildApp();

  const res = await app.inject({ method: "GET", url: "/public/forms/fo_test" });
  assert.equal(res.statusCode, 200);
  const pub = res.json();
  assert.equal(pub.id, "fo_test");
  assert.equal(pub.questions.length, 4);
  assert.equal(pub.mapping, undefined);
  assert.equal(pub.saas, undefined);
  assert.equal(pub.status, undefined);

  const draft = await app.inject({ method: "GET", url: "/public/forms/fo_draft" });
  assert.equal(draft.statusCode, 404);
  await app.close();
});

test("GET /f/:id — HTML com a definição inline; rascunho é 404", async () => {
  const { app } = await buildApp();
  const res = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, /__FORM__/);
  assert.match(res.body, /Diagnóstico LeverAds/);
  // sanitização vale pra página também: mapping não vaza no inline
  assert.doesNotMatch(res.body, /"mapping"/);

  const draft = await app.inject({ method: "GET", url: "/f/fo_draft" });
  assert.equal(draft.statusCode, 404);
  await app.close();
});

test("POST submission válida → 201, lead mapeado + submission vinculada", async () => {
  const { app, repo } = await buildApp();
  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: ANSWERS_FULL },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().ok, true);

  const leads = await repo.list("leads");
  assert.equal(leads.length, 1);
  const lead = leads[0];
  assert.equal(lead.name, "Ana");
  assert.equal(lead.email, "ana@ex.com");
  assert.equal(lead.saas, "leverads");
  assert.equal(lead.source, "Form · Diagnóstico LeverAds");
  assert.equal(lead.amount, 12000);
  assert.equal(lead.porte, "big");          // respostas entram flat no lead
  assert.equal(lead.form, "fo_test");
  assert.equal(lead.priority, "P2");        // CREATE_DEFAULTS de leads aplicado

  const subs = await repo.list("form_submissions");
  assert.equal(subs.length, 1);
  assert.equal(subs[0].form, "fo_test");
  assert.equal(subs[0].lead, lead.id);
  assert.deepEqual(subs[0].answers, ANSWERS_FULL);
  await app.close();
});

test("nameError: só letras, sem espaço, 3-15, sem repetição de 1 caractere", () => {
  for (const n of ["Rodrigo", "José", "João", "Ana", "Abcdefghijklmno"]) assert.equal(nameError(n), "", `${n} devia valer`);
  for (const n of ["a", "ab", "aaa", "kkkkkk", "Rodrigo1", "Rod rigo", "Joao#", "Abcdefghijklmnop", "😀"]) assert.notEqual(nameError(n), "", `${n} devia falhar`);
});

test("phoneError: exige exatamente 11 dígitos (DDD + celular), ignora formatação", () => {
  assert.equal(phoneError("41992516545"), "");
  assert.equal(phoneError("(41) 99251-6545"), "");
  for (const p of ["4192516545", "419925165455", "", "abc"]) assert.notEqual(phoneError(p), "", `${p} devia falhar`);
});

test("validateAnswers aplica regra de nome (mapping.name) e telefone (phone)", () => {
  const form = { questions: [
    { key: "nome", type: "text", required: true },
    { key: "whatsapp", type: "phone", required: true },
  ], mapping: { name: "nome", phone: "whatsapp" } };
  assert.deepEqual(validateAnswers(form, { nome: "Rodrigo", whatsapp: "41992516545" }), []);
  assert.ok(validateAnswers(form, { nome: "aa", whatsapp: "41992516545" }).some((e) => e.startsWith("nome:")));
  assert.ok(validateAnswers(form, { nome: "aaaa", whatsapp: "41992516545" }).some((e) => e.startsWith("nome:")));
  assert.ok(validateAnswers(form, { nome: "Rodrigo", whatsapp: "4199251" }).some((e) => e.startsWith("whatsapp:")));
});

test("publicForm expõe nameKey; a página inline traz os filtros e o script parseia", () => {
  const form = { id: "f", name: "F", mapping: { name: "nome", phone: "whatsapp" }, questions: [
    { key: "nome", type: "text", required: true }, { key: "whatsapp", type: "phone", required: true },
  ] };
  const pub = publicForm(form);
  assert.equal(pub.nameKey, "nome");
  assert.equal(pub.mapping, undefined); // mapping segue escondido

  const html = formPageHtml(pub, {});
  assert.ok(html.includes('"nameKey":"nome"'), "nameKey vai inline no __FORM__");
  const app = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).reduce((a, b) => (b.length > a.length ? b : a), "");
  assert.match(app, /\[\^\\p\{L\}\]\/gu/, "regex de nome renderizado");
  assert.match(app, /replace\(\/\[\^0-9\]\/g, ''\)\.slice\(0, 11\)/, "filtro de telefone renderizado");
  assert.doesNotThrow(() => new Function(app), "o script servido é JS válido");
});

test("POST submission barra nome/telefone inválidos (400) e aceita válidos (201)", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", {
    id: "fo_np", saas: "leverads", status: "published",
    questions: [{ key: "nome", type: "text", required: true }, { key: "whatsapp", type: "phone", required: true }],
    mapping: { name: "nome", phone: "whatsapp" }, thanks: {},
  });
  const app = Fastify();
  registerRoutes(app, repo);

  const bad = await app.inject({ method: "POST", url: "/public/forms/fo_np/submissions", payload: { answers: { nome: "aa", whatsapp: "419" } } });
  assert.equal(bad.statusCode, 400);
  const good = await app.inject({ method: "POST", url: "/public/forms/fo_np/submissions", payload: { answers: { nome: "Rodrigo", whatsapp: "41992516545" } } });
  assert.equal(good.statusCode, 201);
  assert.equal((await repo.list("leads"))[0].name, "Rodrigo");
  await app.close();
});

test("variantHeadline: resolve o título da variante A/B (byPain sobrescreve a base)", () => {
  const form = { welcome: {
    variants: [{ id: "A", title: "Clone anúncios em minutos" }, { id: "B", title: "Espelhe suas contas sem redigitar" }],
    byPain: { E: { variants: [{ id: "A", title: "Chega de replicar anúncio na mão" }] } },
  } };
  assert.equal(variantHeadline(form, "B"), "Espelhe suas contas sem redigitar");
  assert.equal(variantHeadline(form, "A", "E"), "Chega de replicar anúncio na mão"); // byPain vence
  assert.equal(variantHeadline(form, "A"), "Clone anúncios em minutos");             // sem pain, base
  assert.equal(variantHeadline(form, "Z"), "");   // id inexistente
  assert.equal(variantHeadline(form, ""), "");    // sem variante
  assert.equal(variantHeadline({}, "A"), "");     // form sem welcome
});

test("submission com variante A/B denormaliza formHeadline + formVariant no lead", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", {
    ...FORM, id: "fo_ab",
    welcome: { title: "Base", variants: [{ id: "B", title: "Espelhe suas contas sem redigitar" }] },
  });
  const app = Fastify();
  registerRoutes(app, repo);

  await app.inject({ method: "POST", url: "/public/forms/fo_ab/submissions", payload: { answers: ANSWERS_FULL, variant: "B" } });
  const lead = (await repo.list("leads"))[0];
  assert.equal(lead.formVariant, "B");
  assert.equal(lead.formHeadline, "Espelhe suas contas sem redigitar");

  // Variante sem headline resolvível: grava a versão, mas não inventa headline.
  await app.inject({ method: "POST", url: "/public/forms/fo_ab/submissions", payload: { answers: { ...ANSWERS_FULL, nome: "Bia", email: "bia@ex.com" }, variant: "Z" } }); // e-mail distinto: pessoa diferente (senão dedup mescla)
  const bia = (await repo.list("leads")).find((l) => l.name === "Bia");
  assert.equal(bia.formVariant, "Z");
  assert.equal(bia.formHeadline, undefined);
  await app.close();
});

test("submission com template nativo publicado → proposta NATIVA no lead (dispatcher, não levercopy)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("proposal_templates", {
    id: "pt_lever", saas: "leverads", name: "Proposta LeverAds", status: "published",
    slides: [{ key: "hero", type: "hero", title: "Oi {{lead.company}}" }],
    calc: {},
  });

  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: ANSWERS_FULL, pain: "E" },
  });
  assert.equal(res.statusCode, 201);

  const [lead] = await repo.list("leads");
  assert.ok(lead.proposta_id, "auto-trigger do form gerou proposta");
  assert.equal(lead.sourcePain, "E", "dor de origem fica no lead, não só na submissão");
  assert.match(lead.proposalUrl, /\/p\//); // URL nativa, não levercopy
  const proposal = await repo.get("proposals", lead.proposta_id);
  assert.equal(proposal.saas, "leverads"); // snapshot nativo persistido
  assert.equal(proposal.state.pain, "E", "proposta já nasce na trilha da origem");
  await app.close();
});

test("validação: obrigatória faltando, chave desconhecida e opção inválida → 400", async () => {
  const { app, repo } = await buildApp();

  const missing = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { nome: "Ana", porte: "big", faturamento: 1 } }, // sem email
  });
  assert.equal(missing.statusCode, 400);
  assert.ok(missing.json().details.some((d) => d.includes("email")));

  const unknown = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { ...ANSWERS_FULL, hack: "x" } },
  });
  assert.equal(unknown.statusCode, 400);

  const badOpt = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { ...ANSWERS_FULL, porte: "huge" } },
  });
  assert.equal(badOpt.statusCode, 400);

  assert.equal((await repo.list("leads")).length, 0);
  await app.close();
});

test("branching: opção com to:_end pula pergunta obrigatória seguinte → aceito", async () => {
  const { app, repo } = await buildApp();
  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { nome: "Bia", email: "bia@ex.com", porte: "small" } }, // sem faturamento
  });
  assert.equal(res.statusCode, 201);
  const [lead] = await repo.list("leads");
  assert.equal(lead.name, "Bia");
  assert.equal(lead.amount, 0); // sem faturamento no caminho → default de lead
  await app.close();
});

test("honeypot preenchido → finge sucesso e não grava nada", async () => {
  const { app, repo } = await buildApp();
  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: ANSWERS_FULL, _hp: "spam-bot" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ok, true);
  assert.equal((await repo.list("leads")).length, 0);
  assert.equal((await repo.list("form_submissions")).length, 0);
  await app.close();
});

test("rate-limit por IP: acima do limite → 429", async () => {
  const { app } = await buildApp({ forms: { rateLimit: 3 } });
  const nomes = ["Lucas", "Bruno", "Carlos"];
  for (let i = 0; i < 3; i++) {
    const r = await app.inject({
      method: "POST", url: "/public/forms/fo_test/submissions",
      payload: { answers: { nome: nomes[i], email: "l@ex.com", porte: "small" } },
    });
    assert.equal(r.statusCode, 201);
  }
  const blocked = await app.inject({
    method: "POST", url: "/public/forms/fo_test/submissions",
    payload: { answers: { nome: "Diego", email: "l@ex.com", porte: "small" } },
  });
  assert.equal(blocked.statusCode, 429);
  await app.close();
});

// Form com tela de insight (sem resposta) + duas perguntas empilhadas na mesma
// tela (stack). Required das empilhadas vale; insight não aceita resposta.
const FORM_STEPS = {
  id: "fo_steps",
  name: "Form com telas",
  saas: "leverads",
  status: "published",
  questions: [
    { key: "contas", label: "Quantas contas?", type: "select", required: true,
      options: [{ value: "1", label: "1" }, { value: "2+", label: "2+" }] },
    { key: "ins1", label: "Cada conta soma *50%* de receita.", type: "insight", stat: "+50%", statLabel: "por conta", durationMs: 1200 },
    { key: "nome", label: "Seu nome?", type: "text", required: true },
    { key: "email", label: "Seu e-mail?", type: "email", required: true, stack: true },
    { key: "fone", label: "WhatsApp?", type: "phone", required: false, stack: true },
  ],
  mapping: { name: "nome", email: "email", phone: "fone" },
  thanks: {},
};

test("insight + stack: required das empilhadas vale; insight não aceita resposta", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_STEPS });
  const app = Fastify();
  registerRoutes(app, repo);

  // e-mail (empilhada, required) faltando → 400 mesmo estando "na mesma tela"
  const missing = await app.inject({
    method: "POST", url: "/public/forms/fo_steps/submissions",
    payload: { answers: { contas: "1", nome: "Ana" } },
  });
  assert.equal(missing.statusCode, 400);
  assert.ok(missing.json().details.some((d) => d.includes("email")));

  // resposta endereçando a tela de insight → 400
  const insightAns = await app.inject({
    method: "POST", url: "/public/forms/fo_steps/submissions",
    payload: { answers: { contas: "1", nome: "Ana", email: "a@ex.com", ins1: "hack" } },
  });
  assert.equal(insightAns.statusCode, 400);
  assert.ok(insightAns.json().details.some((d) => d.includes("ins1")));

  // fluxo válido: insight pulado na validação, fone opcional vazio ok
  const ok = await app.inject({
    method: "POST", url: "/public/forms/fo_steps/submissions",
    payload: { answers: { contas: "2+", nome: "Ana", email: "a@ex.com" } },
  });
  assert.equal(ok.statusCode, 201);
  const [lead] = await repo.list("leads");
  assert.equal(lead.name, "Ana");
  assert.equal(lead.email, "a@ex.com");
  assert.equal(lead.ins1, undefined); // chave de insight nunca vira campo do lead

  await app.close();
});

test("GET /embed.js → script com mount por data-cockpit-form", async () => {
  const { app } = await buildApp();
  const res = await app.inject({ method: "GET", url: "/embed.js" });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /javascript/);
  assert.match(res.body, /data-cockpit-form/);
  await app.close();
});

// Form com saída de NÃO-qualificado: opção "nao" rota pra "_reject".
const FORM_REJECT = {
  id: "fo_reject",
  name: "Qualificação",
  saas: "leverads",
  status: "published",
  questions: [
    { key: "nome", label: "Seu nome?", type: "text", required: true },
    { key: "email", label: "Seu e-mail?", type: "email", required: true },
    {
      key: "expand", label: "Pretende expandir?", type: "select", required: true,
      options: [{ value: "sim", label: "Sim", to: "_end" }, { value: "nao", label: "Não", to: "_reject" }],
    },
  ],
  mapping: { name: "nome", email: "email" },
  thanks: { title: "Valeu!" },
  reject: { title: "Obrigado pelo interesse" },
};

function fakeCapi() {
  const calls = [];
  return { calls, configured: () => true, sendLead: async (a) => { calls.push(a); } };
}

test("submission desqualificada (_reject) → lead marcado, sem proposta, CAPI NÃO dispara", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_REJECT });
  const capi = fakeCapi();
  const app = Fastify();
  registerRoutes(app, repo, { metaCapi: capi });

  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_reject/submissions",
    payload: { answers: { nome: "Bob", email: "bob@ex.com", expand: "nao" }, eventId: "evt-x", fbp: "fb.1.2.3" },
  });
  assert.equal(res.statusCode, 201);

  const leads = await repo.list("leads");
  assert.equal(leads.length, 1);
  assert.equal(leads[0].disqualified, true);
  assert.equal(leads[0].stage, "disqualified");
  // Não conta como conversão: CAPI não foi chamado.
  assert.equal(capi.calls.length, 0);
  await app.close();
});

test("salvar form sincroniza leadQuestions do produto (upsert por chave, preserva curados)", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM });
  // Produto com um leadQuestion curado e SEM a pergunta `porte` do form.
  await repo.create("products", {
    id: "leverads",
    leadQuestions: [{ key: "legado", label: "Curado", options: [{ value: "a", label: "A" }] }],
  });
  const app = Fastify();
  registerRoutes(app, repo);

  // Edita o form (qualquer PATCH) → dispara o sync.
  const res = await app.inject({
    method: "PATCH", url: "/api/forms/fo_test",
    payload: { name: "Diagnóstico LeverAds v2" },
  });
  assert.equal(res.statusCode, 200);

  const prod = await repo.get("products", "leverads");
  const keys = (prod.leadQuestions || []).map((q) => q.key);
  // Curado preservado + pergunta `porte` do form adicionada; contato/insight fora.
  assert.deepEqual(keys, ["legado", "porte"]);
  const porte = prod.leadQuestions.find((q) => q.key === "porte");
  assert.equal(porte.label, "Porte da operação?");
  assert.equal(porte.options.length, 2); // small + big
  assert.equal(prod.leadQuestions[0].label, "Curado"); // label curado intacto
  await app.close();
});

test("submission qualificada (_end) → CAPI dispara e lead NÃO é desqualificado", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_REJECT });
  const capi = fakeCapi();
  const app = Fastify();
  registerRoutes(app, repo, { metaCapi: capi });

  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_reject/submissions",
    payload: { answers: { nome: "Ana", email: "ana@ex.com", expand: "sim" }, eventId: "evt-y", fbp: "fb.1.2.3" },
  });
  assert.equal(res.statusCode, 201);

  const leads = await repo.list("leads");
  assert.equal(leads[0].disqualified, undefined);
  // Conversão dispara com o event_id compartilhado e a PII do lead.
  assert.equal(capi.calls.length, 1);
  assert.equal(capi.calls[0].eventId, "evt-y");
  assert.equal(capi.calls[0].email, "ana@ex.com");
  await app.close();
});

test("GET /f/:id — pixel POR PRODUTO (product.metaPixelId) substitui o default do env", async () => {
  const { app, repo } = await buildApp();
  await repo.create("products", { id: "leverads", name: "LeverAds", metaPixelId: "555000111222333" });

  const res = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /fbq\('init', '555000111222333'\)/);
  assert.doesNotMatch(res.body, /971201888623790/);
  await app.close();
});

test("GET /f/:id — produto sem metaPixelId cai no pixel default (env/legado)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("products", { id: "leverads", name: "LeverAds" });

  const res = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /fbq\('init', '971201888623790'\)/);
  await app.close();
});

test("CAPI recebe o pixel do produto do form (multi-produto)", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_REJECT, saas: "uniquekids" });
  await repo.create("products", { id: "uniquekids", name: "UniqueKids", metaPixelId: "888999777666555" });
  const capi = fakeCapi();
  const app = Fastify();
  registerRoutes(app, repo, { metaCapi: capi });

  const res = await app.inject({
    method: "POST", url: "/public/forms/fo_reject/submissions",
    payload: { answers: { nome: "Ana", email: "ana@ex.com", expand: "sim" }, eventId: "evt-z" },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(capi.calls.length, 1);
  assert.equal(capi.calls[0].pixelId, "888999777666555");
  await app.close();
});

test("suggest-welcome: gera variante por IA com contexto do form; 503 sem chave", async () => {
  const calls = [];
  const anthropic = {
    configured: () => true,
    suggestWelcome: async (args) => { calls.push(args); return { suggestion: { title: "T nova", subtitle: "S", button: "Começar" } }; },
  };
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds" });
  await repo.create("forms", {
    ...FORM,
    welcome: { title: "Base", subtitle: "sub", button: "Ir", variantSeq: 2, variants: [{ id: "001", title: "V1" }], byPain: { A: { variants: [{ id: "A-001", title: "VA" }] } } },
  });
  const app = Fastify();
  registerRoutes(app, repo, { anthropic });

  const res = await app.inject({ method: "POST", url: "/api/forms/fo_test/suggest-welcome", payload: { startRate: 10 } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { title: "T nova", subtitle: "S", button: "Começar" });
  assert.equal(calls[0].welcome.title, "Base");
  assert.deepEqual(calls[0].variants, ["V1", "VA"]); // títulos já testados (base + por dor)
  assert.equal(calls[0].startRate, 10);
  assert.equal(calls[0].productName, "LeverAds");

  // sem chave de IA → 503 com mensagem acionável
  const off = Fastify();
  registerRoutes(off, repo, { anthropic: { configured: () => false } });
  assert.equal((await off.inject({ method: "POST", url: "/api/forms/fo_test/suggest-welcome", payload: {} })).statusCode, 424);
  // form inexistente → 404
  assert.equal((await app.inject({ method: "POST", url: "/api/forms/nada/suggest-welcome", payload: {} })).statusCode, 404);
  await app.close();
  await off.close();
});

// O botão/redirect de WhatsApp do form manda o lead pro número CONECTADO no
// cockpit (Cloud API), pra não existir cópia velha do número em cada form.
test("WhatsApp do form: herda o número conectado; número escrito no form vence", async () => {
  const wa = {
    configured: () => true,
    async numberInfo() { return { display: "+55 41 93618-3835" }; },
    async sendText() { return { messageId: "x" }; },
    async sendTemplate() { return { messageId: "x" }; },
    async markRead() {},
    verifyWebhook: () => null,
  };
  const { app, repo } = await buildApp({ whatsapp: wa });

  // form sem número próprio: sai o do cockpit, em dígitos
  const pub = (await app.inject({ method: "GET", url: "/public/forms/fo_test" })).json();
  assert.equal(pub.thanks.whatsapp, "5541936183835");
  const page = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.ok(page.body.includes("5541936183835"), "a página hospedada leva o número conectado");

  // form com número próprio continua mandando pro dele (override explícito)
  await repo.create("forms", { ...FORM, id: "fo_proprio", thanks: { title: "ok", whatsapp: "11999998888" } });
  const proprio = (await app.inject({ method: "GET", url: "/public/forms/fo_proprio" })).json();
  assert.equal(proprio.thanks.whatsapp, "11999998888");
  await app.close();
});

test("WhatsApp do form: sem Cloud API configurada, o form segue como está", async () => {
  const { app } = await buildApp({ whatsapp: { configured: () => false, verifyWebhook: () => null } });
  const pub = (await app.inject({ method: "GET", url: "/public/forms/fo_test" })).json();
  assert.equal(pub.thanks.whatsapp, undefined);
  await app.close();
});

// ── Saída lateral (quem não é do produto, mas não é lixo) ───────────────────
// O caso real: gente que ainda NÃO vende em marketplace chegando no form da
// LeverAds. Não é descarte (pode virar cliente de outro produto) e não pode
// contar como conversão, senão a Meta passa a caçar mais gente assim.

const FORM_EXIT = {
  id: "fo_exit",
  name: "Diagnóstico",
  saas: "leverads",
  status: "published",
  questions: [
    {
      key: "vende", label: "Você já vende em marketplace?", type: "select", required: true,
      options: [
        { value: "sim", label: "Sim" },
        { value: "nao", label: "Não", to: "interesse", exit: "mentoria" },
      ],
    },
    { key: "contas", label: "Quantas contas?", type: "select", required: true, options: [{ value: "1" }, { value: "2+" }], to: "nome" },
    { key: "nome", label: "Nome?", type: "text", required: true },
    { key: "whatsapp", label: "WhatsApp?", type: "phone", required: true, to: "_end" },
    {
      key: "interesse", label: "Quer aprender?", type: "select", required: true,
      options: [
        { value: "sim", label: "Sim", to: "verba" },
        { value: "nao", label: "Não", to: "_end", exit: "sem_interesse" },
      ],
    },
    { key: "verba", label: "Verba?", type: "select", required: true, options: [{ value: "ate1k" }, { value: "mais" }], to: "nome" },
  ],
  mapping: { name: "nome", phone: "whatsapp" },
  exits: {
    mentoria: { label: "Ainda não vende", stage: "Mentoria", title: "Recebemos!", subtitle: "Te chamamos quando abrir." },
    sem_interesse: { label: "Sem interesse", title: "Tudo bem!", subtitle: "Boa sorte." },
  },
  thanks: { title: "Valeu!" },
};

async function appComSaida(opts = {}) {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_EXIT });
  await repo.create("products", {
    id: "leverads", name: "LeverAds", metaPixelId: "px1",
    funnel: [
      { stage: "Novo lead", kind: "novo" },
      { stage: "Desqualificado", kind: "desqualificado" },
      { stage: "Mentoria", kind: "outro" },
    ],
  });
  const app = Fastify();
  registerRoutes(app, repo, opts);
  return { app, repo };
}

const envia = (app, answers) =>
  app.inject({ method: "POST", url: "/public/forms/fo_exit/submissions", payload: { answers } });

test("saída lateral: lead vai pra Mentoria, sem dono, sem conversão e sem proposta", async () => {
  const enviados = [];
  const metaCapi = { configured: () => true, sendLead: async (p) => enviados.push(p) };
  const { app, repo } = await appComSaida({ metaCapi });

  const res = await envia(app, { vende: "nao", interesse: "sim", verba: "ate1k", nome: "Ana", whatsapp: "41999998888" });
  assert.equal(res.statusCode, 201);

  const lead = (await repo.list("leads"))[0];
  assert.equal(lead.stage, "Mentoria");        // fila do produto novo, não o cemitério
  assert.equal(lead.formExit, "mentoria");     // pesquisável depois
  assert.equal(lead.name, "Ana");              // reusa as MESMAS perguntas de contato
  assert.equal(lead.phone, "41999998888");
  assert.ok(!lead.disqualified);               // não é descarte
  assert.ok(!lead.owner);                      // ninguém trabalha essa fila hoje
  assert.ok(!lead.nextActionAt);               // e não entra no GPS de ninguém
  assert.equal(enviados.length, 0, "saída lateral não pode virar conversão na Meta");
  assert.equal(lead.proposalUrl, undefined);
});

test("quem já vende segue o fluxo normal: 1º estágio, dono e conversão", async () => {
  const enviados = [];
  const metaCapi = { configured: () => true, sendLead: async (p) => enviados.push(p) };
  const { app, repo } = await appComSaida({ metaCapi });

  const res = await envia(app, { vende: "sim", contas: "2+", nome: "Bia", whatsapp: "41999997777" });
  assert.equal(res.statusCode, 201);
  const lead = (await repo.list("leads"))[0];
  assert.equal(lead.stage, "Novo lead");
  assert.equal(lead.formExit, undefined);
  assert.equal(enviados.length, 1);            // esse SIM conta como conversão
});

test("saída antes do contato não cria card fantasma no pipeline", async () => {
  const { app, repo } = await appComSaida();
  const res = await envia(app, { vende: "nao", interesse: "nao" });
  assert.equal(res.statusCode, 201);
  assert.equal((await repo.list("leads")).length, 0, "sem nome e sem telefone, não vira card");
  assert.equal((await repo.list("form_submissions")).length, 1, "mas o envio fica registrado");
});

test("voltar e trocar a resposta desfaz a saída", async () => {
  const { submissionExit } = await import("../src/forms/forms.js");
  const qs = FORM_EXIT.questions;
  assert.equal(submissionExit(qs, { vende: "nao", interesse: "sim", verba: "ate1k", nome: "A", whatsapp: "1" }), "mentoria");
  assert.equal(submissionExit(qs, { vende: "sim", contas: "2+", nome: "A", whatsapp: "1" }), "");
});

test("a página pública recebe as saídas e o exit das opções", async () => {
  const pub = publicForm(FORM_EXIT);
  assert.equal(pub.exits.mentoria.stage, "Mentoria");
  assert.equal(pub.questions[0].options[1].exit, "mentoria");
  const html = formPageHtml(pub, { id: "fo_exit" });
  assert.match(html, /exitOfTrail/);           // o renderer sabe calcular a saída
  assert.match(html, /!rejected && !exitKey/); // e não dispara o Pixel nela
});

// ── Contador de etapas ("02 de 08") ─────────────────────────────────────────
// Com desvio, o total NÃO é o número de perguntas do form: é o tamanho do
// caminho DAQUELA pessoa. Contando tudo, quem não vende via "02 / 08" numa
// jornada de 5 telas. A conta roda aqui isolada, com o form de verdade.
const { PROGRESS_JS } = await import("../src/forms/form-page.js");
const { migrateFormVendeMarketplace } = await import("../src/platform/migrations.js");

// O form do diagnóstico como está em produção (antes da migração).
const FORM_DIAGNOSTICO = {
  id: "fo_diagnostico_leverads", name: "Diagnóstico LeverAds", saas: "leverads", status: "published",
  mapping: { name: "nome", phone: "whatsapp" },
  questions: [
    { key: "niche", label: "Segmento?", type: "select", options: [{ value: "autopecas" }, { value: "outros" }] },
    { key: "accounts", label: "Contas?", type: "select", options: [{ value: "1" }, { value: "2", to: "listings" }] },
    { key: "plan_expand", label: "Pretende abrir?", type: "select", options: [{ value: "sim-3m" }] },
    { key: "listings", label: "Anúncios?", type: "select", options: [{ value: "0-100" }] },
    { key: "nome", label: "Nome?", type: "text" },
    { key: "whatsapp", label: "WhatsApp?", type: "phone" },
  ],
};

function progresso(questions, answers, curKey) {
  const QS = questions;
  const STEPS = [];
  QS.forEach((q, i) => {
    const isInsight = (q.type || "text") === "insight";
    const prev = STEPS[STEPS.length - 1];
    const prevIsInsight = prev && (QS[prev[0]].type || "text") === "insight";
    if (!prev || isInsight || prevIsInsight || !q.stack) STEPS.push([i]);
    else prev.push(i);
  });
  const stepOfKey = {};
  STEPS.forEach((idxs, si) => idxs.forEach((qi) => { stepOfKey[QS[qi].key] = si; }));
  const isInsightStep = (si) => (QS[STEPS[si][0]].type || "text") === "insight";
  const cur = curKey == null ? -1 : stepOfKey[curKey];
  // trail = telas já visitadas até a atual, seguindo as respostas dadas
  const trail = [];
  let s = 0;
  const guard = new Set();
  while (s >= 0 && s < STEPS.length && !guard.has(s)) {
    guard.add(s); trail.push(s);
    if (s === cur) break;
    const q = QS[STEPS[s][0]];
    const opt = (q.options || []).find((o) => o.value === answers[q.key]);
    const to = (opt && opt.to) || q.to || "";
    if (to === "_end" || to === "_reject") break;
    s = to && stepOfKey[to] != null ? stepOfKey[to] : s + 1;
  }
  const realVisited = () => trail.filter((si) => !isInsightStep(si)).length;
  const fn = new Function("QS", "STEPS", "stepOfKey", "isInsightStep", "answers", "cur", "realVisited",
    PROGRESS_JS + "\n return { total: realTotal(), atual: realVisited() };");
  return fn(QS, STEPS, stepOfKey, isInsightStep, answers, cur, realVisited);
}

test("contador: total é o tamanho do CAMINHO, não o número de perguntas", async () => {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM_DIAGNOSTICO });
  await migrateFormVendeMarketplace(repo);
  const qs = (await repo.get("forms", "fo_diagnostico_leverads")).questions;
  assert.equal(qs.length, 9, "o form inteiro tem 9 perguntas (os dois ramos somados)");

  // quem NÃO vende: vende → interesse → verba → nome → whatsapp = 5 telas
  const naoVende = { vende_marketplace: "nao", aprender_interesse: "sim", aprender_verba: "1k-5k" };
  assert.deepEqual(progresso(qs, naoVende, "aprender_interesse"), { total: 5, atual: 2 });
  assert.deepEqual(progresso(qs, naoVende, "aprender_verba"), { total: 5, atual: 3 });
  assert.deepEqual(progresso(qs, naoVende, "nome"), { total: 5, atual: 4 });
  assert.deepEqual(progresso(qs, naoVende, "whatsapp"), { total: 5, atual: 5 });

  // quem vende com 2+ contas pula a de expansão: 6 telas
  const vende = { vende_marketplace: "sim", niche: "autopecas", accounts: "2" };
  assert.deepEqual(progresso(qs, vende, "accounts"), { total: 6, atual: 3 });
  assert.deepEqual(progresso(qs, vende, "whatsapp"), { total: 6, atual: 6 });

  // quem vende com 1 conta responde a de expansão: 7 telas
  const umaConta = { vende_marketplace: "sim", niche: "autopecas", accounts: "1" };
  assert.deepEqual(progresso(qs, umaConta, "plan_expand"), { total: 7, atual: 4 });

  // e a promessa da tela de boas-vindas não pode ser a soma dos ramos
  assert.equal(progresso(qs, {}, null).total, 7);
});

test("mergeLeadQuestions limpa o rótulo pro card (asterisco e prefixo de condução)", async () => {
  const { mergeLeadQuestions } = await import("../src/forms/forms.js");
  const form = { questions: [
    { key: "vende_marketplace", label: "Antes de tudo: você *já vende* em marketplace?", options: [{ value: "sim" }] },
    { key: "niche", label: "Pra começar: qual o *segmento* principal?", options: [] },
  ] };
  const out = mergeLeadQuestions([], form);
  assert.equal(out[0].label, "Você já vende em marketplace?", "sem asterisco, sem 'Antes de tudo:', com maiúscula");
  assert.equal(out[1].label, "Qual o segmento principal?");
  // rótulo já curado na mão continua vencendo
  const curado = mergeLeadQuestions([{ key: "niche", label: "Qual seu principal nicho?", options: [] }], form);
  assert.equal(curado.find((q) => q.key === "niche").label, "Qual seu principal nicho?");
});

test("GET /f/:id — tag do Google Ads: default do SaaS leverads, com a conversão no submit", async () => {
  const { app, repo } = await buildApp();
  await repo.create("products", { id: "leverads", name: "LeverAds" });

  const res = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /gtag\/js\?id=AW-18622446826/);
  assert.match(res.body, /window\.__GADS__ = 'AW-18622446826\/9xG_CP2K58cdEOr5769F'/);
  // Conversão sai no submit junto do Pixel "Lead" (mesma regra: só lead positivo).
  assert.match(res.body, /gtag\('event', 'conversion', \{ send_to: window\.__GADS__/);
  await app.close();
});

test("GET /f/:id — googleAdsSendTo do produto substitui o default; SaaS sem tag não carrega gtag", async () => {
  const { app, repo } = await buildApp();
  await repo.create("products", { id: "leverads", name: "LeverAds", googleAdsSendTo: "AW-111/abcDEF" });
  const res = await app.inject({ method: "GET", url: "/f/fo_test" });
  assert.match(res.body, /window\.__GADS__ = 'AW-111\/abcDEF'/);
  assert.doesNotMatch(res.body, /AW-18622446826/);

  await repo.create("forms", { ...FORM, id: "fo_outro", saas: "uniquekids" });
  const outro = await app.inject({ method: "GET", url: "/f/fo_outro" });
  assert.equal(outro.statusCode, 200);
  assert.doesNotMatch(outro.body, /googletagmanager/);
  await app.close();
});

test("formPageHtml — googleAds fora do formato AW-<id>/<rótulo> não entra na página", () => {
  const html = formPageHtml({ id: "x", name: "n", questions: [] }, { googleAds: "AW-1/x'</script><script>alert(1)" });
  assert.doesNotMatch(html, /__GADS__ =/);
  assert.doesNotMatch(html, /googletagmanager/);
});
