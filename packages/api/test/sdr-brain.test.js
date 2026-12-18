import test from "node:test";
import assert from "node:assert/strict";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { makeSdrBrain, bookCall, stripDuration, stripDeviceAsk, PRICE_RX , shadowStats } from "../src/sdr/sdr-brain.js";
import { leaksPrice } from "../src/sdr/sdr-guards.js";

// Relógio dos testes: quarta 19/08/2026, 10h BRT (13h UTC). Com o closer livre
// o primeiro horário OFERTÁVEL é 08:00 do próximo dia útil: o closer do mundo
// padrão é o Jonathan e a faixa dele vai das 8h às 21h (R-123). SLOT1 é a hora
// cheia que a IA escolhe nos casos de agendamento; FIRST_SLOT é a primeira da
// lista que o motor monta.
const NOW = new Date("2026-08-19T13:00:00Z");
const ISO = (s) => new Date(s).toISOString();
const SLOT1 = "2026-08-20T09:00";
const FIRST_SLOT = "2026-08-20T08:00";

const FUNNEL = [
  { stage: "Novo lead", kind: "novo" },
  { stage: "Qualificando", kind: "qualificacao" },
  { stage: "Call agendada", kind: "call" },
  { stage: "No show", kind: "contato" },
  { stage: "Ganho", kind: "ganho" },
];

// A oferta espontânea cobre HOJE + o próximo dia útil (Leo, 30/09). A maior
// parte dos casos aqui foi escrita com a oferta começando amanhã às 9h, então
// o mundo padrão BLOQUEIA a agenda de hoje (19/08); `todayFree: true` abre.
async function world({ lead = {}, messages = [], sdrBot = {}, users, todayFree = false } = {}) {
  const repo = makeMemRepo();
  await repo.create("products", {
    id: "leverads", name: "LeverAds", funnel: FUNNEL,
    leadQuestions: [{ key: "accounts", label: "Contas", options: [{ value: "3-5", label: "3 a 5 contas" }] }],
    painMap: { B: "Conta banida, precisa anunciar em conta nova", OEM: "Anunciar pelo código OEM sem montar ficha" },
    sdrBot: { enabled: true, enabledAt: ISO("2026-08-01T00:00:00Z"), conversation: true, ...sdrBot },
  });
  for (const u of users || [
    { id: "sdr", name: "Manuela", roles: ["sdr"] },
    { id: "leonardo", name: "Leonardo", roles: ["admin"] },
    { id: "pl", name: "Jonathan", roles: ["closer"], compLevel: 2 },
  ]) await repo.create("users", u);
  if (!todayFree) await repo.create("agenda_blocks", { id: "hoje-cheio", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-19", allDay: true });
  await repo.create("leads", {
    id: "L1", saas: "leverads", owner: "sdr", name: "Rafael Silva", phone: "41999990000",
    stage: "Qualificando", accounts: "3-5", createdAt: ISO("2026-08-19T12:00:00Z"), ...lead,
  });
  await repo.create("wa_threads", { id: "5541999990000", phone: "5541999990000", leadId: "L1", saas: "leverads", name: "Rafael" });
  let seq = 0;
  for (const m of messages) {
    await repo.create("wa_messages", { id: "m" + (++seq), thread: "5541999990000", leadId: "L1", saas: "leverads", ...m });
  }
  return repo;
}

function makeFakes({ decisions = [] } = {}) {
  const sent = [];
  const calls = [];
  const meets = [];
  const meetCancels = [];
  const queue = [...decisions];
  const wa = {
    configured: () => true,
    sendText: async (to, text) => { sent.push({ to, text }); return { messageId: "wm_" + sent.length }; },
  };
  const anthropic = {
    configured: () => true,
    sdrDecide: async (ctx) => {
      calls.push(ctx);
      const d = queue.shift() || { acao: "silencio" };
      return { acao: "silencio", mensagem: "", horario: "", email: "", motivoHumano: "", ...d };
    },
  };
  const autoCallMeet = async (id) => { meets.push(id); return null; };
  const cancelCallMeet = async (id) => { meetCancels.push(id); return null; };
  return { wa, anthropic, autoCallMeet, cancelCallMeet, sent, calls, meets, meetCancels };
}

const brainOf = (repo, fakes) => makeSdrBrain({
  repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, autoCallMeet: fakes.autoCallMeet, cancelCallMeet: fakes.cancelCallMeet,
  log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {},
});

const INBOUND = { message: { from: "5541999990000", text: "quanto custa?" } };

test("chave conversation desligada: o cérebro nem chama a IA #R-090", async () => {
  const repo = await world({ sdrBot: { conversation: false }, messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), null);
  assert.equal(fakes.calls.length, 0);
});

test("responder: manda o texto da IA com autoria sdr-bot e contexto completo (agenda + conversa) #R-001", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "como funciona?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "A gente clona seus anúncios entre contas. Consigo te mostrar ao vivo, qual período fica melhor?" }] });
  const r = await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(r, "responder");
  assert.equal(fakes.sent.length, 1);
  assert.match(fakes.sent[0].text, /clona seus anúncios/);
  const out = (await repo.list("wa_messages")).filter((m) => m.direction === "out");
  assert.equal(out.length, 1);
  assert.equal(out[0].author, "sdr-bot");
  // A IA recebeu a agenda real e a conversa.
  const ctx = fakes.calls[0];
  assert.equal(ctx.slots[0].at, FIRST_SLOT);
  assert.equal(ctx.conversation.at(-1).who, "LEAD");
  assert.equal(ctx.sdrName, "Manuela");
});

test("firstReply: conversa sem NENHUMA mensagem nossa liga a descoberta; template já enviado desliga #R-011", async () => {
  // Lead escreveu primeiro (clique do form): descoberta antes de agendar.
  const repo = await world({ messages: [{ direction: "in", text: "Oi, quero saber mais sobre a LeverAds", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Isso ajudaria na sua operação?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Oi, quero saber mais sobre a LeverAds" } });
  assert.equal(fakes.calls[0].firstReply, true);

  // 1º toque (template) já saiu: conversa em andamento, sem descoberta de novo.
  const repo2 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii, Rafael. Recebi seu diagnóstico aqui. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, vamos agendar?" }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "ajudaria sim" } });
  assert.equal(fakes2.calls[0].firstReply, false);
});

test("walk-in: conversa sem lead vira card preenchido pelo prefill e o robô atende #R-094", async () => {
  const repo = await world({ messages: [] });
  // Conversa de um número DESCONHECIDO (sem lead): só thread + mensagem dele.
  await repo.create("wa_threads", { id: "5532988887777", phone: "5532988887777", saas: "leverads", name: "José Larino Souza" });
  const texto = "Oi, me chamo José Larino e quero saber mais sobre a LeverAds. Resumo da minha operação: segmento - Autopeças, contas no ML/Shopee - 3 a 5 contas, anúncios na maior conta - 500 a 2 mil.";
  await repo.create("wa_messages", { id: "wk1", thread: "5532988887777", direction: "in", text: texto, at: ISO("2026-08-19T12:59:00Z") });
  // leadQuestions do produto ganham os rótulos usados no prefill.
  await repo.update("products", "leverads", { leadQuestions: [
    { key: "niche", label: "Nicho", options: [{ value: "autopecas", label: "Autopeças" }] },
    { key: "accounts", label: "Contas", options: [{ value: "3-5", label: "3 a 5 contas" }] },
    { key: "listings", label: "Anúncios", options: [{ value: "500-2000", label: "500 a 2 mil" }] },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Isso ajudaria na sua operação?" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5532988887777", text: texto, id: "wk1" } });
  assert.equal(r, "responder");
  const novo = (await repo.list("leads")).find((l) => l.phone === "5532988887777");
  assert.ok(novo, "lead do walk-in criado");
  assert.equal(novo.name, "José Larino");
  assert.equal(novo.niche, "autopecas");
  assert.equal(novo.accounts, "3-5");
  assert.equal(novo.listings, "500-2000");
  assert.equal(novo.source, "WhatsApp · chegou direto");
  assert.equal((await repo.get("wa_threads", "5532988887777")).leadId, novo.id);
  assert.equal(fakes.sent.length, 1);
});

test("walk-in: cliente da casa e robô de loja NÃO viram lead #R-094", async () => {
  const repo = await world({ messages: [] });
  await repo.create("customers", { id: "C1", name: "Cliente", phone: "41911112222" });
  await repo.create("wa_threads", { id: "5541911112222", phone: "5541911112222", saas: "leverads", name: "Cliente" });
  await repo.create("wa_messages", { id: "wk2", thread: "5541911112222", direction: "in", text: "oi, preciso de suporte", at: ISO("2026-08-19T12:59:00Z") });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541911112222", text: "oi, preciso de suporte", id: "wk2" } }), null);

  await repo.create("wa_threads", { id: "5541933334444", phone: "5541933334444", saas: "leverads", name: "Loja X" });
  await repo.create("wa_messages", { id: "wk3", thread: "5541933334444", direction: "in", text: "Loja X agradece seu contato. Como podemos ajudar?", at: ISO("2026-08-19T12:59:00Z") });
  assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541933334444", text: "Loja X agradece seu contato. Como podemos ajudar?", id: "wk3" } }), "auto-reply");
  assert.equal((await repo.list("leads")).filter((l) => l.id !== "L1").length, 0, "nenhum lead novo criado");
  assert.equal(fakes.calls.length, 0);
});

test("auto-atendimento de loja na 1ª resposta: silêncio, sem gastar IA #R-008", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii, Rafael. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:58:00Z") },
    { direction: "in", text: "MAF Imports agradece seu contato. Como podemos ajudar? Para facilitar informe os 7 últimos números do chassi.", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "auto-reply");
  assert.equal(fakes.calls.length, 0);
  assert.equal(fakes.sent.length, 0);
  // Gente de verdade escrevendo depois segue o fluxo normal.
  await repo.create("wa_messages", { id: "mX", thread: "5541999990000", leadId: "L1", direction: "in", text: "oi, tem interesse sim", at: ISO("2026-08-19T13:05:00Z") });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito" }] });
  assert.equal(await brainOf(repo, fakes2).handleInbound({ message: { from: "5541999990000", text: "oi, tem interesse sim", id: "mX" } }), "responder");
});

test("remarcar: confirmação CURTA, sem repetir sócio e lembrete #R-035", async () => {
  const repo = await world({
    lead: { stage: "Call agendada", callAt: "2026-08-19T16:00", email: "r@x.com", callUrl: "https://meet.google.com/abc", closer: "pl" },
    messages: [{ direction: "in", text: "pode remarcar para amanhã às 9h?", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "remarcar", horario: SLOT1 }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "remarcar");
  assert.match(fakes.sent[0].text, /remarcado então pra amanhã \(20\/08\) às 9h/);
  assert.match(fakes.sent[0].text, /convite atualizado/);
  assert.ok(!/sócio/.test(fakes.sent[0].text), "remarcação não repete o bloco do sócio");
  assert.equal((await repo.get("leads", "L1")).callAt, SLOT1);
});

test("trava de beco: interesse respondido sem pergunta ganha a oferta do par; adiamento não #R-031", async () => {
  // Caso Daniel: "Opa sim" → afirmação solta. O motor emenda a oferta.
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Opa sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, nosso especialista mostra a ferramenta funcionando na prática" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Opa sim" } });
  assert.equal(fakes.sent.length, 2);
  assert.match(fakes.sent[1].text, /qual fica melhor pra você\?/);
  assert.match(fakes.sent[1].text, /às \d/);

  // Horários JÁ oferecidos: repescagem curta, sem re-listar.
  const repo2 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "pode ser sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Maravilha, vai ser uma ótima conversa" }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "pode ser sim" } });
  // Sem "algum dos horários que te passei" (frase proibida, Leo 17/09): os horários vão escritos.
  assert.match(fakes2.sent.at(-1).text, /^Fica melhor amanhã às 8h ou às 10h\?$/);

  // Lead ADIANDO ("vou pensar e te falo"): resposta sem pergunta passa sem empurrão.
  const repo3 = await world({ messages: [
    { direction: "in", text: "vou pensar e depois te falo", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes3 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Tranquilo, fico no aguardo" }] });
  await brainOf(repo3, fakes3).handleInbound({ message: { from: "5541999990000", text: "vou pensar e depois te falo" } });
  assert.equal(fakes3.sent.length, 1);
  assert.ok(!/qual fica melhor/.test(fakes3.sent[0].text));
});

test("oferta fantasma: 'os horários que te passei' sem ter passado vira a oferta real #R-029", async () => {
  // Caso Gabriel (25/08): retomada é template SEM horário, e a IA respondeu
  // citando horários que nunca existiram.
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Gabriel, tudo bem? Vamos retomar nossa conversa sobre a LeverAds? Me dá um ok aqui, por favor", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "Ola tudo bem e com você ?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: [
    "Tudo certo por aqui também",
    "Conseguimos retomar a demonstração amanhã, algum dos horários que te passei encaixa?",
  ] }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Ola tudo bem e com você ?" } });
  const textos = fakes.sent.map((s) => s.text);
  assert.ok(!textos.some((t) => /que te passei/i.test(t)), "a frase mentirosa não sai");
  // "Ola tudo bem" não é interesse: a oferta real cai pela trava de qualificação e fica a descoberta (Leo, 17/09).
  assert.equal(textos.at(-1), "Isso ajudaria na sua operação hoje?");
  assert.equal(textos[0], "Tudo certo por aqui também", "o resto da resposta é preservado");
  assert.ok((await repo.get("leads", "L1")).sdrLog.fakeOfferGuardAt);

  // Lead que JÁ engajou ("sim, tenho interesse"): a oferta de verdade entra no lugar da fantasma.
  const repo2 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Gabriel, tudo bem? Vamos retomar nossa conversa sobre a LeverAds? Me dá um ok aqui, por favor", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "Sim, tenho interesse", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito", "Algum dos horários que te passei encaixa?"] }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Sim, tenho interesse" } });
  assert.match(fakes2.sent.at(-1).text, /Consigo .*às \d/, "entra a oferta de verdade");
});

test("horário JÁ oferecido antes: a referência é legítima e passa #R-029", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "vou ver aqui", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Tranquilo! Algum dos horários que te passei encaixa?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "vou ver aqui" } });
  assert.match(fakes.sent[0].text, /que te passei/i);
  assert.equal((await repo.get("leads", "L1")).sdrLog?.fakeOfferGuardAt, undefined);
});

test("dia solto sem hora vira oferta concreta (o mais cedo primeiro) #R-031", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "sim, ajudaria", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Conseguimos retomar a demonstração amanhã, o que acha?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "sim, ajudaria" } });
  const ultima = fakes.sent.at(-1).text;
  assert.match(ultima, /às \d/, "sai com hora escrita");
  // Hoje está bloqueado no mundo padrão do teste: a oferta começa amanhã às 9h.
  assert.match(fakes.sent.map((x) => x.text).join(" "), /amanhã às 8h/);
});

test("resposta que já traz hora não é mexida #R-031", async () => {
  const repo = await world({ messages: [
    { direction: "in", text: "sim, quero", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito! Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "sim, quero" } });
  assert.equal(fakes.sent.length, 1);
  assert.match(fakes.sent[0].text, /amanhã às 8h ou às 10h/);
});

test("afiliado da Shopee: robô não agenda, desmarca o que estava marcado e chama gente #R-016", async () => {
  // Caso Judite (25/08): marcou call, depois disse que era afiliada, e o robô
  // manteve o horário "pro especialista avaliar".
  const repo = await world({
    lead: { stage: "Call agendada", callAt: SLOT1, closer: "pl", callUrl: "https://meet.google.com/abc" },
    messages: [{ direction: "in", text: "Não querida sou afilhado da shopee etc", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Nosso especialista confirma se a ferramenta se aplica" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Não querida sou afilhado da shopee etc" } });
  assert.equal(r, "afiliado");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt || "", "", "a call foi desmarcada e o horário liberado");
  assert.ok(lead.sdrLog.affiliateGuardAt);
  assert.ok(lead.sdrLog.handoffAt, "robô sai da conversa");
  assert.match(fakes.sent[0].text, /conta PRÓPRIA/);
  const alerts = await repo.list("wa_alerts");
  assert.match(alerts[0].text, /AFILIADO/);
  // Não repete o desmarque nas mensagens seguintes.
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "ok" }] });
  assert.notEqual(await brainOf(repo, fakes2).handleInbound({ message: { from: "5541999990000", text: "entendi" } }), "afiliado");
});

test("vendedor com conta própria na Shopee NÃO é confundido com afiliado #R-016", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "tenho loja própria na shopee e no ML, pode ser às 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "tenho loja própria na shopee e no ML, pode ser às 9h" } });
  assert.equal(r, "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, SLOT1);
});

test("horário preenchido no meio do caminho: pede desculpa e diz que outro cliente pegou #R-028", async () => {
  // Caso Gabriel (25/08): escolheu um horário que NÓS oferecemos, outro lead
  // pegou antes, e ele ouviu "Esse horário não consigo" seco.
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "as 9h fica melhor", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  await repo.create("leads", { id: "busy", saas: "leverads", name: "Outro", phone: "41988880000", stage: "Call agendada", closer: "pl", callAt: SLOT1, createdAt: ISO("2026-08-19T10:00:00Z") });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Esse horário não consigo, mas tenho amanhã às 11h" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "as 9h fica melhor" } });
  const texto = fakes.sent.map((x) => x.text).join(" ");
  assert.ok(!/não consigo/i.test(texto), "a recusa seca não sai");
  assert.match(texto, /preenchido por outro cliente/);
  assert.match(texto, /desculpa/i);
  assert.match(texto, /às \d/, "já vem com horário novo");
  assert.ok((await repo.get("leads", "L1")).sdrLog.slotTakenGuardAt);
});

test("hora pedida que nunca esteve na lista: 'às 15h não tenho vaga' + o par real, sem culpar outro cliente #R-028 #R-041", async () => {
  // Raio-x 28/10 (Everton "pode ser às 12hs?", Sérgio "oito da noite"): a
  // desculpa "acabou de ser preenchido" saía sobre horário que ninguém ofereceu.
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "as 15h fica melhor", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Esse horário não consigo, mas tenho amanhã às 9h" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "as 15h fica melhor" } });
  const texto = fakes.sent.map((x) => x.text).join(" ");
  assert.ok(!/preenchido por outro cliente/.test(texto), "sem desculpa inventada");
  assert.match(texto, /Às 15h não tenho vaga\. Consigo amanhã às 8h ou às 10h/);
});

test("re-oferta determinística (hora pedida sem vaga no dia): a verdade com o dia, sem a desculpa de outro cliente #R-020 #R-028", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-19T09:00" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "pode ser 9h" } }), "reoferta");
  assert.match(fakes.sent[0].text, /^Hoje às 9h não tenho vaga\. Consigo amanhã às 8h/);
  assert.doesNotMatch(fakes.sent[0].text, /preenchido por outro cliente/);
});

test("oferta só em hora cheia; hora quebrada só quando o LEAD pede #R-023", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "sim, quero ver", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "sim, quero ver" } });
  // A trava de beco emenda a oferta: tem que vir em hora cheia.
  const ofertado = fakes.sent.map((x) => x.text).join(" ");
  assert.ok(!/\dh30/.test(ofertado), `oferta não usa hora quebrada: ${ofertado}`);
  // O PAR que a IA recebeu também é de hora cheia.
  for (const s of fakes.calls[0].suggestedPair) assert.ok(s.at.endsWith(":00"), `par sugerido em hora cheia: ${s.at}`);
  // Mas a lista COMPLETA (pra agendar o que o lead pedir) mantém as quebradas.
  // Leo, 29/10: a IA só vê os :30 quando o lead pede hora quebrada.
  assert.ok(fakes.calls[0].slots.length > 0 && fakes.calls[0].slots.every((s) => s.at.endsWith(":00")), "sem pedido, a lista da IA é só hora cheia");
});

test("lead que pede hora quebrada é agendado nela #R-023", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "consigo só 13h30", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-20T13:30" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "consigo só 13h30" } });
  assert.equal(r, "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-20T13:30");
});

test("trava de preço: resposta da IA com valor fora da base vira a resposta oficial (só a base de R$500) #R-050", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "O plano Escala sai por R$ 497 por mês, fechado?" }] });
  const r = await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(r, "preco-travado");
  assert.equal(fakes.sent.length, 1);
  assert.ok(!/497|Escala/.test(fakes.sent[0].text));
  assert.match(fakes.sent[0].text, /planos são variáveis.*necessidades da sua operação.*a partir de R\$500 mensais.*garantia agressiva sobre o valor de investimento/);
  assert.ok(!/às \d/.test(fakes.sent[0].text), "resposta de preço não re-oferece horário");
  assert.ok((await repo.get("leads", "L1")).sdrLog.priceGuardAt);
});

test("PRICE_RX: pega valor escrito de todo jeito e deixa passar contagem de anúncios, minutos e hora #R-050", () => {
  for (const t of ["R$ 299", "299 reais", "a partir de 300", "1.500 por mês", "custa 2 mil reais", "12x de 250",
    "quinhentos reais", "10% de desconto", "no plano Escala", "sai por R$ 1.200,00", "fica em torno de 800,00", "R$ mil"]) {
    assert.ok(PRICE_RX.test(t), `devia travar: ${t}`);
  }
  for (const t of ["clona 200 anúncios", "a demonstração leva 30 minutos", "cerca de 20 contas", "amanhã às 14h",
    "escalar a operação", "fica em 2 contas", "12 anúncios por dia"]) {
    assert.ok(!PRICE_RX.test(t), `não devia travar: ${t}`);
  }
});

test("preço pela 2ª vez: robô explica os planos e puxa pra call, sem número, sem gente e sem prometer valor por aqui #R-051", async () => {
  const repo = await world({
    lead: { sdrLog: { priceGuardAt: ISO("2026-08-19T12:31:00Z") } },
    messages: [
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com as necessidades da sua operação: primeiro a gente entende o seu cenário.", at: ISO("2026-08-19T12:31:00Z") },
      { direction: "in", text: "só me diz a faixa de preço pra ver a viabilidade", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  // Mesmo que a IA ainda peça gente, o motor manda a explicação e segue.
  const fakes = makeFakes({ decisions: [{ acao: "humano", motivoHumano: "insistiu no preço" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "só me diz a faixa de preço pra ver a viabilidade" } });
  assert.equal(r, "preco-explicado");
  assert.equal(fakes.sent.length, 1);
  const t = fakes.sent[0].text;
  assert.match(t, /planos diferentes/);
  assert.match(t, /só fecha na conversa com o especialista/);
  assert.ok(!leaksPrice(t) && /a partir de R\$500 mensais/.test(t), `explicação só com a base: ${t}`);
  assert.match(t, /Consigo .* ou .*, qual fica melhor/, "puxa pra call com os 2 horários reais");
  assert.equal((await repo.list("wa_alerts")).length, 0, "2ª vez não chama gente");
  const lead = await repo.get("leads", "L1");
  assert.ok(lead.sdrLog.priceExplainedAt);
  assert.ok(!lead.sdrLog.handoffAt);
});

test("preço pela 2ª vez com call já marcada: aponta pra call marcada em vez de oferecer horário #R-051", async () => {
  const repo = await world({
    lead: { stage: "Call agendada", callAt: "2026-08-20T10:00", sdrLog: { priceGuardAt: ISO("2026-08-19T12:31:00Z") } },
    messages: [
      { direction: "in", text: "qual o valor?", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com as necessidades da sua operação.", at: ISO("2026-08-19T12:31:00Z") },
      { direction: "in", text: "me passa o preço antes da call", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Claro!" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "me passa o preço antes da call" } });
  assert.equal(r, "preco-explicado");
  assert.match(fakes.sent[0].text, /Na nossa conversa de amanhã \(20\/08\) às 10h o especialista já te mostra o plano certo e o valor/);
  assert.ok(!/Consigo/.test(fakes.sent[0].text));
});

test("preço pela 3ª vez: gente assume, o alerta manda levar pra call e o robô não promete valor por aqui #R-051", async () => {
  const repo = await world({
    lead: { sdrLog: { priceGuardAt: ISO("2026-08-19T12:31:00Z"), priceExplainedAt: ISO("2026-08-19T12:41:00Z") } },
    messages: [
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com as necessidades da sua operação.", at: ISO("2026-08-19T12:31:00Z") },
      { direction: "in", text: "só me diz a faixa", at: ISO("2026-08-19T12:40:00Z") },
      { direction: "out", author: "sdr-bot", text: "Te explico o porquê: a gente tem planos diferentes, por isso o valor a gente só fecha na conversa com o especialista.", at: ISO("2026-08-19T12:41:00Z") },
      { direction: "in", text: "sem preço eu não marco nada", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Entendo, quer marcar?" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "sem preço eu não marco nada" } });
  assert.equal(r, "preco-humano");
  const alerts = await repo.list("wa_alerts");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /valor exato segue só na call/);
  assert.ok(!/fala de valor/.test(alerts[0].text));
  assert.equal(fakes.sent.length, 1);
  assert.ok(!/valor|pre[çc]o|te falo/i.test(fakes.sent[0].text), `ponte sem promessa de valor: ${fakes.sent[0].text}`);
  const lead = await repo.get("leads", "L1");
  assert.ok(lead.sdrLog.handoffAt && lead.sdrLog.priceHandoffAt);
});

test("lead pede preço e escolhe horário na mesma mensagem: agendar vence a escada de preço #R-034 #R-051", async () => {
  const repo = await world({
    lead: { sdrLog: { priceGuardAt: ISO("2026-08-19T12:31:00Z") } },
    messages: [
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com as necessidades da sua operação.", at: ISO("2026-08-19T12:31:00Z") },
      { direction: "in", text: "ok, pode ser 9h, e o preço me fala na call então", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "ok, pode ser 9h, e o preço me fala na call então" } });
  assert.equal(r, "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, SLOT1);
});


test("agendar com horário da lista: card vai pra etapa de call pelo caminho canônico, com confirmação comprovada e Meet automático #R-035", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(r, "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.stage, "Call agendada");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.closer, "pl");
  assert.equal(lead.callConfirmed, false);
  // Movimento canônico: activity de stage registrada.
  const stageActs = (await repo.list("activities")).filter((a) => a.type === "stage");
  assert.equal(stageActs.length, 1);
  assert.equal(stageActs[0].meta.to, "Call agendada");
  // Confirmação enxuta (Leo, 23/08) e com a data cravada (Leo, 24/08):
  // combinado + sócio + lembrete, sem re-descrever a demo e sem pedir e-mail.
  assert.match(fakes.sent[0].text, /Perfeito Rafael, agendado então pra amanhã \(20\/08\) às 9h/);
  assert.ok(!/entrar nas suas contas/.test(fakes.sent[0].text), "a gente não entra nas contas do lead");
  assert.match(fakes.sent[0].text, /sócio/);
  assert.deepEqual(fakes.meets, ["L1"]);
});

// SDR de quem agendou (Leo, 07/12/2026): a call marcada pelo robô deixa o lead
// com o "Robô SDR" de dono, pra separar o que o robô agenda do que a Manuela e a
// Ana agendam ligando.
const TIME_COM_ROBO = [
  { id: "ana", name: "Ana", roles: ["sdr"] },
  { id: "sdr", name: "Manuela", roles: ["sdr"] },
  { id: "pl", name: "Jonathan", roles: ["closer"], compLevel: 2 },
  { id: "robo-sdr", name: "Robô SDR", roles: [], bot: true },
];

test("agendar pelo robô: o SDR (owner) do lead passa a ser o Robô SDR; a remarcação na mesma etapa não mexe no SDR", async () => {
  const repo = await world({ users: TIME_COM_ROBO, lead: { owner: "ana" }, messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "agendar");
  let lead = await repo.get("leads", "L1");
  assert.equal(lead.stage, "Call agendada");
  assert.equal(lead.owner, "robo-sdr");
  // a activity segue com o autor interno do robô: é por ele que os placares separam robô de gente
  assert.equal((await repo.list("activities")).find((a) => a.type === "stage").author, "sdr-bot");
  // alguém do time trocou o SDR na mão depois: o robô remarcando (mesma etapa) não toma o card de volta
  await repo.update("leads", "L1", { owner: "sdr" });
  lead = await repo.get("leads", "L1");
  await bookCall(repo, { lead, product: await repo.get("products", "leverads"), at: "2026-08-21T10:00", closer: "pl", now: NOW });
  lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, "2026-08-21T10:00");
  assert.equal(lead.owner, "sdr");
});

test("agendar pelo robô sem o usuário do Robô SDR na base: o SDR do lead fica como estava", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.stage, "Call agendada");
  assert.equal(lead.owner, "sdr");
});

test("card com o Robô SDR de dono: a IA responde em nome da persona do robô, nunca de \"Robô\" #R-001", async () => {
  const repo = await world({
    users: TIME_COM_ROBO.filter((u) => u.id !== "ana"),
    lead: { owner: "robo-sdr", stage: "Call agendada", callAt: SLOT1, closer: "pl" },
    messages: [{ direction: "in", text: "como funciona a demonstração?", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Na call o especialista te mostra ao vivo." }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "como funciona a demonstração?" } });
  assert.equal(fakes.calls.length, 1);
  assert.equal(fakes.calls[0].sdrName, "Manuela");
});

test("agendar com horário INVENTADO: nada é marcado, re-oferta determinística #R-020", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-19T09:00" }] });
  const r = await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(r, "reoferta");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.stage, "Qualificando");
  assert.equal(lead.callAt || "", "");
  assert.match(fakes.sent[0].text, /amanhã às 8h/);
});

test("humano: alerta quente + transição curta, e o robô fica calado até gente falar #R-080", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "esse part number 123 puxa?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "humano", motivoHumano: "dúvida técnica de part number", mensagem: "Boa! Vou chamar nosso especialista de autopeças aqui pra te responder certinho." }] });
  const brain = brainOf(repo, fakes);
  assert.equal(await brain.handleInbound(INBOUND), "humano");
  const alerts = await repo.list("wa_alerts");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /part number/);
  assert.equal(fakes.sent.length, 1);
  assert.ok((await repo.get("leads", "L1")).sdrLog.handoffAt);
  // Próxima mensagem do lead: sem humano na conversa, o robô espera.
  assert.equal(await brain.handleInbound({ message: { from: "5541999990000", text: "e aí?" } }), "waiting-human");
  assert.equal(fakes.calls.length, 1, "a IA não é chamada de novo no handoff pendente");
});

test("gente falou há pouco na conversa: o robô não fala por cima #R-080", async () => {
  const repo = await world({
    messages: [
      { direction: "out", author: "leonardo", text: "deixa comigo", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "in", text: "ok", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "human-active");
  assert.equal(fakes.calls.length, 0);
});

test("horário das SDRs: o robô daqui também espera a vez da dona, sem carimbar a decisão #R-125", async () => {
  // 19/08/2026 10:00 de Brasília (quarta): a Manuela é a dona desde 09:05.
  const lead = { sdrTeam: { out: { at: ISO("2026-08-19T12:05:00Z"), by: "sdr" }, window: { from: ISO("2026-08-19T12:05:00Z"), by: "sdr", via: "out" } } };
  const msgs = [{ direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") }];
  const repo = await world({ lead, messages: msgs, sdrBot: { teamHours: true } });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "team-hold");
  assert.equal(fakes.calls.length, 0);
  assert.equal((await repo.get("wa_threads", "5541999990000")).brain, undefined, "sem carimbo: a varredura volta nela");
  // Sem a regra no produto, o robô é o de antes.
  const antes = makeFakes();
  await brainOf(await world({ lead, messages: msgs }), antes).handleInbound(INBOUND);
  assert.equal(antes.calls.length, 1);
});

test("e-mail que aparece na mensagem entra no cadastro do lead #R-096", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "meu email é rafa@loja.com.br", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, convite indo!", email: "rafa@loja.com.br" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal((await repo.get("leads", "L1")).email, "rafa@loja.com.br");
});

test("teto diário por conversa: depois de 15 mensagens do robô, vira handoff com alerta #R-082", async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({
    direction: "out", author: "sdr-bot", text: "msg " + i, at: ISO(`2026-08-19T0${Math.min(9, i % 10)}:0${i % 6}:00Z`),
  }));
  const repo = await world({ messages: [...many, { direction: "in", text: "hmm", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes();
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "cap");
  assert.equal(fakes.calls.length, 0);
  assert.equal((await repo.list("wa_alerts")).length, 1);
});

test("remarcar: callAt antigo já passado vai pro histórico e o GPS segue o horário novo #R-035", async () => {
  const repo = await world({
    lead: { stage: "Call agendada", callAt: "2026-08-18T10:00", closer: "pl", callConfirmed: true },
    messages: [{ direction: "in", text: "consegui não, pode ser 9h amanhã?", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "remarcar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(r, "remarcar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.stage, "Call agendada");
  assert.equal(lead.callConfirmed, false, "confirmação é do horário novo");
  assert.deepEqual(lead.callHistory, [{ at: "2026-08-18T10:00", closer: "pl" }]);
  assert.equal(lead.nextActionAt, new Date("2026-08-20T09:00:00-03:00").toISOString());
});

test("desmarcar: call sai da agenda de verdade, Meet cancelado, time avisado e pergunta antes de oferecer horários #R-036", async () => {
  // Caso 24/08: lead avisou que não ia conseguir, o robô aceitou de boca,
  // deixou o callAt de pé e o lembrete de 1h ainda disparou depois.
  const repo = await world({
    lead: { stage: "Call agendada", callAt: "2026-08-19T16:00", closer: "pl", callConfirmed: true, callUrl: "https://meet.google.com/abc", meetEventId: "ev1" },
    messages: [{ direction: "in", text: "não vou conseguir hoje, entro em contato pra reagendar", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "desmarcar" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "não vou conseguir hoje, entro em contato pra reagendar" } });
  assert.equal(r, "desmarcar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt || "", "", "callAt limpo: lembrete de 1h/10min não dispara mais");
  assert.equal(lead.stage, "Qualificando", "card volta pro funil pelo caminho canônico");
  assert.equal(lead.callConfirmed, false);
  assert.ok(!(lead.callHistory || []).length, "call futura cancelada não vira histórico de call feita");
  const stageActs = (await repo.list("activities")).filter((a) => a.type === "stage");
  assert.equal(stageActs.length, 1);
  assert.equal(stageActs[0].meta.to, "Qualificando");
  // Resposta: confirma a desmarcação e pede consentimento, sem horários.
  assert.equal(fakes.sent.length, 2);
  assert.match(fakes.sent[0].text, /já desmarquei aqui/);
  assert.equal(fakes.sent[1].text, "Você gostaria de remarcar?");
  assert.doesNotMatch(fakes.sent.map((s) => s.text).join(" "), /às \d/);
  assert.equal(lead.sdrLog.reschedule.status, "pending");
  // Convite do Meet cancelado e alerta pro time.
  assert.deepEqual(fakes.meetCancels, ["L1"]);
  const alerts = await repo.list("wa_alerts");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /Desmarcou a call de hoje \(19\/08\) às 16h/);
});

test("desmarcar sem call marcada: nada a cancelar, a resposta segue o fluxo comum #R-036", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "hoje não consigo falar", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "desmarcar", mensagem: "Tranquilo, quando ficar bom me chama aqui" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "hoje não consigo falar" } });
  assert.equal(r, "responder");
  assert.equal(fakes.meetCancels.length, 0);
  assert.equal((await repo.get("leads", "L1")).stage, "Qualificando");
  assert.equal((await repo.list("wa_alerts")).length, 0);
});

test("lead fora da região do SDR (ganho) ou com opt-out: o cérebro não age #R-090", async () => {
  const repo1 = await world({ lead: { stage: "Ganho", customerId: "c1" }, messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const f1 = makeFakes();
  assert.equal(await brainOf(repo1, f1).handleInbound(INBOUND), null);
  const repo2 = await world({ lead: { whatsappOptOut: true }, messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const f2 = makeFakes();
  assert.equal(await brainOf(repo2, f2).handleInbound(INBOUND), null);
  assert.equal(f1.calls.length + f2.calls.length, 0);
});

test("IA quebrada não derruba nada: vira log + um alerta espaçado #R-095", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes();
  fakes.anthropic.sdrDecide = async () => { throw new Error("provider caiu"); };
  const brain = brainOf(repo, fakes);
  assert.equal(await brain.handleInbound(INBOUND), "error");
  assert.equal((await repo.list("wa_alerts")).length, 1);
  assert.equal(await brain.handleInbound(INBOUND), "error");
  assert.equal((await repo.list("wa_alerts")).length, 1, "alerta de erro não empilha (janela de 6h)");
});

test("bookCall direto: exige etapa de call no funil #R-035", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "x", funnel: [{ stage: "Novo", kind: "novo" }] });
  const product = await repo.get("products", "x");
  const lead = await repo.create("leads", { id: "L9", saas: "x", stage: "Novo" });
  await assert.rejects(() => bookCall(repo, { lead, product, at: "2026-08-19T12:00", closer: "c" }), /funil sem etapa de call/);
});

test("nota de voz é transcrita antes da decisão: áudio com horário vira agendamento #R-093", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "🎤 áudio", media: { kind: "audio", id: "MID1", mime: "audio/ogg" }, at: ISO("2026-08-19T12:59:00Z") }] });
  await repo.create("wa_media", { id: "m1", mime: "audio/ogg", data: Buffer.from("a".repeat(2048)).toString("base64") });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const transcriber = { configured: () => true, transcribe: async () => "pode ser 9h então" };
  const brain = makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, autoCallMeet: fakes.autoCallMeet, transcriber,
    log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {},
  });
  assert.equal(await brain.handleInbound(INBOUND), "agendar");
  // A IA viu o texto transcrito, não o "🎤 áudio"…
  assert.match(fakes.calls[0].conversation.at(-1).text, /\[áudio\] pode ser 9h/);
  // …e o transcript ficou gravado na mensagem (conversa legível pra sempre).
  const msg = (await repo.list("wa_messages")).find((m) => m.media?.kind === "audio");
  assert.equal(msg.transcript, "pode ser 9h então");
});

test("sem transcrição configurada, o áudio segue como áudio (e o prompt manda pra humano) #R-093 #R-081", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "🎤 áudio", media: { kind: "audio", id: "MID1" }, at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "humano", motivoHumano: "áudio sem transcrição" }] });
  const transcriber = { configured: () => false, transcribe: async () => { throw new Error("não chega aqui"); } };
  const brain = makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, autoCallMeet: fakes.autoCallMeet, transcriber,
    log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {},
  });
  assert.equal(await brain.handleInbound(INBOUND), "humano");
  assert.match(fakes.calls[0].conversation.at(-1).text, /áudio/);
});

test("modo teste: com conversationTest, a IA conversa com lead INTERNO; lead real fica de fora #R-090", async () => {
  const repo = await world({
    sdrBot: { conversation: false, conversationTest: true },
    lead: { internal: true },
    messages: [{ direction: "in", text: "como funciona?", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "A gente clona seus anúncios, quer ver ao vivo?" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "responder");

  // Lead REAL com só o modo teste ligado: intocado.
  const repo2 = await world({
    sdrBot: { conversation: false, conversationTest: true },
    messages: [{ direction: "in", text: "como funciona?", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const f2 = makeFakes();
  assert.equal(await brainOf(repo2, f2).handleInbound(INBOUND), null);
  assert.equal(f2.calls.length, 0);

  // E o inverso: produção ligada NÃO conversa com lead interno (teste não vaza).
  const repo3 = await world({
    sdrBot: { conversation: true, conversationTest: false },
    lead: { internal: true },
    messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const f3 = makeFakes();
  assert.equal(await brainOf(repo3, f3).handleInbound(INBOUND), null);
});

test("dor de origem chega na IA com o foco certo (clone × OEM) #R-013", async () => {
  const repo = await world({
    lead: { sourcePain: "B" },
    messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Entendo, conta banida trava tudo mesmo." }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.deepEqual(fakes.calls[0].pain, { code: "B", label: "Conta banida, precisa anunciar em conta nova", mode: "clone" });

  const repo2 = await world({
    lead: { sourcePain: "OEM" },
    messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "O OEM monta o anúncio pelo código da peça." }] });
  await brainOf(repo2, f2).handleInbound(INBOUND);
  assert.equal(f2.calls[0].pain.mode, "oem");
});

test("saudação com timer de 6h: conversa quente proíbe 'Oi' de novo; fria libera #R-004", async () => {
  // Quente: última troca 2 min antes da mensagem nova.
  const repo = await world({
    messages: [
      { direction: "out", author: "sdr-bot", text: "Posso te mostrar segunda?", at: ISO("2026-08-19T12:57:00Z") },
      { direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Fica melhor 13h ou 13h30?" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(fakes.calls[0].canGreet, false);
  assert.ok(fakes.calls[0].gapMin < 10);

  // Fria: última troca 8h antes.
  const repo2 = await world({
    messages: [
      { direction: "out", author: "sdr-bot", text: "Posso te mostrar segunda?", at: ISO("2026-08-19T04:50:00Z") },
      { direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Oi, Rafael! Retomamos?" }] });
  await brainOf(repo2, f2).handleInbound(INBOUND);
  assert.equal(f2.calls[0].canGreet, true);
});

test("convite de demonstração não se repete: a IA recebe o aviso quando ele já saiu #R-005", async () => {
  const repo = await world({
    messages: [
      { direction: "out", author: "sdr-bot", text: "Posso te mostrar a ferramenta funcionando ao vivo na segunda?", at: ISO("2026-08-19T12:50:00Z") },
      { direction: "in", text: "pode ser de tarde?", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Tenho 13h ou 13h30, qual fica melhor?" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(fakes.calls[0].demoOffered, true);

  const repo2 = await world({ messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "..." }] });
  await brainOf(repo2, f2).handleInbound(INBOUND);
  assert.equal(f2.calls[0].demoOffered, false);
});

test("rajada de mensagens: só o disparo da ÚLTIMA responde, lendo a conversa inteira #R-091", async () => {
  const repo = await world({
    messages: [
      { direction: "in", text: "olá", at: ISO("2026-08-19T12:58:50Z") },
      { direction: "in", text: "me ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Que bom! Quer ver funcionando ao vivo?" }] });
  const brain = brainOf(repo, fakes);
  // O disparo da PRIMEIRA mensagem acorda do debounce e vê que chegou mais nova: aborta.
  assert.equal(await brain.handleInbound({ message: { from: "5541999990000", text: "olá", id: "m1" } }), "superseded");
  assert.equal(fakes.calls.length, 0);
  // O disparo da ÚLTIMA responde, com a rajada inteira no contexto.
  assert.equal(await brain.handleInbound({ message: { from: "5541999990000", text: "me ajudaria sim", id: "m2" } }), "responder");
  assert.equal(fakes.calls.length, 1);
  assert.equal(fakes.sent.length, 1);
  const convo = fakes.calls[0].conversation;
  assert.equal(convo.at(-2).text, "olá");
  assert.equal(convo.at(-1).text, "me ajudaria sim");
});

test("o template do 1º toque conta como pitch feito: a IA recebe a proibição de re-listar #R-005", async () => {
  const repo = await world({
    messages: [
      { direction: "out", author: "sdr-bot", text: "Oiii, Rafael. A LeverAds cria o anúncio completo da sua autopeça só com o OEM (part number): fotos, título de 200 caracteres, descrição e compatibilidade inteira. Isso ajudaria?", at: ISO("2026-08-19T12:50:00Z") },
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "O especialista fecha o plano na demonstração. Segunda 9h ou 9h30?" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(fakes.calls[0].demoOffered, true, "pitch do template detectado, mesmo sem a palavra demonstração");
});

test("horário já oferecido não se repete: a IA recebe o aviso quando a agenda já foi passada #R-025", async () => {
  const repo = await world({
    messages: [
      { direction: "out", author: "sdr-bot", text: "Consigo te mostrar na segunda às 9h ou às 9h30, qual fica melhor?", at: ISO("2026-08-19T12:50:00Z") },
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Depende da operação. Algum dos horários que te passei encaixa?" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(fakes.calls[0].slotsOffered, true);

  const repo2 = await world({ messages: [{ direction: "in", text: "oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "..." }] });
  await brainOf(repo2, f2).handleInbound(INBOUND);
  assert.equal(f2.calls[0].slotsOffered, false);
});

test("resposta longa quebra em até 3 envios em sequência; direta segue em um só #R-003", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "me explica tudo", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Boa! Te explico rapidinho.", "Você digita o OEM e recebe o anúncio pronto.", "Quer ver ao vivo?"] }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.equal(fakes.sent.length, 3);
  assert.match(fakes.sent[0].text, /Te explico/);
  assert.match(fakes.sent[2].text, /ao vivo/);
  const out = (await repo.list("wa_messages")).filter((m) => m.direction === "out");
  assert.equal(out.length, 3, "cada parte vira uma mensagem separada na conversa");
});

test("confirmação de agendamento enxuta: sem re-descrever a demo e sem pedir e-mail #R-035", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  const text = fakes.sent[0].text;
  assert.match(text, /Perfeito Rafael, agendado então pra amanhã \(20\/08\) às 9h/);
  assert.ok(!/\bcall\b/i.test(text), "a palavra call nunca chega no lead");
  assert.match(text, /sócio/);
  assert.match(text, /lembrete/);
  assert.ok(!/demonstraç/.test(text), "não re-descreve a demonstração");
  assert.ok(!/e-mail/.test(text), "não pede e-mail (vem do formulário)");
});

test("digitando… aparece pro lead enquanto a IA pensa e entre as partes #R-095", async () => {
  const repo = await world({ messages: [{ id: "in9", direction: "in", text: "me explica", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Parte um.", "Parte dois, faz sentido pra você?"] }] });
  const typed = [];
  fakes.wa.sendTyping = async (id) => { typed.push(id); };
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "me explica", id: "in9" } });
  assert.ok(typed.length >= 2, "digitando ao pensar + reaceso entre as partes");
  assert.ok(typed.every((id) => id === "in9"));
  assert.equal(fakes.sent.length, 2);
});

test("confirmação avisa do convite por e-mail SÓ quando o card tem e-mail #R-035 #R-096", async () => {
  const repo = await world({
    lead: { email: "rafa@loja.com.br" },
    messages: [{ direction: "in", text: "pode ser 9h", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.match(fakes.sent[0].text, /o convite vai chegar no seu e-mail/);
});

// ── Carimbo da decisão + varredura de mensagem sem decisão (16/09) ─────────
// O disparo do webhook morre com o processo (deploy no meio do debounce): a
// resposta sumia sem alerta. Agora toda decisão carimba thread.brain e o
// poller retoma o que ficou sem carimbo.
const TID = "5541999990000";

test("carimbo: toda mensagem tratada deixa id + ação em thread.brain (inclusive silêncio) #R-097", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "ok", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "silencio" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: TID, text: "ok", id: "m1" } });
  assert.equal(r, "silencio");
  const t = await repo.get("wa_threads", TID);
  assert.equal(t.brain.msgId, "m1");
  assert.equal(t.brain.action, "silencio");
  assert.equal(t.brain.at, NOW.toISOString());
});

test("carimbo: disparo superado pela rajada NÃO carimba (quem carimba é o disparo da última mensagem) #R-097", async () => {
  const repo = await world({ messages: [
    { direction: "in", text: "oi tudo bem", at: ISO("2026-08-19T12:58:00Z") },
    { direction: "in", text: "sim como faço?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes();
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: TID, text: "oi tudo bem", id: "m1" } });
  assert.equal(r, "superseded");
  assert.equal((await repo.get("wa_threads", TID)).brain, undefined);
  assert.equal(fakes.calls.length, 0);
});

test("varredura: mensagem recebida há 3 min sem carimbo é retomada sem debounce e respondida #R-091", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Vinicius, tudo bem?", at: ISO("2026-08-19T12:56:00Z") },
    { direction: "in", text: "sim como faço?", at: ISO("2026-08-19T12:57:00Z") },
  ] });
  await repo.update("wa_threads", TID, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "sim como faço?", lastInId: "m2" });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Na demonstração o especialista te mostra o passo a passo, qual período fica melhor?" }] });
  let slept = 0;
  const brain = makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, log: { warn: () => {}, info: () => {} }, now: () => NOW,
    replyDelayMs: 0, sleep: async (ms) => { slept += ms; },
  });
  const done = await brain.resumeStalled();
  assert.deepEqual(done, [{ thread: TID, action: "responder" }]);
  assert.equal(slept, 0, "retomada não dorme o debounce");
  assert.equal(fakes.sent.length, 1);
  assert.match(fakes.sent[0].text, /passo a passo/);
  assert.equal((await repo.get("wa_threads", TID)).brain.msgId, "m2");
  // Segundo passe: já carimbada, nada a retomar.
  assert.deepEqual(await brain.resumeStalled(), []);
  assert.equal(fakes.calls.length, 1);
});

test("varredura: ignora mensagem fresca (o webhook ainda está tratando), já carimbada, velha demais ou com a vez do lado de cá #R-091", async () => {
  const mk = async (patch) => {
    const repo = await world({ messages: [{ direction: "in", text: "sim", at: ISO("2026-08-19T12:57:00Z") }] });
    await repo.update("wa_threads", TID, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "sim", lastInId: "m1", ...patch });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, qual período fica melhor?" }] });
    return { done: await brainOf(repo, fakes).resumeStalled(), fakes };
  };
  assert.deepEqual((await mk({ lastAt: ISO("2026-08-19T12:59:40Z") })).done, [], "20s atrás: ainda é do webhook");
  assert.deepEqual((await mk({ brain: { msgId: "m1", action: "silencio" } })).done, [], "já decidida");
  assert.deepEqual((await mk({ lastAt: ISO("2026-08-19T09:00:00Z") })).done, [], "4h atrás: fora da janela");
  assert.deepEqual((await mk({ lastDir: "out" })).done, [], "última fala é nossa");
  assert.deepEqual((await mk({ lastInId: "" })).done, [], "thread antiga sem lastInId");
});

test("varredura: gates continuam valendo na retomada (humano falou há pouco = robô calado, mas carimba) #R-091", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr", text: "Oi, sou a Manuela", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "oi Manuela", at: ISO("2026-08-19T12:57:00Z") },
  ] });
  await repo.update("wa_threads", TID, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "oi Manuela", lastInId: "m2" });
  const fakes = makeFakes();
  const done = await brainOf(repo, fakes).resumeStalled();
  assert.deepEqual(done, [{ thread: TID, action: "human-active" }]);
  assert.equal(fakes.sent.length, 0);
  assert.equal((await repo.get("wa_threads", TID)).brain.msgId, "m2");
});

test("mesma mensagem em tratamento (IA lenta): segundo disparo é ignorado, sem resposta dupla #R-091", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "sim como faço?", at: ISO("2026-08-19T12:57:00Z") }] });
  await repo.update("wa_threads", TID, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "sim como faço?", lastInId: "m1" });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, qual período fica melhor?" }, { acao: "responder", mensagem: "Perfeito, qual período fica melhor?" }] });
  let release;
  const gate = new Promise((r) => { release = r; });
  const slowAi = { configured: () => true, sdrDecide: async (ctx) => { await gate; return fakes.anthropic.sdrDecide(ctx); } };
  const brain = makeSdrBrain({ repo, whatsapp: fakes.wa, anthropic: slowAi, log: { warn: () => {}, info: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {} });
  const first = brain.handleInbound({ message: { from: TID, text: "sim como faço?", id: "m1" } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await brain.resumeStalled(), [{ thread: TID, action: "inflight" }]);
  release();
  assert.equal(await first, "responder");
  assert.equal(fakes.sent.length, 1);
  assert.equal((await repo.get("wa_threads", TID)).brain.action, "responder");
});


// ── Ajustes do Leo, 17/09 ────────────────────────────────────────────────────
test("trava de duração: '20 minutos' sai da conversa; o '5 minutos' do pitch OEM fica #R-060", async () => {
  assert.equal(stripDuration("É uma conversa de 20 minutos no Google Meet, nosso especialista roda um código OEM seu ao vivo"), "É uma conversa no Google Meet, nosso especialista roda um código OEM seu ao vivo");
  assert.match(stripDuration("Dura cerca de 20 minutos Juan, te espero hoje às 10h então?"), /^A duração vai de acordo com o que você quiser ver Juan, te espero hoje às 10h então\?$/);
  assert.equal(stripDuration("A LeverAds cria o anúncio em menos de 5 minutos, quer ver na demonstração?"), "A LeverAds cria o anúncio em menos de 5 minutos, quer ver na demonstração?");
  assert.equal(stripDuration("Combinado, te chamo aqui em 10 minutos"), "Combinado, te chamo aqui em 10 minutos"); // sem contexto de conversa/demonstração, não mexe

  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Opa sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: [
    "É uma conversa de 20 minutos no Google Meet, nosso especialista roda um código OEM seu ao vivo",
    "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?",
  ] }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Opa sim" } });
  assert.equal(fakes.sent[0].text, "É uma conversa no Google Meet, nosso especialista roda um código OEM seu ao vivo");
  assert.ok(!fakes.sent.some((s) => /minutos/.test(s.text)));
});

test("celular × computador: a pergunta 'celular ou computador?' sai; lead no celular ouve a dica do computador por perto #R-061", async () => {
  assert.equal(stripDeviceAsk("Perfeito, te espero às 13h. Você vai entrar pelo celular ou pelo computador?"), "Perfeito, te espero às 13h.");
  const lead = { stage: "Call agendada", callAt: "2026-08-19T16:00", closer: "pl" };
  const repo = await world({ lead, messages: [
    { direction: "out", author: "sdr-bot", text: "Oi Pedro! Está tudo certo pra nossa conversa hoje às 16h?", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "Pode ser pelo celular ?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Pode sim Pedro, é só acessar o link pelo celular", "Consegue entrar por ele?"] }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Pode ser pelo celular ?" } });
  const textos = fakes.sent.map((s) => s.text);
  assert.equal(textos[0], "Pode sim Pedro, é só acessar o link pelo celular");
  assert.match(textos[1], /computador por perto/);
  assert.ok(!textos.some((t) => /celular ou pelo computador/i.test(t)));

  // IA perguntando por onde entra: a pergunta é podada e o resto segue.
  const repo2 = await world({ lead, messages: [
    { direction: "out", author: "sdr-bot", text: "Oi Pedro! Está tudo certo pra nossa conversa hoje às 16h?", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "Confirmado", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito Pedro, te espero às 16h", "Você vai entrar pelo celular ou pelo computador?"] }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Confirmado" } });
  assert.deepEqual(fakes2.sent.map((s) => s.text), ["Perfeito Pedro, te espero às 16h"]);
});

test("lead nega a conversa marcada: gente confere; o robô só avisa que vai confirmar (callAt em UTC é lido no relógio BRT) #R-037", async () => {
  // Caso Renan (16/09): callAt gravado "…T13:00:00.000Z" (= 10h BRT). O lembrete dizia 13h.
  const repo = await world({ lead: { stage: "Call agendada", callAt: "2026-08-19T13:00:00.000Z", closer: "pl" }, messages: [
    { direction: "out", author: "sdr-bot", text: "Oi Rafael! Está tudo certo pra nossa conversa hoje às 13h?", at: ISO("2026-08-19T11:17:00Z") },
    { direction: "in", text: "Olá, bom dia.\nNão tenho call as 13:00…", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Entendi Rafael, aqui constava nossa conversa hoje às 13h", "Sem problemas, algum dos horários que te passei encaixa pra você?"] }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Olá, bom dia.\nNão tenho call as 13:00…" } });
  assert.equal(r, "nega-call-humano");
  assert.deepEqual(fakes.sent.map((s) => s.text), ["Rafael, deixa eu confirmar aqui com o especialista e já te retorno"]);
  const alerts = await repo.list("wa_alerts");
  assert.ok(alerts.some((a) => /nega a conversa marcada \(hoje \(19\/08\) às 10h\)/.test(a.text)), JSON.stringify(alerts.map((a) => a.text)));
  assert.ok((await repo.get("leads", "L1")).sdrLog.handoffAt);
});

test("descoberta antes do horário: a mensagem do form não é interesse; oferta e agendamento esperam o lead responder #R-011", async () => {
  const form = "Oi, me chamo Eduardo e quero saber mais sobre o Lever Ads. Minha operação: Autopeças, 1 conta contas, Até 500 anúncios ativos.";
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consegue me dizer se hoje você replica esses anúncios manualmente?", at: ISO("2026-08-12T12:00:00Z") },
    { direction: "in", text: form, at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: [
    "Oi Eduardo, tudo certo?",
    "Vi que agora você mencionou autopeças, sua operação hoje é de eletrônicos ou autopeças?",
    "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?",
  ] }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: form } });
  assert.equal(fakes.calls[0].engaged, false);
  const textos = fakes.sent.map((s) => s.text);
  assert.equal(textos.length, 2);
  assert.ok(!textos.some((t) => /às \d/.test(t)), "sem horário antes da descoberta");
  assert.match(textos.at(-1), /eletrônicos ou autopeças\?$/);

  // IA tentando AGENDAR sem o lead ter engajado: vira descoberta, nada é marcado.
  const repo2 = await world({ messages: [{ direction: "in", text: "Oi", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Oi" } });
  assert.equal(r, "responder");
  assert.equal((await repo2.get("leads", "L1")).callAt, undefined);
  assert.equal(fakes2.sent.at(-1).text, "Isso ajudaria na sua operação hoje?");

  // Lead que respondeu "sim" está engajado: a oferta passa.
  const repo3 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes3 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito", "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?"] }] });
  await brainOf(repo3, fakes3).handleInbound({ message: { from: "5541999990000", text: "Ajudaria sim" } });
  assert.equal(fakes3.calls[0].engaged, true);
  assert.equal(fakes3.sent.at(-1).text, "Consigo amanhã às 8h ou às 10h, qual fica melhor pra você?");
});

test("mais cedo primeiro: oferta que pula a primeira vaga de amanhã sem o lead pedir é reescrita com o par sugerido #R-022", async () => {
  const msgs = [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ];
  const repo = await world({ messages: msgs });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito Leonardo, nosso especialista pode te mostrar isso na prática", "Consigo amanhã às 11h ou amanhã às 13h, qual fica melhor pra você?"] }] });
  await brainOf(repo, fakes).handleInbound({ message: { id: "m2", from: "5541999990000", text: "Ajudaria sim" } });
  assert.equal(fakes.sent[1].text, "Consigo amanhã às 8h ou às 10h, qual fica melhor pra você?");
  assert.ok((await repo.get("leads", "L1")).sdrLog.earliestGuardAt);
  const thread = await repo.get("wa_threads", "5541999990000");
  assert.deepEqual(thread.brain.pair, ["amanhã às 8h", "amanhã às 10h"]);
  assert.equal(thread.brain.slots[0], "amanhã às 8h");

  // Lead pediu período/dia: a oferta da IA fica como está.
  const repo2 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "sim, mas só amanhã de tarde", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Combinado", "Consigo amanhã às 14h ou amanhã às 16h, qual fica melhor pra você?"] }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "sim, mas só amanhã de tarde" } });
  assert.equal(fakes2.sent[1].text, "Consigo amanhã às 14h ou às 16h, qual fica melhor pra você?");
});

test("horário já oferecido = só oferta de verdade: lembrete e confirmação com hora não contam #R-025", async () => {
  const repo = await world({ lead: { stage: "Call agendada", callAt: "2026-08-19T16:00", closer: "pl" }, messages: [
    { direction: "out", author: "sdr-bot", text: "Perfeito Rafael, agendado então pra hoje (19/08) às 16h. Te chamo aqui um pouco antes com o lembrete!", at: ISO("2026-08-19T11:00:00Z") },
    { direction: "out", author: "sdr-bot", text: "Oi Rafael! Está tudo certo pra nossa conversa hoje às 16h?", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "vão mandar o link?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Sim, o link chega por aqui um pouco antes, combinado?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "vão mandar o link?" } });
  assert.equal(fakes.calls[0].slotsOffered, false);

  const repo2 = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo hoje às 13h ou hoje às 15h, qual fica melhor pra você?", at: ISO("2026-08-19T12:00:00Z") },
    { direction: "in", text: "vou ver aqui", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Tranquilo, me avisa?" }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "vou ver aqui" } });
  assert.equal(fakes2.calls[0].slotsOffered, true);
});

test("gente escreveu no meio da fala do robô: o resto das partes é descartado #R-092", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito", "Nosso especialista te mostra na prática", "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?"] }] });
  const orig = fakes.wa.sendText;
  fakes.wa.sendText = async (to, text) => {
    const r = await orig(to, text);
    if (fakes.sent.length === 1) await repo.create("wa_messages", { id: "h1", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "out", author: "leonardo", text: "Bom dia Rafael, tudo bem?", at: new Date(NOW.getTime() + 1000).toISOString() });
    return r;
  };
  const r = await brainOf(repo, fakes).handleInbound({ message: { id: "m2", from: "5541999990000", text: "Ajudaria sim" } });
  assert.equal(r, "abortado");
  assert.equal(fakes.sent.length, 1);
});

test("agenda SDR: sem pedido do lead, modelo não oferece nem agenda D+2, mesmo com amanhã cheio #R-022", async () => {
  for (const decision of [
    { acao: "agendar", horario: "2026-08-21T14:00" },
    { acao: "responder", mensagem: "Consigo sexta às 14h, pode ser?" },
    { acao: "responder", mensagem: "Consigo sexta, pode ser?" },
  ]) {
    const repo = await world({ messages: [{ direction: "in", text: "Sim, quero", at: ISO("2026-08-19T12:59:00Z") }] });
    await repo.create("agenda_blocks", { id: "full", user: "pl", recur: "once", date: "2026-08-20", allDay: true });
    const fakes = makeFakes({ decisions: [decision] });
    await brainOf(repo, fakes).handleInbound(INBOUND);
    assert.deepEqual(fakes.calls[0].slots, []);
    assert.ok(!(await repo.get("leads", "L1")).callAt);
    assert.deepEqual(fakes.meets, []);
    assert.doesNotMatch(fakes.sent.map((x) => x.text).join(" "), /sexta|21\/08/);
    assert.match(fakes.sent.at(-1).text, /Qual outra data/);
  }
});

test("agenda SDR: pedido de sexta persiste quando o cliente escolhe a hora na mensagem seguinte #R-032", async () => {
  const repo = await world({ messages: [
    { direction: "in", text: "Só consigo sexta, tem às 14h?", at: ISO("2026-08-19T12:55:00Z") },
    { direction: "out", author: "sdr-bot", text: "Consigo sexta às 14h ou sexta às 16h, qual fica melhor?", at: ISO("2026-08-19T12:57:00Z") },
    { direction: "in", text: "14h", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-21T14:00" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-21T14:00");
  assert.ok(fakes.calls[0].slots.every((s) => s.at.startsWith("2026-08-21T")));
});

test("agenda SDR: áudio pedindo data posterior libera só o dia transcrito antes de montar a lista #R-032 #R-093", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "🎤 áudio", media: { kind: "audio", id: "MID1", mime: "audio/ogg" }, at: ISO("2026-08-19T12:59:00Z") }] });
  await repo.create("wa_media", { id: "m1", mime: "audio/ogg", data: Buffer.from("a".repeat(2048)).toString("base64") });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-21T14:00" }] });
  const brain = makeSdrBrain({ repo, whatsapp: fakes.wa, anthropic: fakes.anthropic,
    transcriber: { configured: () => true, transcribe: async () => "Amanhã não consigo, pode ser sexta às 14h?" },
    log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {},
  });
  assert.equal(await brain.handleInbound(INBOUND), "agendar");
  assert.equal(fakes.calls[0].offerDate, "2026-08-21");
  assert.equal(fakes.calls[0].requestedDate, true);
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-21T14:00");
});

test("agenda SDR: pedido de sexta não autoriza agendar segunda por conta própria #R-032", async () => {
  const repo = await world({ messages: [
    { direction: "in", text: "Pode ser sexta às 14h?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-24T14:00" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "reoferta");
  assert.ok(!(await repo.get("leads", "L1")).callAt);
  assert.doesNotMatch(fakes.sent[0].text, /segunda/);
});

const RESCHEDULE_PENDING = { status: "pending", afterMessageId: "m2", at: "2026-08-19T12:57:00Z" };
const rescheduleMessages = (reply) => [
  { direction: "in", text: "Pode ser sexta às 14h", at: ISO("2026-08-19T12:50:00Z") },
  { direction: "in", text: "não vou poder comparecer", at: ISO("2026-08-19T12:57:00Z") },
  { direction: "out", author: "sdr-bot", text: "Já desmarquei aqui. Você gostaria de remarcar?", at: ISO("2026-08-19T12:58:00Z") },
  { direction: "in", text: reply, at: ISO("2026-08-19T12:59:00Z") },
];

test("cancelamento explícito prevalece sobre oferta ou silêncio da IA e não reserva outro horário #R-036", async () => {
  for (const text of ["Pode cancelar o agendamento", "não vou poder comparecer", "Hoje não consigo participar", "Não poderei estar presente", "quero desmarcar a call"]) {
    const repo = await world({ lead: { stage: "Call agendada", callAt: SLOT1, closer: "pl" }, messages: [
      { direction: "in", text, at: ISO("2026-08-19T12:59:00Z") },
    ] });
    await repo.create("app_config", { id: "sdr_slot_holds_leverads", holds: [{ at: SLOT1, leadId: "L1", until: ISO("2026-08-19T14:00:00Z") }] });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?" }] });
    assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "desmarcar", text);
    assert.equal((await repo.get("leads", "L1")).callAt, "");
    assert.equal(fakes.sent.at(-1).text, "Você gostaria de remarcar?");
    assert.doesNotMatch(fakes.sent.map((s) => s.text).join(" "), /às \d/);
    assert.deepEqual((await repo.get("app_config", "sdr_slot_holds_leverads")).holds, []);
    assert.deepEqual(fakes.meetCancels, ["L1"]);
    assert.deepEqual(fakes.meets, []);
  }
});

test("sim à remarcação oferece horários atuais e não confirma uma nova call sozinho #R-036", async () => {
  const repo = await world({ lead: { sdrLog: { reschedule: RESCHEDULE_PENDING } }, messages: rescheduleMessages("Sim, gostaria") });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "remarcacao-oferta");
  const lead = await repo.get("leads", "L1");
  assert.ok(!lead.callAt);
  assert.equal(lead.sdrLog.reschedule.status, "offered");
  assert.match(fakes.sent.at(-1).text, /Consigo amanhã às 8h ou às 10h/);
  assert.doesNotMatch(fakes.sent.at(-1).text, /agendado|sexta/);
  assert.deepEqual(fakes.meets, []);
  const holds = (await repo.get("app_config", "sdr_slot_holds_leverads")).holds;
  assert.equal(holds.length, 2);
  assert.ok(holds.every((h) => h.at.startsWith("2026-08-20T")));
});

test("não ou resposta ambígua não libera horários, mesmo com interesse antigo e IA tentando agendar #R-036", async () => {
  for (const text of ["Não quero remarcar", "Agora não, obrigado", "Não sei ainda", "Obrigado", "Ok", "Quero saber o preço", "Gostaria de saber como funciona"]) {
    const repo = await world({ lead: { sdrLog: { reschedule: RESCHEDULE_PENDING } }, messages: rescheduleMessages(text) });
    const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
    await brainOf(repo, fakes).handleInbound(INBOUND);
    assert.ok(!(await repo.get("leads", "L1")).callAt, text);
    assert.doesNotMatch(fakes.sent.map((s) => s.text).join(" "), /às \d|agendado|Consigo amanhã/);
    assert.deepEqual(fakes.meets, []);
  }
});

test("consentimento por áudio oferece horários e guarda estado mesmo em outra instância do robô #R-036", async () => {
  const messages = rescheduleMessages("");
  messages.at(-1).media = { kind: "audio", id: "MID1" };
  const repo = await world({ lead: { sdrLog: { reschedule: RESCHEDULE_PENDING } }, messages });
  await repo.create("wa_media", { id: "m4", data: Buffer.from("a".repeat(2048)).toString("base64"), mime: "audio/ogg" });
  const fakes = makeFakes({ decisions: [{ acao: "silencio" }] });
  const brain = makeSdrBrain({ repo, whatsapp: fakes.wa, anthropic: fakes.anthropic,
    transcriber: { configured: () => true, transcribe: async () => "Sim, quero remarcar" },
    now: () => NOW, sleep: async () => {}, replyDelayMs: 0, log: { warn() {} },
  });
  assert.equal(await brain.handleInbound(INBOUND), "remarcacao-oferta");
  assert.match(fakes.sent.at(-1).text, /amanhã às 8h/);
  assert.ok(!(await repo.get("leads", "L1")).callAt);
});

test("sem vaga após o sim, pergunta outra data sem abrir dias posteriores sozinho #R-036", async () => {
  const repo = await world({ lead: { sdrLog: { reschedule: RESCHEDULE_PENDING } }, messages: rescheduleMessages("Quero sim") });
  await repo.create("agenda_blocks", { id: "full", user: "pl", recur: "once", date: "2026-08-20", allDay: true });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-21T14:00" }] });
  await brainOf(repo, fakes).handleInbound(INBOUND);
  assert.match(fakes.sent.at(-1).text, /Qual outra data/);
  assert.doesNotMatch(fakes.sent.at(-1).text, /sexta|às \d/);
  assert.ok(!(await repo.get("leads", "L1")).callAt);
});

test("escolha de horário depois do consentimento agenda e encerra o estado de remarcação #R-036", async () => {
  const messages = rescheduleMessages("Pode ser amanhã às 9h");
  messages[2].text = "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor?";
  const repo = await world({ lead: { sdrLog: { reschedule: { ...RESCHEDULE_PENDING, status: "offered" } } }, messages });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.sdrLog.reschedule, null);
  assert.deepEqual(fakes.meets, ["L1"]);
});

test("não querer cancelar e dificuldade com link não cancelam o compromisso #R-036", async () => {
  for (const text of ["Não quero cancelar a reunião", "Não vou cancelar", "Não consigo acessar o link"] ) {
    const repo = await world({ lead: { stage: "Call agendada", callAt: SLOT1 }, messages: [{ direction: "in", text, at: ISO("2026-08-19T12:59:00Z") }] });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Vou te ajudar por aqui" }] });
    await brainOf(repo, fakes).handleInbound(INBOUND);
    assert.equal((await repo.get("leads", "L1")).callAt, SLOT1);
    assert.deepEqual(fakes.meetCancels, []);
  }
});

test("recusa persistida continua sem oferta até o cliente pedir para remarcar #R-036", async () => {
  const declined = { ...RESCHEDULE_PENDING, status: "declined" };
  const repo = await world({ lead: { sdrLog: { reschedule: declined } }, messages: rescheduleMessages("Obrigado") });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Consigo amanhã às 9h, pode ser?" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "remarcacao-aguarda");
  assert.doesNotMatch(fakes.sent.at(-1).text, /às \d/);
  assert.equal((await repo.get("leads", "L1")).sdrLog.reschedule.status, "declined");

  const repo2 = await world({ lead: { sdrLog: { reschedule: declined } }, messages: rescheduleMessages("Quero remarcar, tem sexta?") });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Certo" }] });
  assert.equal(await brainOf(repo2, fakes2).handleInbound(INBOUND), "remarcacao-oferta");
  assert.match(fakes2.sent.at(-1).text, /sexta às 8h/);
  assert.ok(!(await repo2.get("leads", "L1")).callAt);
});

test("aviso de ausência por áudio cancela e pergunta se quer remarcar, sem horários #R-036", async () => {
  const repo = await world({ lead: { stage: "Call agendada", callAt: SLOT1 }, messages: [
    { direction: "in", media: { kind: "audio", id: "MID1" }, at: ISO("2026-08-19T12:59:00Z") },
  ] });
  await repo.create("wa_media", { id: "m1", data: Buffer.from("a".repeat(2048)).toString("base64"), mime: "audio/ogg" });
  const fakes = makeFakes({ decisions: [{ acao: "silencio" }] });
  const brain = makeSdrBrain({ repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, cancelCallMeet: fakes.cancelCallMeet,
    transcriber: { configured: () => true, transcribe: async () => "Não vou poder comparecer" },
    now: () => NOW, sleep: async () => {}, replyDelayMs: 0, log: { warn() {} },
  });
  assert.equal(await brain.handleInbound(INBOUND), "desmarcar");
  assert.ok(!(await repo.get("leads", "L1")).callAt);
  assert.equal(fakes.sent.at(-1).text, "Você gostaria de remarcar?");
  assert.doesNotMatch(fakes.sent.map((s) => s.text).join(" "), /às \d/);
  assert.deepEqual(fakes.meetCancels, ["L1"]);
});

// ── Erro na execução: carimbo com o motivo e UMA retentativa pela varredura (raio-x 30/09) ─

const TID_ERR = "5541999990000";
test("decisão que morre na execução grava o erro no carimbo e a varredura tenta de novo uma vez #R-091 #R-095", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "muito", at: ISO("2026-08-19T12:57:00Z") }] });
  await repo.update("wa_threads", TID_ERR, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "muito", lastInId: "m1" });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito, qual período fica melhor?" }, { acao: "responder", mensagem: "Perfeito, qual período fica melhor?" }] });
  let fail = true;
  const wa = { configured: () => true, sendText: async (to, text) => { if (fail) throw new Error("Meta 500"); fakes.sent.push({ to, text }); return { messageId: "wm_1" }; } };
  const brain = makeSdrBrain({ repo, whatsapp: wa, anthropic: fakes.anthropic, log: { warn: () => {}, info: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {} });
  assert.equal(await brain.handleInbound({ message: { from: TID_ERR, text: "muito", id: "m1" } }), "error");
  const b1 = (await repo.get("wa_threads", TID_ERR)).brain;
  assert.equal(b1.action, "error");
  assert.match(b1.error, /Meta 500/);
  assert.match((await repo.list("wa_alerts"))[0].text, /Meta 500/);
  assert.match((await repo.get("leads", "L1")).sdrLog.brainError, /Meta 500/);
  // Varredura: retenta UMA vez; agora o envio funciona.
  fail = false;
  assert.deepEqual(await brain.resumeStalled(), [{ thread: TID_ERR, action: "responder" }]);
  assert.equal(fakes.sent.length, 1);
  const b2 = (await repo.get("wa_threads", TID_ERR)).brain;
  assert.equal(b2.action, "responder");
  assert.equal(b2.retried, true);
  assert.deepEqual(await brain.resumeStalled(), []);
});

test("erro na retentativa não vira loop: segunda falha fica carimbada e a varredura não insiste #R-091", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "sim", at: ISO("2026-08-19T12:57:00Z") }] });
  await repo.update("wa_threads", TID_ERR, { lastDir: "in", lastAt: ISO("2026-08-19T12:57:00Z"), lastText: "sim", lastInId: "m1" });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Perfeito?" }, { acao: "responder", mensagem: "Perfeito?" }, { acao: "responder", mensagem: "Perfeito?" }] });
  const wa = { configured: () => true, sendText: async () => { throw new Error("Meta 500"); } };
  const brain = makeSdrBrain({ repo, whatsapp: wa, anthropic: fakes.anthropic, log: { warn: () => {}, info: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {} });
  await brain.handleInbound({ message: { from: TID_ERR, text: "sim", id: "m1" } });
  assert.deepEqual(await brain.resumeStalled(), [{ thread: TID_ERR, action: "error" }]);
  assert.equal((await repo.get("wa_threads", TID_ERR)).brain.retried, true);
  assert.deepEqual(await brain.resumeStalled(), []);
  assert.equal(fakes.calls.length, 2);
});

test("teto diário: com alerta há menos de 24h não repete o alerta; com alerta velho, avisa de novo #R-082", async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ direction: "out", author: "sdr-bot", text: "msg " + i, at: ISO(`2026-08-19T0${Math.min(9, i % 10)}:0${i % 6}:00Z`) }));
  const mk = async (capAlertAt) => world({
    lead: { sdrLog: { capAlertAt, handoffAt: capAlertAt } },
    messages: [...many, { direction: "out", author: "sdr", text: "oi, Manuela aqui", at: ISO("2026-08-19T08:30:00Z") }, { direction: "in", text: "hmm", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const recent = await mk(ISO("2026-08-19T08:00:00Z"));
  assert.equal(await brainOf(recent, makeFakes()).handleInbound(INBOUND), "cap");
  assert.equal((await recent.list("wa_alerts")).length, 0);
  const old = await mk(ISO("2026-08-17T08:00:00Z"));
  assert.equal(await brainOf(old, makeFakes()).handleInbound(INBOUND), "cap");
  assert.equal((await old.list("wa_alerts")).length, 1);
});

// ── 21/10: lembrete da manhã estourava o teto e calava o robô no dia da call ─

test("teto conta só a fala: envios do poller (lembrete, toque) não estouram o teto da conversa #R-082", async () => {
  // Agendou na véspera numa conversa longa (12 falas) e recebeu o lembrete da
  // manhã (texto · foto · texto) + a confirmação do lembrete: 16 mensagens do
  // robô em 24h, mas só 12 são conversa.
  const talk = Array.from({ length: 12 }, (_, i) => ({ direction: "out", author: "sdr-bot", text: "fala " + i, at: ISO(`2026-08-18T2${i % 4}:0${i % 6}:00Z`) }));
  const flow = ["Bom dia Rafael, temos um horário reservado hoje", "", "Posso contar com sua presença?", "Perfeito Rafael, o link pra entrar é este"]
    .map((text, i) => ({ direction: "out", author: "sdr-bot", via: "flow", text, at: ISO(`2026-08-19T11:0${i}:00Z`) }));
  const repo = await world({ messages: [...talk, ...flow, { direction: "in", text: "consigo entrar pelo celular?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Consegue sim Rafael" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound(INBOUND), "responder");
  assert.equal((await repo.list("wa_alerts")).length, 0, "sem alerta de teto");
  assert.equal((await repo.get("leads", "L1")).sdrLog?.handoffKind, undefined);
});

test("handoff de teto da manhã não cala a janela da call; fora dela segue calado #R-082 #R-039", async () => {
  // Nicolas (21/10): teto às 08:08 pelo lembrete, pergunta 9 min antes da call
  // das 14h ficou 51 min sem resposta.
  const mk = (callAt, handoffKind = "teto") => world({
    lead: { stage: "Call agendada", callAt, closer: "pl", callUrl: "https://meet.google.com/abc", sdrLog: { handoffAt: ISO("2026-08-19T11:08:00Z"), handoffKind, capAlertAt: ISO("2026-08-19T11:08:00Z") } },
    messages: [{ direction: "in", text: "consigo acessar pelo celular, to na rua", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const naJanela = await mk("2026-08-19T10:10");
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Consegue sim, é só entrar pelo link" }] });
  assert.notEqual(await brainOf(naJanela, fakes).handleInbound(INBOUND), "waiting-human");
  assert.equal(fakes.calls.length, 1, "a IA decide a resposta na janela da call");
  assert.equal(await brainOf(await mk("2026-08-19T16:00"), makeFakes()).handleInbound(INBOUND), "waiting-human", "fora da janela o teto segura");
  assert.equal(await brainOf(await mk("2026-08-19T10:10", "ia"), makeFakes()).handleInbound(INBOUND), "waiting-human", "handoff pedido pela IA segue esperando gente");
});

// ── Raio-x 30/09: hoje na oferta, janela da call, aceite + preço, objeção, motivo do handoff ─

test("hoje entra na oferta espontânea com 2h de folga (10h BRT → primeiro horário hoje às 13h) #R-022", async () => {
  const repo = await world({ todayFree: true, messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Rafael. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Consigo hoje às 13h ou hoje às 15h, qual fica melhor pra você?" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "ajudaria sim" } });
  const ctx = fakes.calls[0];
  assert.equal(ctx.slots[0].at, "2026-08-19T13:00");
  assert.equal(ctx.requestedDate, false);
  assert.equal(ctx.requestedEmpty, false);
  assert.deepEqual(ctx.suggestedPair.map((s) => s.label), ["hoje às 13h", "hoje às 15h"]);
  assert.match(fakes.sent[0].text, /hoje às 13h ou às 15h/);
});

test("pedido do lead sem vaga: a IA recebe requestedEmpty e as alternativas da janela normal #R-032", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Amanhã não consigo. Teria que ser sexta", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  await repo.create("agenda_blocks", { id: "sexta-cheia", users: ["pl"], recur: "once", date: "2026-08-21", allDay: true });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Sexta já lotou, consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Amanhã não consigo. Teria que ser sexta" } });
  assert.equal(r, "responder");
  const ctx = fakes.calls[0];
  assert.equal(ctx.requestedDate, true);
  assert.equal(ctx.requestedEmpty, true);
  assert.equal(ctx.offerDate, "2026-08-21");
  // "Amanhã não consigo": amanhã foi recusado (R-040), então as alternativas
  // pulam pra segunda (sexta cheia, fim de semana fora).
  assert.ok(ctx.slots.length && ctx.slots.every((s) => s.at >= "2026-08-24") && ctx.slots.some((s) => s.at.startsWith("2026-08-24T")), `alternativas da semana seguinte: ${JSON.stringify(ctx.slots.map((s) => s.at))}`);
});

test("janela da call: teto e escada de preço não disparam a minutos da call; lead sozinho na sala recebe resposta na hora, alerta e aviso pro closer #R-039", async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ direction: "out", author: "sdr-bot", text: "msg " + i, at: ISO(`2026-08-19T0${Math.min(9, i % 10)}:0${i % 6}:00Z`) }));
  // Call hoje às 10h BRT (13:00Z); NOW = 13:00Z.
  const repo = await world({
    lead: { stage: "Call agendada", callAt: "2026-08-19T10:00", closer: "pl", callUrl: "https://meet.google.com/abc" },
    messages: [...many,
      { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:00:00Z") },
      { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com a operação", at: ISO("2026-08-19T12:01:00Z") },
      { direction: "in", text: "Estou na sala sozinho, ninguém entrou", at: ISO("2026-08-19T12:59:30Z") }],
  });
  const fakes = makeFakes();
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Estou na sala sozinho, ninguém entrou", id: "m18" } });
  assert.equal(r, "lead-na-sala");
  assert.equal(fakes.calls.length, 0, "não gasta IA");
  assert.match(fakes.sent[0].text, /avisei nosso especialista aqui/);
  const alerts = await repo.list("wa_alerts");
  assert.match(alerts[0].text, /LEAD NA SALA sem especialista/);
  const notes = await repo.list("notifications");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].user, "pl");
  assert.equal(notes[0].type, "call_lead_waiting");
  assert.equal((await repo.get("leads", "L1")).sdrLog.waitingRoomFor, "2026-08-19T10:00");
  // Segunda mensagem na mesma janela: nem teto (15 msgs do robô) nem escada de preço (2ª pergunta) viram handoff.
  await repo.create("wa_messages", { id: "m19", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "in", text: "e o valor?", at: ISO("2026-08-19T12:59:50Z") });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "O especialista te mostra o plano na conversa, já entra" }] });
  assert.equal(await brainOf(repo, fakes2).handleInbound({ message: { from: "5541999990000", text: "e o valor?", id: "m19" } }), "responder");
  assert.equal((await repo.get("leads", "L1")).sdrLog.handoffAt, undefined);
});

test("aceite + pergunta de preço na mesma mensagem: trava o horário primeiro e cola o desvio de preço na confirmação #R-034", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Pode ser as 9h. E qual o valor do serviço?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "O investimento depende da sua operação, primeiro a gente entende o cenário" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Pode ser as 9h. E qual o valor do serviço?" } });
  assert.equal(r, "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.stage, "Call agendada");
  assert.ok(fakes.sent.length >= 2);
  assert.match(fakes.sent.at(-1).text, /Sobre o valor.*a partir de R\$500 mensais/);
  assert.ok(!leaksPrice(fakes.sent.map((s) => s.text).join(" ")), "nenhum número além da base");
  assert.ok(lead.sdrLog.priceGuardAt);
});

test("aceite sem dizer qual + preço: desvio e pergunta 'qual dos dois', sem perder a oferta #R-034", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Certo. E qual valor dos serviços", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "O investimento depende da sua operação" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Certo. E qual valor dos serviços" } });
  assert.equal(r, "preco-aceite-qual");
  assert.equal(fakes.sent.length, 2);
  assert.match(fakes.sent[1].text, /Qual dos dois fica melhor pra você, amanhã às 9h ou às 11h\?/);
  assert.equal((await repo.get("leads", "L1")).callAt, undefined);
});

test("objeção depois de marcar não é silêncio: alerta pra gente responder, uma vez por horário #R-038", async () => {
  const repo = await world({
    lead: { stage: "Call agendada", callAt: SLOT1, closer: "pl" },
    messages: [{ direction: "in", text: "entendi, entao, na verdade acho que nao vou utilizar muito, ja uso upseller que faz tudo isso", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const fakes = makeFakes({ decisions: [{ acao: "silencio" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "entendi, entao, na verdade acho que nao vou utilizar muito, ja uso upseller que faz tudo isso" } }), "silencio");
  const alerts = await repo.list("wa_alerts");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /objeção\/desistência/);
  assert.ok((await repo.get("leads", "L1")).sdrLog.preCallObjectionAt);
});

test("handoff carimba o motivo (handoffKind) e a frase da IA (handoffWhy) #R-080", async () => {
  const repo = await world({ messages: [{ direction: "in", text: "quero falar com uma pessoa", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "humano", mensagem: "Claro, já chamo alguém do time aqui", motivoHumano: "Lead pediu atendimento humano" }] });
  assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "quero falar com uma pessoa" } }), "humano");
  const log = (await repo.get("leads", "L1")).sdrLog;
  assert.equal(log.handoffKind, "ia");
  assert.equal(log.handoffWhy, "Lead pediu atendimento humano");
});

// ── Roteiro Lever OEM (doc do Leo, 05/10/2026) ───────────────────────────────
// Lead de OEM anda num roteiro fixo, sem IA nos passos cobertos: "sim" à
// abordagem → convite + par; horário escolhido → reserva + "posso contar com
// sua presença?"; "sim" → compromisso; preço após a abordagem → oficial + par.

const OEM_M1 = "Oiii Rafael, tudo bem? Recebemos aqui seu interesse, com o Lever OEM você digita o código e recebe o anúncio completo, com fotos, título de 200 caracteres, descrição e compatibilidade, pronto para revisar e publicar no Mercado Livre e Shopee. Isso ajudaria na sua operação?";

test("roteiro OEM · M2: 'sim' à abordagem vira convite + par de horários, sem gastar IA #R-070", async () => {
  const repo = await world({ lead: { sourcePain: "OEM" }, messages: [
    { direction: "out", author: "sdr-bot", text: OEM_M1, at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Sim" } });
  assert.equal(r, "oem-agendamento");
  assert.equal(fakes.calls.length, 0, "passo coberto pelo roteiro não chama a IA");
  assert.equal(fakes.sent.length, 2);
  assert.equal(fakes.sent[0].text, "Maravilha Rafael. Pelo que você me passou no formulário, faz sentido te mostrar a plataforma. A demonstração é focada na operação de autopeças e principalmente em ganhar escala na criação dos anúncios com compatibilidade através do OEM.");
  assert.match(fakes.sent[1].text, /^Tenho agenda para amanhã às 8h ou às \d{1,2}h\. Qual funciona melhor para você\?$/);
  assert.ok((await repo.get("leads", "L1")).sdrLog.oemScriptAt);
  // Lead multi-contas com o mesmo "sim" segue pela IA (o roteiro é só do OEM).
  const repo2 = await world({ lead: { sourcePain: "B" }, messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii, Rafael. A LeverAds te ajuda a gerenciar múltiplas contas. Isso ajudaria na sua operação hoje?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Que bom!", "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?"] }] });
  await brainOf(repo2, f2).handleInbound({ message: { from: "5541999990000", text: "Sim" } });
  assert.equal(f2.calls.length, 1);
});

test("roteiro OEM · M3: horário escolhido reserva a call e pergunta pela presença (3 balões, com a duração do roteiro) #R-070 #R-060", async () => {
  const repo = await world({ lead: { sourcePain: "OEM" }, messages: [
    { direction: "out", author: "sdr-bot", text: OEM_M1, at: ISO("2026-08-19T12:40:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:45:00Z") },
    { direction: "out", author: "sdr-bot", text: "Tenho agenda para amanhã às 9h ou amanhã às 11h. Qual funciona melhor para você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "9h", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "9h" } });
  assert.equal(r, "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.sdrLog.presenceAskedFor, SLOT1);
  assert.equal(fakes.sent.length, 3);
  assert.equal(fakes.sent[0].text, "Perfeito, Rafael. Ficou então para amanhã (20/08) às 9h.");
  assert.match(fakes.sent[1].text, /^É uma conversa rápida, em torno de 30\/40 minutos/);
  assert.equal(fakes.sent[2].text, "Vou deixar esse horário reservado para você. Posso contar com sua presença?");
});

test("roteiro OEM · M4: 'sim' à presença vira o compromisso (computador, decisor, lembrete); o 'ok' seguinte é silêncio #R-070 #R-017 #R-084", async () => {
  const repo = await world({
    lead: { sourcePain: "OEM", stage: "Call agendada", callAt: SLOT1, closer: "pl", sdrLog: { presenceAskedFor: SLOT1 } },
    messages: [
      { direction: "out", author: "sdr-bot", text: "Vou deixar esse horário reservado para você. Posso contar com sua presença?", at: ISO("2026-08-19T12:50:00Z") },
      { direction: "in", text: "sim", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const brain = brainOf(repo, fakes);
  const r = await brain.handleInbound({ message: { from: "5541999990000", text: "sim" } });
  assert.equal(r, "oem-compromisso");
  assert.equal(fakes.calls.length, 0);
  assert.equal(fakes.sent.length, 3);
  assert.equal(fakes.sent[0].text, "Combinado então Rafael. Se possível, acesse pelo computador ou notebook para conseguir visualizar melhor todos os detalhes, ok?");
  assert.equal(fakes.sent[1].text, "E, se tiver mais alguém envolvido na decisão, pode convidar para participar também. Assim conseguimos tirar todas as dúvidas de uma vez.");
  assert.equal(fakes.sent[2].text, "Te envio o acesso e um lembrete antes da reunião. Até lá!");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.sdrLog.presenceConfirmedFor, SLOT1);
  assert.equal(lead.callConfirmed, undefined, "a positiva do dia da call continua sendo pedida às 8h");
  // "ok" ao fecho: nada a dizer.
  await repo.create("wa_messages", { id: "m9", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "in", text: "ok", at: ISO("2026-08-19T13:00:30Z") });
  const r2 = await brain.handleInbound({ message: { from: "5541999990000", text: "ok" } });
  assert.equal(r2, "silencio");
  assert.equal(fakes.sent.length, 3);
  // Ressalva junto com o sim ("sim, mas preciso remarcar") fica com a IA.
  const repo2 = await world({
    lead: { sourcePain: "OEM", stage: "Call agendada", callAt: SLOT1, closer: "pl", sdrLog: { presenceAskedFor: SLOT1 } },
    messages: [{ direction: "in", text: "sim, mas talvez precise remarcar", at: ISO("2026-08-19T12:59:00Z") }],
  });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "Tranquilo, me avisa que eu remarco" }] });
  await brainOf(repo2, f2).handleInbound({ message: { from: "5541999990000", text: "sim, mas talvez precise remarcar" } });
  assert.equal(f2.calls.length, 1);
});

test("roteiro OEM · preço depois da abordagem: resposta oficial + o par de horários, uma vez, sem IA #R-072", async () => {
  const repo = await world({ lead: { sourcePain: "OEM" }, messages: [
    { direction: "out", author: "sdr-bot", text: OEM_M1, at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "qual o valor?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "qual o valor?" } });
  assert.equal(r, "oem-preco");
  assert.equal(fakes.calls.length, 0);
  assert.equal(fakes.sent.length, 2);
  assert.equal(fakes.sent[0].text, "O investimento depende da sua operação e das suas necessidades. Na demonstração, nosso especialista entende melhor o seu cenário e apresenta os planos e valores mais adequados para o momento da sua empresa.");
  assert.match(fakes.sent[1].text, /^Tenho agenda para amanhã às 8h ou às \d{1,2}h\. Qual funciona melhor para você\?$/);
  assert.ok((await repo.get("leads", "L1")).sdrLog.priceGuardAt);
  // Aceite + preço na mesma mensagem com horários já na mesa: o horário trava primeiro.
  const repo2 = await world({ lead: { sourcePain: "OEM" }, messages: [
    { direction: "out", author: "sdr-bot", text: OEM_M1, at: ISO("2026-08-19T12:40:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:45:00Z") },
    { direction: "out", author: "sdr-bot", text: "Tenho agenda para amanhã às 9h ou amanhã às 11h. Qual funciona melhor para você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "pode ser 9h, qual o valor?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "sobre o valor..." }] });
  const r2 = await brainOf(repo2, f2).handleInbound({ message: { from: "5541999990000", text: "pode ser 9h, qual o valor?" } });
  assert.equal(r2, "agendar");
  assert.equal((await repo2.get("leads", "L1")).callAt, SLOT1);
  assert.match(f2.sent.at(-1).text, /^O investimento depende da sua operação/);
});

// ── Roteiro Lever Price (copy do Leo, 08/10/2026) ────────────────────────────
// Mesmo esqueleto do OEM com a copy própria; o pitch é dito UMA vez (M1), a M2
// só acrescenta o DRE e os horários, a M3 só reserva (2 balões), a M4 é a do
// OEM. Preço depois da abordagem fala do VOLUME de anúncios, sem número.

const PRICE_M1 = "Oiii Rafael, tudo bem? Recebemos aqui seu interesse, com o Lever Price você cadastra uma vez só o custo, a margem e o imposto de cada produto e, a partir daí, tudo acontece de forma automática: a plataforma confere seus anúncios no Mercado Livre 24 horas por dia, a cada minuto, mantém seu lucro dentro do esperado e ainda coloca seus produtos nas melhores promoções do ML: relâmpago, campanhas como Black Friday e 10.10, rebate e, quando não tem nenhuma delas, cria a promoção do vendedor pra seu anúncio nunca ficar fora de oferta. Isso ajudaria na sua operação?";

test("roteiro PRICE · M2: 'sim' à abordagem vira convite com o DRE + par de horários, sem IA e sem repetir o pitch #R-071", async () => {
  const repo = await world({ lead: { sourcePain: "PRICE", niche: "moda" }, messages: [
    { direction: "out", author: "sdr-bot", text: PRICE_M1, at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Sim" } });
  assert.equal(r, "price-agendamento");
  assert.equal(fakes.calls.length, 0, "passo coberto pelo roteiro não chama a IA");
  assert.equal(fakes.sent.length, 2);
  assert.equal(fakes.sent[0].text, "Maravilha Rafael. Pelo que você me passou no formulário, faz sentido te mostrar isso rodando na prática, inclusive o DRE que a plataforma gera a partir das suas vendas.");
  assert.ok(!/margem|promoç|24 horas/.test(fakes.sent[0].text), "a M2 não repete o pitch da M1");
  assert.match(fakes.sent[1].text, /^Tenho agenda para amanhã às 8h ou às \d{1,2}h\. Qual funciona melhor para você\?$/);
  const log = (await repo.get("leads", "L1")).sdrLog;
  assert.ok(log.priceScriptAt);
  assert.equal(log.oemScriptAt, undefined);
});

test("roteiro PRICE · M3: horário escolhido reserva em 2 balões e pergunta pela presença; M4 é a mesma do OEM #R-071", async () => {
  const repo = await world({ lead: { sourcePain: "PRICE" }, messages: [
    { direction: "out", author: "sdr-bot", text: PRICE_M1, at: ISO("2026-08-19T12:40:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:45:00Z") },
    { direction: "out", author: "sdr-bot", text: "Tenho agenda para amanhã às 9h ou amanhã às 11h. Qual funciona melhor para você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "9h", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: SLOT1 }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "9h" } });
  assert.equal(r, "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, SLOT1);
  assert.equal(lead.sdrLog.presenceAskedFor, SLOT1);
  assert.equal(fakes.sent.length, 2);
  assert.equal(fakes.sent[0].text, "Perfeito, Rafael. Ficou então para amanhã (20/08) às 9h. É uma conversa rápida, em torno de 30/40 minutos, direto na plataforma.");
  assert.equal(fakes.sent[1].text, "Vou deixar esse horário reservado para você. Posso contar com sua presença?");
  // M4: o "sim" à presença vira o compromisso do OEM (não fala de produto).
  const repo2 = await world({
    lead: { sourcePain: "PRICE", stage: "Call agendada", callAt: SLOT1, closer: "pl", sdrLog: { presenceAskedFor: SLOT1 } },
    messages: [
      { direction: "out", author: "sdr-bot", text: "Vou deixar esse horário reservado para você. Posso contar com sua presença?", at: ISO("2026-08-19T12:50:00Z") },
      { direction: "in", text: "sim", at: ISO("2026-08-19T12:59:00Z") },
    ],
  });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const r2 = await brainOf(repo2, f2).handleInbound({ message: { from: "5541999990000", text: "sim" } });
  assert.equal(r2, "price-compromisso");
  assert.equal(f2.calls.length, 0);
  assert.equal(f2.sent.length, 3);
  assert.equal(f2.sent[0].text, "Combinado então Rafael. Se possível, acesse pelo computador ou notebook para conseguir visualizar melhor todos os detalhes, ok?");
  assert.equal((await repo2.get("leads", "L1")).sdrLog.presenceConfirmedFor, SLOT1);
});

test("roteiro PRICE · preço depois da abordagem: fala do volume de anúncios, sem número, e leva o par de horários #R-072 #R-071", async () => {
  const repo = await world({ lead: { sourcePain: "PRICE" }, messages: [
    { direction: "out", author: "sdr-bot", text: PRICE_M1, at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "a IA não deveria falar" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "quanto custa?" } });
  assert.equal(r, "price-preco");
  assert.equal(fakes.calls.length, 0);
  assert.equal(fakes.sent.length, 2);
  assert.equal(fakes.sent[0].text, "O investimento depende do volume de anúncios da sua operação. Na demonstração, nosso especialista entende melhor o seu cenário e apresenta o plano mais adequado para o momento da sua empresa.");
  assert.ok(!leaksPrice(fakes.sent[0].text), "nenhum número além da base");
  assert.match(fakes.sent[1].text, /^Tenho agenda para amanhã às 8h ou às \d{1,2}h\. Qual funciona melhor para você\?$/);
  assert.ok((await repo.get("leads", "L1")).sdrLog.priceGuardAt);
  // Aceite + preço na mesma mensagem: o horário trava e a resposta de preço é a do Price.
  const repo2 = await world({ lead: { sourcePain: "PRICE" }, messages: [
    { direction: "out", author: "sdr-bot", text: PRICE_M1, at: ISO("2026-08-19T12:40:00Z") },
    { direction: "in", text: "Sim", at: ISO("2026-08-19T12:45:00Z") },
    { direction: "out", author: "sdr-bot", text: "Tenho agenda para amanhã às 9h ou amanhã às 11h. Qual funciona melhor para você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "pode ser 9h, qual o valor?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const f2 = makeFakes({ decisions: [{ acao: "responder", mensagem: "sobre o valor..." }] });
  const r2 = await brainOf(repo2, f2).handleInbound({ message: { from: "5541999990000", text: "pode ser 9h, qual o valor?" } });
  assert.equal(r2, "agendar");
  assert.equal((await repo2.get("leads", "L1")).callAt, SLOT1);
  assert.match(f2.sent.at(-1).text, /^O investimento depende do volume de anúncios/);
  // A IA citou valor num lead de PRICE: a trava troca pela resposta do Price.
  const repo3 = await world({ lead: { sourcePain: "PRICE" }, messages: [
    { direction: "out", author: "sdr-bot", text: PRICE_M1, at: ISO("2026-08-19T12:40:00Z") },
    { direction: "in", text: "e como funciona a margem secundária?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const f3 = makeFakes({ decisions: [{ acao: "responder", mensagem: "O plano Essencial sai por R$ 797 por mês" }] });
  const r3 = await brainOf(repo3, f3).handleInbound({ message: { from: "5541999990000", text: "e como funciona a margem secundária?" } });
  assert.equal(r3, "preco-travado");
  assert.match(f3.sent.at(-1).text, /^O investimento depende do volume de anúncios/);
});

// ── Ajustes do Leo, 08/10 (prints do dia) ───────────────────────────────────

test("sem interesse / pediu pausa: acolhe, para e chama gente; escada de preço antiga NÃO responde preço (caso Laion) #R-083", async () => {
  // Dois pedidos de preço antigos (já respondidos) e agora "não tenho mais interesse".
  const history = [
    { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T11:30:00Z") },
    { direction: "out", author: "sdr-bot", text: "O investimento é de acordo com as necessidades da sua operação.", at: ISO("2026-08-19T11:31:00Z") },
    { direction: "in", text: "e o valor do plano?", at: ISO("2026-08-19T11:40:00Z") },
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T11:41:00Z") },
    { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Vamos retomar nossa conversa sobre a LeverAds? Me dá um ok aqui, por favor", at: ISO("2026-08-19T12:25:00Z") },
    { direction: "in", text: "não tenho mais interesse, vamos pausar por enquanto", at: ISO("2026-08-19T12:59:00Z") },
  ];
  const repo = await world({ lead: { sdrLog: { priceGuardAt: ISO("2026-08-19T11:31:00Z") } }, messages: history });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Te explico o porquê: a gente tem planos diferentes" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "não tenho mais interesse, vamos pausar por enquanto", id: "m6" } });
  assert.equal(r, "desinteresse");
  assert.equal(fakes.calls.length, 0, "não gasta IA");
  assert.equal(fakes.sent.length, 1);
  assert.match(fakes.sent[0].text, /^Tranquilo Rafael, sem problemas\. Se fizer sentido retomar mais pra frente, é só me chamar aqui$/);
  assert.doesNotMatch(fakes.sent[0].text, /plano|valor|call|hor[áa]rio/i);
  const lead = await repo.get("leads", "L1");
  assert.ok(lead.sdrLog.handoffAt);
  assert.equal(lead.sdrLog.handoffKind, "desinteresse");
  const alerts = await repo.list("wa_alerts");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /não tem interesse/);

  // A escada só sobe quando o lead pede preço AGORA: pedidos antigos não
  // transformam "vou ver com meu sócio" em explicação de preço.
  const repo2 = await world({ lead: { sdrLog: { priceGuardAt: ISO("2026-08-19T11:31:00Z") } }, messages: [
    ...history.slice(0, 4),
    { direction: "in", text: "vou ver com meu sócio e te falo", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Combinado Rafael", "Amanhã te chamo aqui então"] }] });
  const r2 = await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "vou ver com meu sócio e te falo", id: "m5" } });
  assert.equal(r2, "responder");
  assert.doesNotMatch(fakes2.sent.map((s) => s.text).join(" "), /planos diferentes|só fecha na conversa com o especialista/);
  assert.ok(!(await repo2.get("leads", "L1")).sdrLog.priceExplainedAt);
});

test("uma oferta por resposta: a trava que emenda a oferta real não deixa dois pares de horários saírem (print de 15:10) #R-026", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Recebi seu diagnóstico aqui. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: [
    "Perfeito",
    "Consigo amanhã às 9h ou amanhã às 11h, qual fica melhor pra você?",
    "Ou algum dos horários que te passei encaixa?",
  ] }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "ajudaria sim", id: "m2" } });
  assert.equal(r, "responder");
  const offers = fakes.sent.filter((s) => /Consigo .*às \d{1,2}h/.test(s.text));
  assert.equal(offers.length, 1, `uma oferta só: ${fakes.sent.map((s) => s.text).join(" | ")}`);
  // Mesmo dia, dia uma vez.
  assert.equal(offers[0].text, "Consigo amanhã às 8h ou às 10h, qual fica melhor pra você?");
  assert.equal(fakes.sent.length, 2);
});

test("oferta em dobro entre processos: outro disparo do robô já ofereceu horários, a nossa oferta não sai por cima #R-026 #R-092", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Recebi seu diagnóstico aqui. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "ajudaria sim", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?"] }] });
  let injected = false;
  const brain = makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0,
    // No primeiro "sleep" (o atraso antes do envio) outro processo manda a oferta dele.
    sleep: async () => {
      if (injected || !fakes.calls.length) return; // só depois da decisão (o 1º sleep é o debounce)
      injected = true;
      await repo.create("wa_messages", { id: "outro-processo", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "out", author: "sdr-bot", text: "Consigo amanhã às 13h ou às 15h, qual fica melhor pra você?", at: ISO("2026-08-19T13:00:05Z") });
    },
  });
  const r = await brain.handleInbound({ message: { from: "5541999990000", text: "ajudaria sim", id: "m2" } });
  assert.equal(r, "abortado");
  assert.equal(fakes.sent.length, 0, "a segunda oferta não sai");
});

test("número solto depois da oferta é hora: '11' agenda às 11h; hora que não existe diz isso e re-oferece o par #R-027", async () => {
  const offer = { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T12:50:00Z") };
  const repo = await world({ messages: [offer, { direction: "in", text: "11", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Consigo amanhã às 9h ou às 13h, qual fica melhor pra você?", "Qual dia você prefere?"] }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "11", id: "m2" } });
  assert.equal(r, "agendar");
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.callAt, "2026-08-20T11:00");
  assert.match(fakes.sent[0].text, /agendado então pra amanhã \(20\/08\) às 11h/);
  // A IA enxerga a anotação de hora no histórico.
  assert.match(fakes.calls[0].conversation.at(-1).text, /^11 \[número solto depois da oferta = hora: 11h\]$/);

  const repo2 = await world({ messages: [offer, { direction: "in", text: "21", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Qual dia você prefere?"] }] });
  const r2 = await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "21", id: "m2" } });
  assert.equal(r2, "responder");
  assert.equal(fakes2.sent.length, 1);
  assert.equal(fakes2.sent[0].text, "Às 21h não tenho vaga. Consigo amanhã às 8h ou às 10h, qual fica melhor pra você?");
  assert.equal((await repo2.get("leads", "L1")).callAt, undefined);
});

test("oferta escrita com o dia uma vez é lida de volta: aceite + preço trava o segundo horário #R-021", async () => {
  const repo = await world({ messages: [
    { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T12:50:00Z") },
    { direction: "in", text: "Pode ser as 11h. E qual o valor do serviço?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "O investimento depende da sua operação" }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Pode ser as 11h. E qual o valor do serviço?" } });
  assert.equal(r, "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-20T11:00");
});

test("trava da promessa: 'te confirmo em minutos' vira a agenda real; dia pedido lotado diz que lotou e oferece o par (caso Tiago) #R-030", async () => {
  const ask = { direction: "in", text: "Quarta feira que vem fica bom?", at: ISO("2026-08-19T12:59:00Z") };
  const promise = { acao: "responder", mensagens: ["Consigo ver um horário na quarta-feira que vem e te confirmo em minutos"] };
  const repo = await world({ messages: [ask] });
  const fakes = makeFakes({ decisions: [promise] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: ask.text, id: "m1" } });
  assert.equal(r, "responder");
  assert.equal(fakes.sent.length, 1);
  assert.doesNotMatch(fakes.sent[0].text, /te confirmo|em minutos|ver um horário/);
  assert.equal(fakes.sent[0].text, "Consigo quarta 26/08 às 8h ou às 10h, qual fica melhor pra você?");
  assert.ok((await repo.get("leads", "L1")).sdrLog.promiseGuardAt);

  // Quarta que vem lotada: o pedido não tem vaga, a resposta diz isso e dá as alternativas.
  const repo2 = await world({ messages: [ask] });
  await repo2.create("agenda_blocks", { id: "quarta-cheia", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-26", allDay: true });
  const fakes2 = makeFakes({ decisions: [promise] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: ask.text, id: "m1" } });
  assert.equal(fakes2.sent.length, 1);
  assert.equal(fakes2.sent[0].text, "Quarta 26/08 já lotou, consigo amanhã às 8h ou às 10h, qual fica melhor pra você?");
});

// As cenas deste arquivo rodam em ordem; se stateOf tivesse calculado engaged,
// slotsOffered, demoOffered, firstReply, canGreet, inCallWindow ou
// awaitingReschedule diferente do cérebro em QUALQUER uma, estaria aqui.
test("sombra do estado: nenhuma das cenas acima divergiu entre stateOf e a conta do cérebro #R-097", () => {
  assert.deepEqual(shadowStats.factsDiff, []);
});

// O validador (sdr-guards.js) rodou em enforce sobre o texto cru da IA em cada
// cena acima e o resultado foi comparado com a cadeia legada do cérebro: se
// uma única cena divergisse (texto ou desfecho), estaria aqui.
test("sombra do validador: nenhuma das cenas acima divergiu entre sdr-guards e a cadeia legada #R-003 #R-009 #R-020 #R-022 #R-026 #R-028 #R-029 #R-030 #R-031 #R-050 #R-060 #R-061", () => {
  assert.deepEqual(shadowStats.shadowDiff, []);
});


test("IA escolhida na aba Robô: o cérebro decide com o cliente de sdrBot.ai, não com o padrão", async () => {
  const repo = await world({ sdrBot: { ai: { provider: "anthropic", model: "claude-a" } }, messages: [{ direction: "in", text: "como funciona?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes();
  const escolhida = [];
  const chosen = { configured: () => true, sdrDecide: async (ctx) => { escolhida.push(ctx); return { acao: "silencio", mensagem: "", horario: "", email: "", motivoHumano: "" }; } };
  const seen = [];
  const brain = makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, aiFor: (choice) => { seen.push(choice); return chosen; },
    autoCallMeet: fakes.autoCallMeet, cancelCallMeet: fakes.cancelCallMeet, log: { warn: () => {} }, now: () => NOW, replyDelayMs: 0, sleep: async () => {},
  });
  await brain.handleInbound(INBOUND);
  assert.deepEqual(seen[0], { provider: "anthropic", model: "claude-a" });
  assert.equal(escolhida.length, 1);
  assert.equal(fakes.calls.length, 0);
});

test("fora do horário do robô, com a opção ligada, a fala recente do time não cala a IA #R-085", async () => {
  // Quarta 19h BRT; o Leonardo (humano) falou às 18h40.
  const late = new Date("2026-08-19T22:00:00Z");
  const sdrBot = { humanMuteOffHours: true, humanMuteHourStart: 8, humanMuteHourEnd: 18 };
  const msgs = [
    { direction: "out", author: "leonardo", text: "já te respondo", at: ISO("2026-08-19T21:40:00Z") },
    { direction: "in", text: "como funciona?", at: ISO("2026-08-19T21:59:00Z") },
  ];
  const brainAt = (repo, fakes) => makeSdrBrain({
    repo, whatsapp: fakes.wa, anthropic: fakes.anthropic, autoCallMeet: fakes.autoCallMeet, cancelCallMeet: fakes.cancelCallMeet,
    log: { warn: () => {} }, now: () => late, replyDelayMs: 0, sleep: async () => {},
  });
  const ligado = makeFakes();
  await brainAt(await world({ sdrBot, messages: msgs }), ligado).handleInbound(INBOUND);
  assert.equal(ligado.calls.length, 1);
  const desligado = makeFakes();
  assert.equal(await brainAt(await world({ messages: msgs }), desligado).handleInbound(INBOUND), "human-active");
  assert.equal(desligado.calls.length, 0);
});

test("a IA só recebe horários de hora cheia na lista, salvo pedido de hora quebrada do lead #R-023", async () => {
  const repo = await world({ todayFree: true, messages: [{ direction: "out", author: "sdr-bot", text: "Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:50:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagem: "Que bom" }, { acao: "responder", mensagem: "Claro" }] });
  const brain = brainOf(repo, fakes);
  await brain.handleInbound({ message: { from: "5541999990000", text: "sim, ajudaria", id: "h1" } });
  assert.ok(fakes.calls[0].slots.length > 0 && fakes.calls[0].slots.every((x) => x.at.endsWith(":00")), "sem :30 na lista");
  await repo.create("wa_messages", { id: "h2", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "in", text: "consegue às 10h30?", at: ISO("2026-08-19T13:00:00Z") });
  await brain.handleInbound({ message: { from: "5541999990000", text: "consegue às 10h30?", id: "h2" } });
  assert.ok(fakes.calls[1].slots.some((x) => x.at.endsWith(":30")), "pediu hora quebrada: os :30 entram");
});

// Kassio (05/11): o lembrete de confirmação termina em "tudo certo?" (saudação
// pro GREETING_Q_RX), a pergunta anterior tinha 18 dias e o "Certo" era ack.
// Com conversa marcada não existe pergunta pendente — e a positiva recente ao
// lembrete nem chega na IA.
test("pergunta pendente não vale com conversa marcada; positiva recente ao lembrete cala o cérebro #R-047 #R-113", async () => {
  const lead = {
    stage: "Call agendada", callAt: "2026-08-19T15:00", closer: "pl", callUrl: "https://meet.google.com/abc",
    confirmLog: { at: "2026-08-19T15:00", manha: ISO("2026-08-19T11:01:00Z") },
  };
  const messages = [
    { direction: "out", author: "sdr-bot", text: "Hoje você vende em marketplace com conta própria?", at: ISO("2026-08-01T21:54:30Z") },
    { direction: "out", author: "sdr-bot", text: "Bom dia Rafael! Nossa conversa é hoje às 15h, nosso especialista já separou o horário. O link pra entrar é este: https://meet.google.com/abc. Me confirma por aqui que está tudo certo?", at: ISO("2026-08-19T11:01:00Z") },
    { direction: "in", text: "Certo", at: ISO("2026-08-19T12:59:00Z") },
  ];
  // Sem o carimbo da positiva (webhook sem handleSdrInbound): a IA roda, mas sem pergunta pendente.
  const repo = await world({ sdrBot: { offerContract: "v2", promptVersion: "v2", guardsMode: "enforce" }, lead, messages });
  const fakes = makeFakes({ decisions: [{ acao: "silencio" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Certo" } });
  assert.equal(fakes.calls.length, 1);
  assert.equal(fakes.calls[0].facts.pendingQuestion, "", "pergunta de 18 dias atrás não volta com call marcada");
  // Com a positiva carimbada há minutos (handleSdrInbound): nem chama a IA.
  const repo2 = await world({ sdrBot: { offerContract: "v2", promptVersion: "v2", guardsMode: "enforce" }, lead: { ...lead, callConfirmed: true, confirmLog: { ...lead.confirmLog, confirmed: ISO("2026-08-19T12:59:00Z") } }, messages });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Tudo bem por aqui Rafael"] }] });
  assert.equal(await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Certo" } }), "confirmado");
  assert.equal(fakes2.calls.length, 0);
  assert.equal(fakes2.sent.length, 0);
});

// Igor (06/11): o robô ofereceu segunda 13h/16h, o lead pediu "primeiro horário
// do dia, 8, 9 horas no máximo", a IA tentou marcar 9h (sem vaga) e o motor
// respondeu "acabou de ser preenchido por outro cliente" com o MESMO par; no
// turno seguinte ("pode ser outro dia") ofereceu 10h/13h, esquecendo a faixa.
test("hora pedida sem vaga recebe a verdade + o par dentro da faixa; 'pode ser outro dia' mantém a faixa #R-028 #R-032 #R-119 #R-040", async () => {
  const repo = await world({
    sdrBot: { offerContract: "v2", promptVersion: "v2", guardsMode: "enforce" },
    lead: { sourcePain: "OEM", niche: "autopecas" },
    messages: [
      { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Com o Lever OEM você digita o código e recebe o anúncio completo, com fotos, título de 200 caracteres, descrição e compatibilidade. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:00:00Z") },
      { direction: "in", text: "Sim", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "Fica melhor segunda às 13h ou às 16h?", at: ISO("2026-08-19T12:31:00Z") },
    ],
  });
  // Segunda (24/08) sem vaga às 9h pra todo mundo.
  await repo.create("agenda_blocks", { id: "seg-cedo", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-24", fromHour: 8, toHour: 10 });
  const fakes = makeFakes({ decisions: [
    { acao: "agendar", horario: "2026-08-24T09:00", slotIds: [], slots: [] },
    { acao: "responder", mensagens: ["Tranquilo Rafael, vamos ajustar para outro dia"], oferecer: true },
  ] });
  const brain = brainOf(repo, fakes);
  await repo.create("wa_messages", { id: "i1", thread: "5541999990000", leadId: "L1", saas: "leverads", direction: "in", text: "Para mim fica melhor no primeiro horário do dia, 8, 9 horas no máximo.", at: ISO("2026-08-19T12:45:00Z") });
  const r1 = await brain.handleInbound({ message: { from: "5541999990000", text: "Para mim fica melhor no primeiro horário do dia, 8, 9 horas no máximo.", id: "i1" } });
  assert.equal(r1, "reoferta");
  assert.equal(fakes.sent.length, 1);
  assert.match(fakes.sent[0].text, /^Segunda às 9h não tenho vaga\. Consigo /, "a verdade (com o dia), não a desculpa de outro cliente");
  assert.doesNotMatch(fakes.sent[0].text, /acabou de ser preenchido|13h|16h/);
  assert.ok(/às 9h/.test(fakes.sent[0].text), `o par respeita a faixa pedida: ${fakes.sent[0].text}`);
  // A lista que a IA recebeu já estava filtrada pela faixa (só até as 9h).
  assert.ok(fakes.calls[0].slots.length && fakes.calls[0].slots.every((s) => Number(s.at.slice(11, 13)) <= 9), JSON.stringify(fakes.calls[0].slots.map((s) => s.at)));
  // Turno seguinte: "pode ser outro dia" muda o dia e MANTÉM a faixa (até as 9h).
  const repo2 = await world({
    sdrBot: { offerContract: "v2", promptVersion: "v2", guardsMode: "enforce" },
    lead: { sourcePain: "OEM", niche: "autopecas" },
    messages: [
      { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Com o Lever OEM você digita o código e recebe o anúncio completo, com fotos, título de 200 caracteres, descrição e compatibilidade. Isso ajudaria na sua operação?", at: ISO("2026-08-19T12:00:00Z") },
      { direction: "in", text: "Sim", at: ISO("2026-08-19T12:30:00Z") },
      { direction: "out", author: "sdr-bot", text: "Fica melhor segunda às 13h ou às 16h?", at: ISO("2026-08-19T12:31:00Z") },
      { direction: "in", text: "Para mim fica melhor no primeiro horário do dia, 8, 9 horas no máximo.", at: ISO("2026-08-19T12:45:00Z") },
      { direction: "out", author: "sdr-bot", text: fakes.sent[0].text, at: ISO("2026-08-19T12:46:00Z") },
      { direction: "in", text: "Pode ser outro dia", at: ISO("2026-08-19T12:50:00Z") },
    ],
  });
  await repo2.create("agenda_blocks", { id: "seg-cedo", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-24", fromHour: 8, toHour: 10 });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Tranquilo Rafael, vamos ajustar para outro dia"], oferecer: true }] });
  assert.equal(await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Pode ser outro dia" } }), "responder");
  const offer = fakes2.sent.map((x) => x.text).find((t) => /^Consigo /.test(t));
  assert.ok(offer, `devia ter oferecido: ${JSON.stringify(fakes2.sent.map((x) => x.text))}`);
  assert.doesNotMatch(offer, /1[0-9]h/, `outro dia mantém a faixa até as 9h: ${offer}`);
  assert.ok(fakes2.calls[0].slots.every((x) => Number(x.at.slice(11, 13)) <= 9), JSON.stringify(fakes2.calls[0].slots.map((x) => x.at)));
});

// ── Prints de 23 e 24/11/2026 (Leo: "estamos perdendo muitas oportunidades") ──
const V2_ENFORCE = { offerContract: "v2", promptVersion: "v2", guardsMode: "enforce" };
const PITCH_2411 = [
  { direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? A LeverAds espelha e gerencia seus anúncios entre as contas de Mercado Livre e Shopee. Isso ajudaria na sua operação?", at: ISO("2026-08-19T11:00:00Z") },
  { direction: "in", text: "Sim", at: ISO("2026-08-19T11:30:00Z") },
];

// Daniel (23/11): recebeu "hoje às 14h ou às 17h", respondeu "17h" 69 minutos
// depois e ouviu "consigo amanhã às 11h ou às 14h". O 17h estava livre na
// agenda; só estava RESERVADO pela oferta feita a outro lead meia hora antes.
test("23/11 (Daniel): horário NOSSO aceito marca mesmo reservado pela oferta de outro lead; se caiu de verdade, desculpa + par, nunca a troca muda #R-028 #R-027", async () => {
  const messages = [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo hoje às 14h ou às 17h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: "17h", at: ISO("2026-08-19T12:59:00Z") }];
  const repo = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages });
  // Outro lead recebeu a oferta das 17h há 10 min: a reserva dele ainda vale.
  await repo.create("app_config", { id: "sdr_slot_holds_leverads", holds: [{ at: "2026-08-19T17:00", leadId: "L2", until: ISO("2026-08-19T13:20:00Z") }, { at: "2026-08-19T14:00", leadId: "L2", until: ISO("2026-08-19T13:20:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito Rafael"], oferecer: true }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "17h" } });
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-19T17:00", `devia ter marcado as 17h; resultado ${r}, enviou ${JSON.stringify(fakes.sent.map((x) => x.text))}`);
  assert.ok(!fakes.sent.some((x) => /^Consigo amanhã/.test(x.text)), "não troca o horário aceito por outro par");
  // Agora o 17h caiu de verdade (alguém marcou): desculpa + par real.
  const repo2 = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages });
  await repo2.create("agenda_blocks", { id: "dezessete", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-19", fromHour: 17, toHour: 18 });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Perfeito Rafael"], oferecer: true }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "17h" } });
  assert.equal((await repo2.get("leads", "L1")).callAt || "", "", "sem vaga não marca");
  assert.equal(fakes2.sent.length, 1, JSON.stringify(fakes2.sent.map((x) => x.text)));
  assert.match(fakes2.sent[0].text, /esse horário acabou de ser preenchido por outro cliente, me desculpa! Consigo /);
});

// Joao (23/11): a oferta era "hoje às 17h ou às 19h"; ele respondeu "Não consigo
// esses horários" + "As 16 pode ser?" + "Ou amanhã às 13?" e ouviu "Consigo te
// atender em outra opção amanhã" + "Consigo amanhã às 11h", sem uma palavra
// sobre as 13h que ele pediu.
test("23/11 (Joao): hora pedida com 'às' e o dia, sem vaga, recebe a verdade com o dia + o par real #R-028 #R-032", async () => {
  const repo = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages: [
    ...PITCH_2411,
    { direction: "out", author: "sdr-bot", text: "Consigo hoje às 17h ou às 19h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") },
    { direction: "in", text: "Não consigo esses horários", at: ISO("2026-08-19T12:58:50Z") },
    { direction: "in", text: "As 16 pode ser?", at: ISO("2026-08-19T12:58:55Z") },
    { direction: "in", text: "Ou amanhã às 13?", at: ISO("2026-08-19T12:59:00Z") },
  ] });
  await repo.create("agenda_blocks", { id: "treze", users: ["pl", "leonardo", "jonan", "jonathan", "vit"], recur: "once", date: "2026-08-20", fromHour: 13, toHour: 14 });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Consigo te atender em outra opção amanhã Rafael"], oferecer: true }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Ou amanhã às 13?" } });
  const texts = fakes.sent.map((x) => x.text);
  assert.ok(texts.some((t) => /^Amanhã às 13h não tenho vaga\. Consigo amanhã às /.test(t)), JSON.stringify(texts));
  assert.ok(!texts.some((t) => /outra opção/.test(t)), JSON.stringify(texts));
  assert.equal(texts.filter((t) => /Consigo /.test(t)).length, 1, `uma oferta só: ${JSON.stringify(texts)}`);
});

// Carmen (09 e 17/11): "Não  mim interessa obrigada" e "maus não estou
// enteressada" não eram lidos como desinteresse (espaço dobrado, "mim",
// "enteressada") e o robô respondeu "Bons estudos por aí" + "Consigo hoje às
// 14h ou amanhã às 9h" duas vezes, até ela mandar parar.
test("17/11 (Carmen): 'não mim interessa' e 'não estou enteressada' são desinteresse: acolhe, para e não oferece horário #R-083", async () => {
  for (const fala of ["Não  mim interessa obrigada", "Aí nana mim desculpe, maus não estou enteressada tenho tantas aulas  para assistir  que você  nem imagina, tenha aulas de todos marketing", "não tô interessado", "Não me interessa"]) {
    const repo = await world({ sdrBot: V2_ENFORCE, messages: [
      ...PITCH_2411,
      { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") },
      { direction: "in", text: fala, at: ISO("2026-08-19T12:59:00Z") },
    ] });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Bons estudos por aí"], oferecer: true }] });
    const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: fala } });
    assert.equal(r, "desinteresse", fala);
    assert.equal(fakes.calls.length, 0, "nem chama a IA");
    assert.ok(!fakes.sent.some((x) => /Consigo |Fica melhor |\d{1,2}h/.test(x.text)), `${fala}: ${JSON.stringify(fakes.sent.map((x) => x.text))}`);
    assert.ok((await repo.get("leads", "L1")).sdrLog?.noInterestAt, "carimba o desinteresse (a retomada automática para)");
  }
  // Interesse de verdade não cai no portão.
  const { NO_INTEREST_RX, plainReply } = await import("../src/sdr/sdr-intents.js");
  for (const ok of ["isso me interessa", "me interessa sim", "não sei se me interessa, como funciona?"]) assert.equal(NO_INTEREST_RX.test(plainReply(ok)), false, ok);
});

// Paulo (24/11), de ponta a ponta: a oferta depois de "de manhã preciso ficar
// na empresa" sai da tarde, e "outro dia" + "a partir das 13h" oferece amanhã.
test("24/11 (Paulo): manhã ocupada tira a manhã da oferta; 'outro dia' + 'a partir das 13h' oferece AMANHÃ à tarde, não daqui a dois dias #R-032 #R-040", async () => {
  const base = [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }];
  const repo = await world({ sdrBot: V2_ENFORCE, messages: [...base, { direction: "in", text: "Consegue de tarde?", at: ISO("2026-08-19T12:58:55Z") }, { direction: "in", text: "De manhã eu preciso ficar na empresa", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Consigo sim Rafael"], oferecer: true }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "De manhã eu preciso ficar na empresa" } });
  const offer = fakes.sent.map((x) => x.text).find((t) => /Consigo .*\dh/.test(t)) || "";
  assert.match(offer, /^Consigo amanhã às 1[3-9]h ou às 1[5-9]h/, JSON.stringify(fakes.sent.map((x) => x.text)));
  assert.ok(fakes.calls[0].slots.every((s) => Number(s.at.slice(11, 13)) >= 12), "a IA só recebe a tarde");
  const repo2 = await world({ sdrBot: V2_ENFORCE, messages: [...base, { direction: "in", text: "De manhã não consigo", at: ISO("2026-08-19T12:58:50Z") }, { direction: "in", text: "Pode ser outro dia", at: ISO("2026-08-19T12:58:55Z") }, { direction: "in", text: "Eu só consigo a partir das 13h", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Consigo sim Rafael, a partir das 13h"], oferecer: true }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Eu só consigo a partir das 13h" } });
  const texts2 = fakes2.sent.map((x) => x.text);
  assert.ok(texts2.some((t) => /^Consigo amanhã às 13h ou às 15h, qual fica melhor pra você\?$/.test(t)), JSON.stringify(texts2));
});

// ── Varredura de 24/11: 94 conversas em 8 dias em que gente assumiu logo depois do robô ──

// Marcio (16/11): call às 14h, "Vou atrasar" + "Preciso mudar para 14:30" e o
// robô respondeu "remarcado então pra hoje às 18h". A SDR pediu pra desconsiderar.
test("16/11 (Marcio): com UMA hora na fala do lead, o robô nunca marca outra; sem vaga nela diz a verdade #R-028 #R-035", async () => {
  const repo = await world({ sdrBot: V2_ENFORCE, todayFree: true,
    lead: { stage: "Call agendada", callAt: "2026-08-19T14:00", closer: "pl", callUrl: "https://meet.google.com/aaa-bbbb-ccc" },
    messages: [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Perfeito Rafael, agendado então pra hoje (19/08) às 14h", at: ISO("2026-08-19T11:40:00Z") }, { direction: "in", text: "Preciso mudar para 14:30", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "remarcar", horario: "2026-08-19T18:00" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Preciso mudar para 14:30" } });
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-19T14:00", `não remarca pra hora que o lead não disse: ${JSON.stringify(fakes.sent.map((x) => x.text))}`);
  assert.ok(!fakes.sent.some((x) => /remarcado então pra hoje \(19\/08\) às 18h/.test(x.text)));
  // Duas horas na fala: a escolha da IA vale ("13h estou almoçando, pode ser 14h?").
  const repo2 = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 13h ou às 16h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: "13h estou almoçando, pode ser 14h?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-20T14:00" }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "13h estou almoçando, pode ser 14h?" } });
  assert.equal((await repo2.get("leads", "L1")).callAt, "2026-08-20T14:00");
});

// Emerson (24/11): "se você é uma inteligência artificial, chama um humano aí
// pra falar comigo" recebeu "Claro Emerson, me manda o número dessa pessoa aqui
// que eu chamo". Sidclei (17/11): pediu o contato do Jonathan e ouviu o mesmo.
test("24/11 (Emerson, Sidclei): pedir um humano ou o contato de alguém do nosso time não é indicação de terceiro #R-043 #R-081", async () => {
  for (const fala of ["Então olha só, se você é uma inteligência artificial, chama um humano aí pra falar comigo", "Eu tive reunião com o Jonathan em Agosto e gostaria de retomar o contato com ele. Poderia me passar o contato por gentileza"]) {
    const repo = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "in", text: fala, at: ISO("2026-08-19T12:59:00Z") }] });
    const fakes = makeFakes({ decisions: [{ acao: "humano", mensagens: [], motivoHumano: "pediu uma pessoa" }] });
    const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: fala } });
    assert.notEqual(r, "terceiro-numero", fala);
    assert.ok(!fakes.sent.some((x) => /me manda o número/.test(x.text)), JSON.stringify(fakes.sent.map((x) => x.text)));
    assert.equal(fakes.calls.length, 1, "chega na IA, que passa pra gente");
  }
  // Indicação de verdade segue valendo.
  const { referralIn } = await import("../src/sdr/sdr-intents.js");
  assert.equal(referralIn("11998116287 Chama Larissa explica pra ela")?.phone, "5511998116287");
  assert.ok(referralIn("fala com a minha sócia"));
});

// Jurema (17/11): "Não deixa obeigada" depois da oferta recebeu "Tranquilo, sem
// problemas" + "Consigo amanhã às 13h, fica bom pra você?" e a cobrança no dia seguinte.
test("17/11 (Jurema): 'não, deixa, obrigada' depois da oferta é desinteresse: acolhe e para #R-083", async () => {
  for (const fala of ["Não deixa obeigada", "Não, obrigado", "deixa quieto"]) {
    const repo = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 13h, fica bom pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: fala, at: ISO("2026-08-19T12:59:00Z") }] });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Tranquilo Rafael, sem problemas"], oferecer: true }] });
    assert.equal(await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: fala } }), "desinteresse", fala);
    assert.ok(!fakes.sent.some((x) => /Consigo |\d{1,2}h/.test(x.text)), JSON.stringify(fakes.sent.map((x) => x.text)));
  }
  const { NO_INTEREST_RX, plainReply } = await import("../src/sdr/sdr-intents.js");
  for (const ok of ["não deixa eu ver com meu sócio", "não deixa de ser interessante", "Não precisa"]) assert.equal(NO_INTEREST_RX.test(plainReply(ok)), false, ok);
});

// Pedroso (17 e 18/11): com a call desmarcada, "Tudo bem, quando quiser
// remarcar é só me chamar" saiu três vezes, a última em resposta a uma pergunta.
test("18/11 (Pedroso): a frase de espera da remarcação sai uma vez; pergunta depois dela chama gente #R-009 #R-036", async () => {
  const repo = await world({ sdrBot: V2_ENFORCE,
    lead: { sdrLog: { reschedule: { status: "asked", at: ISO("2026-08-19T12:00:00Z") } } },
    messages: [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Você gostaria de remarcar?", at: ISO("2026-08-19T12:01:00Z") }, { direction: "in", text: "É, eu acho melhor daí, tô sozinho na loja", at: ISO("2026-08-19T12:10:00Z") }, { direction: "out", author: "sdr-bot", text: "Tudo bem, quando quiser remarcar é só me chamar", at: ISO("2026-08-19T12:11:00Z") }, { direction: "in", text: "Vocês têm Instagram pra eu dar uma olhada?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Tem sim"] }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Vocês têm Instagram pra eu dar uma olhada?" } });
  assert.ok(!fakes.sent.some((x) => /quando quiser remarcar/.test(x.text)), `não repete a frase: ${JSON.stringify(fakes.sent.map((x) => x.text))}`);
  assert.match((await repo.list("wa_alerts"))[0]?.text || "", /fez uma pergunta/, "avisa alguém do time");
});

// Jeverson (16/11): "Hoje as 11 horas teria horario" às 9h17 ouviu "Às 11h não
// tenho vaga"; a SDR escreveu depois "na verdade consegui um encaixe aqui para
// as 11h sim". Com a hora exata pedida, a antecedência cai pra 1h.
test("16/11 (Jeverson): hora exata pedida pelo lead entra por encaixe com 1h de antecedência; a oferta espontânea segue com 2h #R-022 #R-032", async () => {
  const messages = [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo hoje às 14h ou amanhã às 9h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: "Hoje as 11 horas teria horario", at: ISO("2026-08-19T12:59:00Z") }];
  const repo = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-19T11:00" }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Hoje as 11 horas teria horario" } });
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-19T11:00", JSON.stringify(fakes.sent.map((x) => x.text)));
  assert.ok(fakes.calls[0].slots.some((x) => x.at === "2026-08-19T11:00"), "a IA recebe a hora pedida na lista");
  // Sem hora pedida, hoje às 11h (1h à frente) não aparece.
  const repo2 = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages: [...PITCH_2411, { direction: "in", text: "pode ser hoje?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Pode sim Rafael"], oferecer: true }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "pode ser hoje?" } });
  assert.ok(fakes2.calls[0].slots.every((x) => x.at >= "2026-08-19T12:00"), JSON.stringify(fakes2.calls[0].slots.slice(0, 3)));
});

// ── Decisões do Leo de 24/11/2026 ──

// Preço: "pode dizer que os planos são variáveis e que a reunião orienta o
// valor ideal de investimento; pode dizer que os planos começam a partir de
// R$500 mensal e que temos garantia agressiva sobre o valor de investimento".
test("24/11 (decisão): a primeira resposta de preço leva a base de R$500 e a garantia; nenhum outro número sai #R-050", async () => {
  // A IA respondeu sem a base: sai a resposta oficial, e a oferta continua sendo do motor.
  const repo = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Rafael, o investimento depende da sua operação"], oferecer: true }] });
  await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "quanto custa?" } });
  const texts = fakes.sent.map((x) => x.text);
  assert.match(texts[0], /^Rafael, os planos são variáveis: é na conversa que o especialista orienta o valor ideal de investimento, de acordo com as necessidades da sua operação\. Pra você ter uma base, nossos planos começam a partir de R\$500 mensais e temos uma garantia agressiva sobre o valor de investimento\.$/);
  assert.ok(texts.some((t) => /^Consigo /.test(t)), `a oferta segue: ${JSON.stringify(texts)}`);
  // A IA citou a base com as próprias palavras: passa, sem virar "preço travado".
  const repo2 = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "in", text: "quanto custa?", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Rafael, os planos variam conforme a operação e começam a partir de R$500 mensais, com garantia sobre o investimento"], oferecer: false }] });
  assert.equal(await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "quanto custa?" } }), "responder");
  assert.match(fakes2.sent[0].text, /a partir de R\$500 mensais/);
  // A trava segue valendo pra qualquer outro número.
  for (const t of ["a partir de R$ 199 mensais", "sai por R$ 497", "12x de 250", "plano Escala", "plano Start", "10% de desconto", "a partir de R$500 mensais ou R$2.990 no ano"]) assert.ok(leaksPrice(t), t);
  for (const t of ["nossos planos começam a partir de R$500 mensais", "a partir de R$ 500 por mês", "a partir de R$500"]) assert.ok(!leaksPrice(t), t);
});

// Sem operação: "não quero que agende quem diz que não tem empresa ou achei que
// era trabalho" (Leo, 24/11). Na varredura o robô marcou call com o Felipe
// ("Eu não tenho empresa" + "E eu quero trabalhar" + "15h") e ofereceu horário
// ao Demar ("ainda não tenho uma empresa", "ainda não tenho conta").
test("24/11 (decisão): quem diz que não tem empresa ou que achou que era trabalho não recebe horário nem call; o robô explica, para e avisa o time #R-048", async () => {
  const offer = { direction: "out", author: "sdr-bot", text: "Consigo hoje às 20h ou amanhã às 15h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") };
  for (const [falas, rx] of [
    [["Eu não tenho empresa", "E eu quero trabalhar", "15h"], /não é vaga de trabalho/],
    [["Mais eu ainda não tenho uma empresa"], /pra quem já vende no Mercado Livre ou na Shopee com conta própria/],
    [["Eu ainda não tenho conta"], /pra quem já vende/],
    [["A eu n tenho eu achei que era pra trabalho me desculpe"], /não é vaga de trabalho/],
  ]) {
    const repo = await world({ sdrBot: V2_ENFORCE, todayFree: true, messages: [...PITCH_2411, offer, ...falas.map((text, i) => ({ direction: "in", text, at: ISO(`2026-08-19T12:59:0${i}Z`) }))] });
    const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-20T15:00" }] });
    const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: falas.at(-1) } });
    const lead = await repo.get("leads", "L1");
    assert.equal(r, "sem-operacao", falas.join(" / "));
    assert.equal(lead.callAt || "", "", "não agenda");
    assert.equal(fakes.calls.length, 0, "nem chama a IA");
    assert.equal(fakes.sent.length, 1);
    assert.match(fakes.sent[0].text, rx);
    assert.ok(!/\d{1,2}h|Consigo /.test(fakes.sent[0].text), "sem horário");
    assert.equal(lead.sdrLog.handoffKind, "perfil");
    assert.match((await repo.list("wa_alerts"))[0].text, /NÃO agendou/);
  }
  // Quem vende (CPF, conta em um só marketplace) e quem pede vaga na AGENDA segue normal.
  const { noBusiness, plainReply } = await import("../src/sdr/sdr-intents.js");
  for (const ok of ["não tenho empresa, vendo no CPF", "não tenho conta na shopee, só no mercado livre", "tem vaga amanhã às 10?", "quero trabalhar melhor meus anúncios", "não tenho loja física, só online", "ainda não vendo em marketplace"]) assert.equal(noBusiness(plainReply(ok)), false, ok);
  // Com a call já marcada o robô não desmarca sozinho: avisa e segue.
  const repo2 = await world({ sdrBot: V2_ENFORCE, lead: { stage: "Call agendada", callAt: "2026-08-20T15:00", closer: "pl" }, messages: [...PITCH_2411, { direction: "in", text: "Eu não tenho empresa não", at: ISO("2026-08-19T12:59:00Z") }] });
  const fakes2 = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Entendi Rafael"] }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Eu não tenho empresa não" } });
  assert.equal((await repo2.get("leads", "L1")).callAt, "2026-08-20T15:00");
  assert.match((await repo2.list("wa_alerts"))[0].text, /com call marcada/);
});

// 03/12 (Eryk, depois de a Ana apontar "oem a partir de 299" e "price a partir de
// 500" como erro): lead de OEM e de Price não ouve valor, nem a base. A resposta
// é a copy do roteiro ("o investimento depende da sua operação…"), como era
// antes de 24/11. A base segue só na resposta geral (LeverAds).
test("03/12 (decisão): lead de OEM e de Price não ouve valor nenhum, nem a base; a IA que cita a base vira a copy do roteiro #R-050", async () => {
  for (const [pain, m1, rx] of [
    ["OEM", "Oiii Rafael, tudo bem? Com o Lever OEM você digita o código e recebe o anúncio completo. Isso ajudaria na sua operação?", /^O investimento depende da sua operação e das suas necessidades\./],
    ["PRICE", "Oiii Rafael, tudo bem? Com o Lever Price você cadastra custo, margem e imposto uma vez. Isso ajudaria na sua operação?", /^O investimento depende do volume de anúncios da sua operação\./],
  ]) {
    const messages = [{ direction: "out", author: "sdr-bot", text: m1, at: ISO("2026-08-19T11:00:00Z") }, { direction: "in", text: "funciona pra quem vende em duas lojas?", at: ISO("2026-08-19T12:59:00Z") }];
    const repo = await world({ sdrBot: V2_ENFORCE, lead: { sourcePain: pain, niche: "autopecas" }, messages });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: ["Funciona sim Rafael, e os planos começam a partir de R$500 mensais, com garantia sobre o investimento"], oferecer: false }] });
    await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "funciona pra quem vende em duas lojas?" } });
    const said = fakes.sent.map((x) => x.text).join(" ");
    assert.match(fakes.sent[0].text, rx, pain);
    assert.doesNotMatch(said, /R\$|a partir de/, pain);
  }
  assert.ok(leaksPrice("nossos planos começam a partir de R$500 mensais", { base: false }));
  assert.ok(!leaksPrice("o especialista apresenta os planos e valores mais adequados para o momento da sua empresa", { base: false }));
  assert.ok(!leaksPrice("nossos planos começam a partir de R$500 mensais"), "na resposta geral a base segue passando");
});

// Vídeo: "pode o robô mesmo enviar" (Leo, 24/11). A SDR mandava na mão "LEVER
// OEM.mp4" / "LEVER PRICE.mp4" toda vez que o robô prometia "peço pro time te
// mandar um vídeo curto".
test("24/11 (decisão): lead pede material e o robô envia o vídeo do produto, sem parar a conversa; sem vídeo registrado, avisa o time como antes #R-044", async () => {
  const { rememberVideo, videoFor, renewVideos, videoKindOf } = await import("../src/sdr/sdr-video.js");
  assert.deepEqual(["LEVER OEM.mp4", "LEVER PRICE.mp4", "lever_price (2).mp4", "WhatsApp Video 2026-10-23.mp4"].map(videoKindOf), ["oem", "price", "price", ""]);
  const messages = [{ direction: "out", author: "sdr-bot", text: "Oiii Rafael, tudo bem? Com o Lever OEM você digita o código e recebe o anúncio completo. Isso ajudaria na sua operação?", at: ISO("2026-08-19T11:00:00Z") }, { direction: "in", text: "Consegue me passar um material de vcs antes?", at: ISO("2026-08-19T12:59:00Z") }];
  const withMedia = (fakes) => { fakes.media = []; fakes.wa.sendMedia = async (to, m, opts) => { fakes.media.push({ to, ...m, ...opts }); return { messageId: "wv_" + fakes.media.length }; }; return fakes; };
  // Com o vídeo registrado (a SDR enviou pelo Inbox há 3 dias): o robô manda.
  const repo = await world({ sdrBot: V2_ENFORCE, lead: { sourcePain: "OEM", niche: "autopecas" }, messages });
  await rememberVideo(repo, { saas: "leverads", filename: "LEVER OEM.mp4", mediaId: "934551422955426", messageId: "wamid.X", now: new Date("2026-08-16T13:00:00Z") });
  const fakes = withMedia(makeFakes());
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "Consegue me passar um material de vcs antes?" } });
  assert.equal(r, "material-video");
  assert.deepEqual(fakes.media.map((m) => [m.kind, m.mediaId]), [["video", "934551422955426"]]);
  assert.match(fakes.sent[0].text, /^Claro Rafael\. Com o Lever OEM/);
  assert.match(fakes.sent.at(-1).text, /Esse vídeo resume como funciona/);
  assert.ok(!fakes.sent.some((x) => /peço pro time/.test(x.text)));
  const lead = await repo.get("leads", "L1");
  assert.ok(lead.sdrLog.videoSentAt && !lead.sdrLog.handoffAt, "a conversa segue com o robô");
  assert.equal((await repo.list("wa_alerts")).length, 0);
  assert.ok((await repo.list("wa_messages")).some((m) => m.author === "sdr-bot" && m.media?.kind === "video" && m.media.filename === "LEVER OEM.mp4"), "o vídeo fica gravado na conversa");
  // Sem vídeo registrado (ou de outro produto): caminho antigo, com alerta e pausa.
  const repo2 = await world({ sdrBot: V2_ENFORCE, lead: { sourcePain: "OEM", niche: "autopecas" }, messages });
  await rememberVideo(repo2, { saas: "leverads", filename: "LEVER PRICE.mp4", mediaId: "986", now: new Date("2026-08-16T13:00:00Z") });
  const fakes2 = withMedia(makeFakes());
  assert.equal(await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "Consegue me passar um material de vcs antes?" } }), "material");
  assert.equal(fakes2.media.length, 0);
  assert.equal((await repo2.get("leads", "L1")).sdrLog.handoffKind, "material");
  // Id vencido não é usado; a renovação baixa da Meta, sobe de novo e, com o id já vencido, usa a cópia do Inbox.
  assert.equal(await videoFor(repo, { saas: "leverads", kind: "oem", now: new Date("2026-09-20T13:00:00Z") }), null);
  const wa = { ups: [], fetchMedia: async (id) => ({ buf: Buffer.from("meta:" + id), mime: "video/mp4" }), uploadMedia: async (buf) => { wa.ups.push(String(buf)); return "novo_" + wa.ups.length; } };
  assert.equal(await renewVideos(repo, wa, { saas: "leverads", now: new Date("2026-08-19T13:00:00Z") }), 0, "com 3 dias não renova");
  assert.equal(await renewVideos(repo, wa, { saas: "leverads", now: new Date("2026-09-05T13:00:00Z") }), 1);
  assert.equal((await videoFor(repo, { saas: "leverads", kind: "oem", now: new Date("2026-09-05T13:00:00Z") })).mediaId, "novo_1");
  await repo.create("wa_media", { id: "wamid.X", mime: "video/mp4", data: Buffer.from("copia do inbox").toString("base64") });
  assert.equal(await renewVideos(repo, { ...wa, fetchMedia: async () => { throw new Error("id expirado"); } }, { saas: "leverads", now: new Date("2026-10-20T13:00:00Z") }), 1);
  assert.equal(wa.ups.at(-1), "copia do inbox");
});

// Medição de 24/11 (3.725 mensagens do robô em 15 dias): em 8 conversas a
// resposta combinava esperar o lead e, no balão seguinte, oferecia horário.
test("24/11 (medição): resposta que combina esperar o lead não leva oferta de horário junto #R-031 #R-121", async () => {
  for (const fala of ["Combinado Rafael, fico no aguardo do seu retorno", "Te chamo na próxima semana para combinarmos", "Combinado Rafael, fico no aguardo de vocês"]) {
    const repo = await world({ sdrBot: V2_ENFORCE, messages: [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: "vou só validar com a Larissa do nosso time e retorno", at: ISO("2026-08-19T12:59:00Z") }] });
    const fakes = makeFakes({ decisions: [{ acao: "responder", mensagens: [fala], oferecer: true }] });
    await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "vou só validar com a Larissa do nosso time e retorno" } });
    const texts = fakes.sent.map((x) => x.text);
    assert.ok(texts.includes(fala), JSON.stringify(texts));
    assert.ok(!texts.some((t) => /\d{1,2}h/.test(t)), `${fala}: ${JSON.stringify(texts)}`);
  }
});

// Revisor (Leo, 24/11): o cérebro pede a revisão pela config, segue com a
// decisão revisada pelo MESMO caminho (aqui: marca o horário) e registra.
test("24/11 (revisor): com reviewMode ligado o cérebro pede a revisão, executa a decisão revisada e registra o que mudou #R-124", async () => {
  const messages = [...PITCH_2411, { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: ISO("2026-08-19T11:31:00Z") }, { direction: "in", text: "prefiro o das nove, pode marcar", at: ISO("2026-08-19T12:59:00Z") }];
  const review = { mode: "enforce", approved: false, applied: true, reason: "nao_marcou", problem: "ele escolheu as 9h, que está na lista", original: { acao: "responder", partes: ["Perfeito Rafael"], oferecer: true, slotIds: [] }, fixed: { acao: "agendar", partes: [], oferecer: false, slotIds: ["s3"] }, ms: 900, usage: { in: 100, out: 20 } };
  const repo = await world({ sdrBot: { ...V2_ENFORCE, reviewMode: "enforce" }, messages });
  const fakes = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-20T09:00", slotIds: ["s3"], review }] });
  const r = await brainOf(repo, fakes).handleInbound({ message: { from: "5541999990000", text: "prefiro o das nove, pode marcar" } });
  assert.equal(fakes.calls[0].review, "enforce", "a config chega na chamada da IA");
  assert.equal(r, "agendar");
  assert.equal((await repo.get("leads", "L1")).callAt, "2026-08-20T09:00");
  const doc = (await repo.list("app_config")).find((d) => String(d.id).startsWith("sdr_review_leverads_"));
  assert.deepEqual([doc.total, doc.changed, doc.applied, doc.approved, doc.byReason], [1, 1, 1, 0, { nao_marcou: 1 }]);
  assert.match(doc.samples[0].problem, /escolheu as 9h/);
  assert.equal(doc.samples[0].leadMsg, "prefiro o das nove, pode marcar");
  // Desligado (padrão): a IA é chamada sem revisão e nada é registrado.
  const repo2 = await world({ sdrBot: V2_ENFORCE, messages });
  const fakes2 = makeFakes({ decisions: [{ acao: "agendar", horario: "2026-08-20T09:00" }] });
  await brainOf(repo2, fakes2).handleInbound({ message: { from: "5541999990000", text: "prefiro o das nove, pode marcar" } });
  assert.equal(fakes2.calls[0].review, "off");
  assert.ok(!(await repo2.list("app_config")).some((d) => String(d.id).startsWith("sdr_review_")));
});
