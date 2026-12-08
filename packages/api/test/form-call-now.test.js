// LIGAÇÃO EM 1 MINUTO (Leo, 08/12/2026). No horário das SDRs a tela final do
// formulário vira "alguém do nosso time vai te ligar agora" com 1 minuto de
// contagem, e o WhatsApp vira botão. Quem decide se é horário é o servidor,
// na resposta do envio, com a mesma regra do robô SDR (sdr-team.js). Fora
// dele o form segue como antes: WhatsApp automático e o robô atende.
// Repo in-memory, via Fastify inject.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { CALL_NOW_JS, formPageHtml } from "../src/forms/form-page.js";
import { publicForm } from "../src/forms/forms.js";
import { FORM_MSG_RX } from "../src/sdr/sdr-signals.js";
import { ensureFormCallNow } from "../src/platform/migrations.js";
import { FORM_IDS, PREFILL, formV2 } from "../src/forms/forms-v2.leverads.js";

const { registerRoutes } = await import("../src/routes.js");

const FORM = {
  id: "fo_call",
  name: "Diagnóstico Lever Price",
  saas: "leverads",
  status: "published",
  questions: [
    { key: "nome", label: "Seu nome?", type: "text", required: true },
    { key: "whatsapp", label: "WhatsApp", type: "phone", required: true },
    {
      key: "vende", label: "Já vende?", type: "select", required: true,
      options: [{ value: "sim", label: "Sim" }, { value: "nao", label: "Não", to: "_reject" }],
    },
  ],
  mapping: { name: "nome", phone: "whatsapp" },
  thanks: { title: "Seu perfil foi *aprovado*.", whatsapp: "5541936183835", whatsappAuto: true, callNow: true },
};
const ANSWERS = { nome: "Ana", whatsapp: "41992516545", vende: "sim" };

// Relógio de Brasília injetado na rota. Em ago/2026: 07=sex, 08=sáb, 10=seg.
const brt = (iso) => new Date(`${iso}-03:00`);

async function buildApp({ at, thanks = FORM.thanks, sdrBot = { teamHours: true } } = {}) {
  const repo = makeMemRepo();
  await repo.create("forms", { ...FORM, thanks });
  await repo.create("products", { id: "leverads", name: "LeverAds", ...(sdrBot ? { sdrBot } : {}) });
  const app = Fastify();
  registerRoutes(app, repo, { forms: { now: () => brt(at) } });
  await app.ready();
  return app;
}
const submit = async (app, answers = ANSWERS) => {
  const res = await app.inject({ method: "POST", url: "/public/forms/fo_call/submissions", payload: { answers } });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
};

test("envio no horário das SDRs (seg 10h) responde callNow", async () => {
  const app = await buildApp({ at: "2026-08-10T10:00" });
  assert.equal((await submit(app)).callNow, true);
});

test("sexta: até 17h liga; depois das 17h é do robô", async () => {
  assert.equal((await submit(await buildApp({ at: "2026-08-07T16:30" }))).callNow, true);
  assert.equal((await submit(await buildApp({ at: "2026-08-07T17:05" }))).callNow, undefined);
});

test("fora do horário (sábado, noite de dia útil) não liga: segue o WhatsApp automático", async () => {
  assert.equal((await submit(await buildApp({ at: "2026-08-08T11:00" }))).callNow, undefined);
  assert.equal((await submit(await buildApp({ at: "2026-08-10T22:10" }))).callNow, undefined);
  assert.equal((await submit(await buildApp({ at: "2026-08-10T07:50" }))).callNow, undefined);
});

test("form sem a chave, produto sem horário das SDRs ou lead desqualificado: sem callNow", async () => {
  const semChave = await buildApp({ at: "2026-08-10T10:00", thanks: { ...FORM.thanks, callNow: false } });
  assert.equal((await submit(semChave)).callNow, undefined);
  const semHorario = await buildApp({ at: "2026-08-10T10:00", sdrBot: null });
  assert.equal((await submit(semHorario)).callNow, undefined);
  const dq = await buildApp({ at: "2026-08-10T10:00" });
  assert.equal((await submit(dq, { ...ANSWERS, vende: "nao" })).callNow, undefined);
});

// Partes puras da página, rodadas isoladas (molde do PROGRESS_JS).
const callJs = new Function(CALL_NOW_JS + "\n return { callPrefill, callLeft, mmss, CALL_SECONDS };")();

test("mensagem pronta ganha 'estou esperando a ligação' e o robô ainda reconhece o formulário", () => {
  const price = PREFILL.price.replace("{{nome}}", "João").replace("{{niche}}", "Autopeças")
    .replace("{{listings}}", "1.000 a 5.000").replace("{{orders}}", "500 a 1.000");
  const out = callJs.callPrefill(price);
  assert.equal(out, "Oi, me chamo João e quero saber mais sobre o Lever Price. Estou esperando a ligação de vocês. Minha operação: Autopeças, 1.000 a 5.000 anúncios ativos, 500 a 1.000 pedidos por mês.");
  assert.match(out, FORM_MSG_RX);
  for (const linha of Object.keys(PREFILL)) assert.match(callJs.callPrefill(PREFILL[linha]), /quero saber mais sobre .*Estou esperando a ligação de vocês\. Minha operação:/);
  assert.equal(callJs.callPrefill("Oi, quero saber mais"), "Oi, quero saber mais Estou esperando a ligação de vocês.");
  assert.equal(callJs.callPrefill(""), "");
});

test("contagem pelo relógio: 1 minuto, arredonda pra cima e para no zero", () => {
  assert.equal(callJs.CALL_SECONDS, 60);
  assert.equal(callJs.callLeft(60_000, 0), 60);
  assert.equal(callJs.callLeft(60_000, 1_500), 59);
  assert.equal(callJs.callLeft(60_000, 61_000), 0);
  assert.equal(callJs.mmss(60), "01:00");
  assert.equal(callJs.mmss(9), "00:09");
});

test("página servida: script válido e a tela da ligação no lugar do WhatsApp automático", () => {
  const html = formPageHtml(publicForm({ ...FORM }), {});
  const app = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(app), "o script servido é JS válido");
  assert.ok(app.includes("callNow = !!(b.callNow && tk && waNum)"));
  assert.ok(app.includes("if (callNow) return; // a pessoa fica na contagem"));
  assert.ok(app.includes("vai te *ligar agora*"));
});

test("os três formulários v2 nascem com a ligação ligada; a migração liga uma vez só", async () => {
  for (const linha of Object.keys(FORM_IDS)) assert.equal(formV2(linha).thanks.callNow, true);
  const repo = makeMemRepo();
  for (const id of Object.values(FORM_IDS)) await repo.create("forms", { id, thanks: { whatsappAuto: true, whatsapp: "5541936183835" } });
  assert.equal(await ensureFormCallNow(repo), 3);
  for (const id of Object.values(FORM_IDS)) {
    const f = await repo.get("forms", id);
    assert.equal(f.thanks.callNow, true);
    assert.equal(f.thanks.whatsappAuto, true, "o resto do obrigado fica como estava");
  }
  // Desligado depois pela tela do form: o próximo deploy não religa.
  await repo.update("forms", FORM_IDS.price, { thanks: { whatsappAuto: true, callNow: false } });
  assert.equal(await ensureFormCallNow(repo), 0);
  assert.equal((await repo.get("forms", FORM_IDS.price)).thanks.callNow, false);
});
