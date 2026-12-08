// O time de SDR e o robô (Leo, 07/12/2026; sdr-team.js): horário das SDRs,
// a dona do lead por 7 dias úteis, a ponte do CRM novo, a retomada diária, o
// no-show passado às SDRs, a reativação de sexta e o dono da call que o robô
// marca nos dias dela. Relógio fixo em dezembro/2026 (07 = segunda, 11 =
// sexta, 25 = Natal); `brt("2026-12-07 10:00")` é a hora de Brasília.
import test from "node:test";
import assert from "node:assert/strict";
import { makeMemRepo } from "./helpers/mem-repo.js";
import {
  isTeamTime, teamHoursOf, businessDaysEnd, businessDayIndex, teamHold, mergeTeamEvents, noshowWithRobot, TEAM_HOURS,
} from "../src/sdr/sdr-team.js";
import { makeSdrRunner, sdrBotConfig, SDR_AUTHOR } from "../src/sdr/sdr-flow.js";
import { makeSdrAgent } from "../src/sdr/sdr-agent.js";
import { applyStageMove } from "../src/crm/lead-flow.js";
import { SDR_BOT_USER } from "../src/shared/sdr-bot-user.js";

const brt = (s) => new Date(`${s.replace(" ", "T")}:00-03:00`);
const iso = (s) => brt(s).toISOString();
const ms = (s) => brt(s).getTime();
const CFG = sdrBotConfig({ sdrBot: { enabled: true, teamHours: true } });
const PHONE = (i) => `5541999990${String(i).padStart(3, "0")}`;

const FUNNEL = [
  { stage: "Novo lead", kind: "novo" },
  { stage: "Dia 3", kind: "contato" },
  { stage: "Qualificando", kind: "qualificacao" },
  { stage: "Call agendada", kind: "call" },
  { stage: "No show", kind: "contato" },
  { stage: "Nutrição", kind: "contato" },
  { stage: "Ganho", kind: "ganho" },
];
const USERS = [
  { id: "ana", name: "Ana", roles: ["sdr"] },
  { id: "manu", name: "Manuela", roles: ["sdr"] },
  { id: "leo", name: "Leonardo", roles: ["admin"] },
  { id: SDR_BOT_USER, name: "Robô SDR", roles: [], bot: true },
];

function makeWa({ approved = [] } = {}) {
  const sent = [];
  return {
    sent,
    configured: () => true,
    sendText: async (to, text) => { sent.push({ kind: "text", to, text }); return { messageId: "wm_t" + sent.length }; },
    sendTemplate: async (to, name, lang, components) => {
      const body = components.find((c) => c.type === "body");
      sent.push({ kind: "template", to, name, params: (body?.parameters || []).map((p) => p.text) });
      return { messageId: "wm_p" + sent.length };
    },
    listTemplates: async () => approved.map((n) => ({ name: n })),
    tokenWabaIds: async () => ["waba_test"],
  };
}

async function world({ sdrBot = {}, leads = [], threads = [], messages = [] } = {}) {
  const repo = makeMemRepo();
  await repo.create("products", {
    id: "leverads", name: "LeverAds", funnel: FUNNEL,
    sdrBot: { enabled: true, enabledAt: "2026-11-01T00:00:00.000Z", teamHours: true, ...sdrBot },
  });
  for (const u of USERS) await repo.create("users", u);
  for (const l of leads) await repo.create("leads", { saas: "leverads", owner: "ana", ...l });
  for (const t of threads) await repo.create("wa_threads", { saas: "leverads", ...t });
  for (const m of messages) await repo.create("wa_messages", { saas: "leverads", ...m });
  return repo;
}
const tickAt = (repo, wa, when) => makeSdrRunner({ repo, whatsapp: wa, log: { warn: () => {} }, now: () => brt(when) }).tick();

// ── Horário e calendário ─────────────────────────────────────────────────────

test("horário das SDRs: seg a qui 8h–22h, sex 8h–17h; noite, fim de semana e feriado são do robô #R-125", () => {
  assert.deepEqual(teamHoursOf(true), TEAM_HOURS);
  assert.deepEqual(teamHoursOf({ 1: [9, 18], 8: [1, 2], 2: [20, 10] }), { 1: [9, 18] });
  assert.equal(teamHoursOf(false), null);
  assert.equal(teamHoursOf(undefined), null);
  const at = (s) => isTeamTime(CFG, ms(s));
  assert.equal(at("2026-12-07 07:59"), false);
  assert.equal(at("2026-12-07 08:00"), true);
  assert.equal(at("2026-12-07 21:59"), true);
  assert.equal(at("2026-12-07 22:00"), false);
  assert.equal(at("2026-12-11 16:59"), true);
  assert.equal(at("2026-12-11 17:00"), false);
  assert.equal(at("2026-12-12 10:00"), false, "sábado");
  assert.equal(at("2026-12-25 10:00"), false, "Natal (sexta) é do robô");
  assert.equal(isTeamTime(sdrBotConfig({ sdrBot: { enabled: true } }), ms("2026-12-07 10:00")), false, "sem teamHours a regra não existe");
});

test("7 dias úteis: o dia em que pegou é o 1º, fim de semana e feriado não contam #R-127", () => {
  const from = ms("2026-12-07 10:00");
  assert.equal(new Date(businessDaysEnd(from, 7)).toISOString(), iso("2026-12-16 00:00"));
  assert.equal(businessDayIndex(from, ms("2026-12-07 15:00")), 1);
  assert.equal(businessDayIndex(from, ms("2026-12-08 09:00")), 2);
  assert.equal(businessDayIndex(from, ms("2026-12-13 12:00")), 5, "domingo não conta");
  assert.equal(businessDayIndex(from, ms("2026-12-15 12:00")), 7);
  // Pegou na véspera de Natal: 25 é feriado, o 2º dia útil é a segunda 28.
  assert.equal(new Date(businessDaysEnd(ms("2026-12-24 10:00"), 2)).toISOString(), iso("2026-12-29 00:00"));
});

// ── Quando o robô espera a pessoa ────────────────────────────────────────────

test("lead novo no horário delas: o robô espera 10 min da chegada; de noite, não espera #R-125", () => {
  const lead = { id: "L1", createdAt: iso("2026-12-07 10:00"), stage: "Novo lead" };
  const msgs = [{ direction: "in", at: iso("2026-12-07 10:01") }];
  assert.deepEqual(teamHold({ cfg: CFG, lead, msgs, nowMs: ms("2026-12-07 10:05") }), { why: "lead_novo", until: iso("2026-12-07 10:10") });
  assert.equal(teamHold({ cfg: CFG, lead, msgs, nowMs: ms("2026-12-07 10:11") }), null);
  assert.equal(teamHold({ cfg: CFG, lead, msgs: [], nowMs: ms("2026-12-07 10:05") }), null, "sem mensagem do lead não há o que esperar");
  const noite = { id: "L2", createdAt: iso("2026-12-07 22:58"), stage: "Novo lead" };
  assert.equal(teamHold({ cfg: CFG, lead: noite, msgs: [{ direction: "in", at: iso("2026-12-07 22:59") }], nowMs: ms("2026-12-07 23:00") }), null);
});

test("lead com dona: 30 min pela resposta dela; o robô que entrou segue até ela voltar a escrever #R-125", () => {
  const lead = {
    id: "L1", createdAt: iso("2026-12-07 09:00"), stage: "Novo lead",
    sdrTeam: { out: { at: iso("2026-12-07 09:05"), by: "ana" }, window: { from: iso("2026-12-07 09:05"), by: "ana", via: "out" } },
  };
  const msgs = [{ direction: "in", at: iso("2026-12-07 09:00") }, { direction: "in", at: iso("2026-12-07 14:00") }];
  assert.deepEqual(teamHold({ cfg: CFG, lead, msgs, nowMs: ms("2026-12-07 14:10") }), { why: "sdr_dona", until: iso("2026-12-07 14:30"), by: "ana" });
  assert.equal(teamHold({ cfg: CFG, lead, msgs, nowMs: ms("2026-12-07 14:31") }), null, "passou dos 30 min: o robô responde");
  // O robô respondeu às 14:31; o lead escreve de novo e o robô segue a conversa.
  const seguindo = [...msgs, { direction: "out", author: SDR_AUTHOR, at: iso("2026-12-07 14:31") }, { direction: "in", at: iso("2026-12-07 14:40") }];
  assert.equal(teamHold({ cfg: CFG, lead, msgs: seguindo, nowMs: ms("2026-12-07 14:41") }), null);
  // Toque agendado do robô (via flow/toque) não é "entrar na conversa".
  const toque = [...msgs, { direction: "out", author: SDR_AUTHOR, via: "flow", at: iso("2026-12-07 14:05") }];
  assert.equal(teamHold({ cfg: CFG, lead, msgs: toque, nowMs: ms("2026-12-07 14:10") })?.why, "sdr_dona");
  // Ana voltou a escrever pelo CRM novo: a vez é dela de novo.
  const voltou = { ...lead, sdrTeam: { ...lead.sdrTeam, out: { at: iso("2026-12-07 14:50"), by: "ana" } } };
  const depois = [...seguindo, { direction: "in", at: iso("2026-12-07 15:00") }];
  assert.equal(teamHold({ cfg: CFG, lead: voltou, msgs: depois, nowMs: ms("2026-12-07 15:05") })?.until, iso("2026-12-07 15:30"));
  // A espera acaba com o expediente: mensagem às 21:50 espera até 22h, não 22:20.
  const tarde = [...depois, { direction: "in", at: iso("2026-12-07 21:50") }];
  assert.equal(teamHold({ cfg: CFG, lead: voltou, msgs: tarde, nowMs: ms("2026-12-07 21:55") })?.until, iso("2026-12-07 22:00"));
  // Venceram os 7 dias úteis: o lead é do robô.
  assert.equal(teamHold({ cfg: CFG, lead, msgs: [...msgs, { direction: "in", at: iso("2026-12-16 10:00") }], nowMs: ms("2026-12-16 10:01") }), null);
});

// ── A ponte do CRM novo ──────────────────────────────────────────────────────

test("ponte: WhatsApp ou ligação falada abre a janela da dona; discar e o Eu ligo só carimbam #R-126", () => {
  const LATER = ms("2026-12-31 00:00");
  const lead = { id: "L1", createdAt: iso("2026-12-07 09:00") };
  const t1 = mergeTeamEvents(lead, [{ kind: "dial", at: iso("2026-12-07 09:02"), by: "ana" }, { kind: "claim", at: iso("2026-12-07 09:01"), by: "manu" }], CFG, undefined, LATER);
  assert.deepEqual(t1, { dial: { at: iso("2026-12-07 09:02"), by: "ana" }, claim: { at: iso("2026-12-07 09:01"), by: "manu" } });
  const t2 = mergeTeamEvents({ ...lead, sdrTeam: t1 }, [{ kind: "out", at: iso("2026-12-07 09:05"), by: "ana" }], CFG, undefined, LATER);
  assert.deepEqual(t2.window, { from: iso("2026-12-07 09:05"), by: "ana", via: "out" });
  // Outra pessoa falou depois: carimba, mas a dona segue a primeira.
  const t3 = mergeTeamEvents({ ...lead, sdrTeam: t2 }, [{ kind: "talk", at: iso("2026-12-07 10:00"), by: "manu" }], CFG, undefined, LATER);
  assert.equal(t3.window.by, "ana");
  assert.equal(t3.talk.by, "manu");
  // O mesmo lote de novo não muda nada.
  assert.equal(mergeTeamEvents({ ...lead, sdrTeam: t3 }, [{ kind: "talk", at: iso("2026-12-07 10:00"), by: "manu" }], CFG, undefined, LATER), null);
  // Fala que chegou atrasada (de antes da janela) antecipa a dona.
  const t4 = mergeTeamEvents({ ...lead, sdrTeam: t3 }, [{ kind: "talk", at: iso("2026-12-07 09:03"), by: "manu" }], CFG, undefined, LATER);
  assert.deepEqual(t4.window, { from: iso("2026-12-07 09:03"), by: "manu", via: "talk" });
  // Venceu a janela e alguém pegou de novo: janela nova.
  const t5 = mergeTeamEvents({ ...lead, sdrTeam: t3 }, [{ kind: "out", at: iso("2026-12-16 10:00"), by: "manu" }], CFG, undefined, LATER);
  assert.deepEqual(t5.window, { from: iso("2026-12-16 10:00"), by: "manu", via: "out" });
  // Card puxado de volta pro Novo lead (cadenciaDesde): a dona de antes não vale.
  const reaberto = { ...lead, cadenciaDesde: iso("2026-12-08 09:00"), sdrTeam: t3 };
  const t6 = mergeTeamEvents(reaberto, [{ kind: "out", at: iso("2026-12-08 09:30"), by: "manu" }], CFG, undefined, LATER);
  assert.deepEqual(t6.window, { from: iso("2026-12-08 09:30"), by: "manu", via: "out" });
  // Closer que falou com o lead carimba, mas não vira dona.
  const soSdr = (id) => id !== "vini";
  const t7 = mergeTeamEvents(lead, [{ kind: "talk", at: iso("2026-12-07 09:10"), by: "vini" }], CFG, soSdr, LATER);
  assert.deepEqual(t7, { talk: { at: iso("2026-12-07 09:10"), by: "vini" } });
  // Carimbo do futuro (relógio errado do outro lado) não entra.
  assert.equal(mergeTeamEvents(lead, [{ kind: "out", at: iso("2026-12-07 12:00"), by: "ana" }], CFG, undefined, ms("2026-12-07 11:00")), null);
  // Evento sem pessoa, sem hora ou de tipo desconhecido é ignorado.
  assert.equal(mergeTeamEvents(lead, [{ kind: "out", at: iso("2026-12-07 09:05") }, { kind: "x", at: iso("2026-12-07 09:05"), by: "ana" }, { kind: "out", at: "ontem", by: "ana" }], CFG, undefined, LATER), null);
});

test("primeiro toque no horário delas: 3 min de espera; pessoa que discou segura até 10 min; pessoa que falou faz o 1º toque #R-125 #R-126", async () => {
  const lead = (id, i, created, extra = {}) => ({ id, name: "Rafael Silva", phone: PHONE(i), stage: "Novo lead", createdAt: iso(created), ...extra });
  const repo = await world({
    sdrBot: { firstTouchDelayMin: 1 },
    leads: [
      lead("cedo", 1, "2026-12-07 09:58"),
      lead("solto", 2, "2026-12-07 09:56"),
      lead("discado", 3, "2026-12-07 09:56", { sdrTeam: { dial: { at: iso("2026-12-07 09:57"), by: "ana" } } }),
      lead("falado", 4, "2026-12-07 09:56", { sdrTeam: { out: { at: iso("2026-12-07 09:58"), by: "ana" } } }),
    ],
  });
  const wa = makeWa({ approved: ["sdr_primeiro_toque_v2"] });
  await tickAt(repo, wa, "2026-12-07 10:00");
  assert.deepEqual(wa.sent.map((s) => s.to), [PHONE(2)], "só o lead de 4 min sem ninguém em cima");
  assert.equal((await repo.get("leads", "falado")).sdrLog.firstTouchVia, "human");
  assert.equal((await repo.get("leads", "discado")).sdrLog?.firstTouchAt, undefined);
  await tickAt(repo, wa, "2026-12-07 10:07");
  assert.deepEqual(wa.sent.map((s) => s.to).sort(), [PHONE(1), PHONE(2), PHONE(3)], "discou e ninguém falou em 10 min: o robô assume");
  // De noite o robô é o de sempre: 1 min.
  const noite = await world({ sdrBot: { firstTouchDelayMin: 1 }, leads: [lead("noite", 5, "2026-12-07 22:58")] });
  const wa2 = makeWa({ approved: ["sdr_primeiro_toque_v2"] });
  await tickAt(noite, wa2, "2026-12-07 23:00");
  assert.equal(wa2.sent.length, 1);
});

// ── Retomada diária nos dias da dona ─────────────────────────────────────────

const DAILY = ["sdr_retomada_conversa", "sdr_retomada_horario", "sdr_retomada_demonstracao", "sdr_retomada_rotina", "sdr_retomada_atendimento"];
const donaDesdeSegunda = (extra = {}) => ({
  id: "L1", name: "Rafael Silva", phone: PHONE(1), stage: "Qualificando", createdAt: iso("2026-12-07 09:00"),
  sdrLog: { firstTouchAt: iso("2026-12-07 09:05"), firstTouchVia: "human" },
  sdrTeam: { out: { at: iso("2026-12-07 09:05"), by: "ana" }, window: { from: iso("2026-12-07 09:05"), by: "ana", via: "out" } },
  ...extra,
});

test("retomada diária: uma por dia útil a partir das 9h, revezando os textos, nunca o de ontem #R-127", async () => {
  const repo = await world({
    sdrBot: { dailyRetomada: true },
    leads: [donaDesdeSegunda()],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-07 09:00"), lastDir: "in" }],
    messages: [{ id: "in1", thread: PHONE(1), leadId: "L1", direction: "in", text: "quero saber mais", at: iso("2026-12-07 09:00") }],
  });
  const wa = makeWa({ approved: DAILY });
  await tickAt(repo, wa, "2026-12-07 15:00");
  assert.equal(wa.sent.length, 0, "o dia em que ela pegou não conta");
  await tickAt(repo, wa, "2026-12-08 08:30");
  assert.equal(wa.sent.length, 0, "antes das 9h, não");
  await tickAt(repo, wa, "2026-12-08 10:05");
  assert.deepEqual(wa.sent.map((s) => [s.name, s.params]), [["sdr_retomada_conversa", ["Rafael"]]]);
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.sdrLog.dailyRetomada.template, "sdr_retomada_conversa");
  assert.equal(lead.stage, "Qualificando", "não mexe no card");
  assert.equal(lead.owner, "ana", "nem no dono");
  await tickAt(repo, wa, "2026-12-08 11:00");
  assert.equal(wa.sent.length, 1, "uma por dia");
  await tickAt(repo, wa, "2026-12-09 10:05");
  assert.equal(wa.sent.length, 2);
  assert.equal(wa.sent[1].name, "sdr_retomada_horario", "o texto do dia seguinte é outro");
  await tickAt(repo, wa, "2026-12-12 10:05");
  assert.equal(wa.sent.length, 2, "sábado não");
});

test("retomada diária: lead que falou por último, sem dona ou com a dona já vencida fica de fora #R-127", async () => {
  const repo = await world({
    sdrBot: { dailyRetomada: true },
    leads: [
      donaDesdeSegunda(),
      donaDesdeSegunda({ id: "L2", phone: PHONE(2), sdrTeam: undefined }),
      donaDesdeSegunda({ id: "L3", phone: PHONE(3) }),
    ],
    threads: [
      { id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-07 18:00"), lastDir: "in" },
      { id: PHONE(3), phone: PHONE(3), leadId: "L3", lastAt: iso("2026-12-07 09:00"), lastDir: "in" },
    ],
    messages: [
      { id: "a", thread: PHONE(1), leadId: "L1", direction: "in", text: "oi", at: iso("2026-12-07 09:00") },
      { id: "b", thread: PHONE(1), leadId: "L1", direction: "in", text: "pode me ligar amanhã?", at: iso("2026-12-07 18:00") },
    ],
  });
  const wa = makeWa({ approved: DAILY });
  await tickAt(repo, wa, "2026-12-08 10:05");
  assert.deepEqual(wa.sent.map((s) => s.to), [PHONE(3)], "L1 falou por último (a vez é dela), L2 não tem dona");
  await tickAt(repo, wa, "2026-12-16 10:05");
  assert.equal(wa.sent.length, 1, "vencidos os 7 dias úteis, a retomada diária para");
});

test("com dona, o 2º toque das 24h não sai: a retomada é a diária dela #R-127", async () => {
  const repo = await world({
    leads: [donaDesdeSegunda({ sdrLog: { firstTouchAt: iso("2026-12-07 09:01"), firstTouchVia: "template" }, sdrTeam: { talk: { at: iso("2026-12-07 09:30"), by: "ana" }, window: { from: iso("2026-12-07 09:30"), by: "ana", via: "talk" } } })],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-07 09:01"), lastDir: "out", lastOutAuthor: SDR_AUTHOR }],
    messages: [{ id: "t1", thread: PHONE(1), leadId: "L1", direction: "out", author: SDR_AUTHOR, via: "flow", text: "Oiii, Rafael.", at: iso("2026-12-07 09:01") }],
  });
  const wa = makeWa({ approved: ["sdr_retomada_conversa"] });
  await tickAt(repo, wa, "2026-12-08 12:00");
  assert.equal(wa.sent.length, 0);
  assert.equal((await repo.get("leads", "L1")).sdrLog.secondTouchAt, undefined);
});

// ── No-show ──────────────────────────────────────────────────────────────────

test("no-show: o robô fica com ele enquanto remarca; um dia sem resposta, vai pras SDRs #R-128", async () => {
  const S = iso("2026-12-07 11:00");
  const furo = (id, i, extra = {}) => ({
    id, name: "Carla", phone: PHONE(i), stage: "No show", stageSince: S, callAt: "2026-12-07T10:00", createdAt: iso("2026-12-01 10:00"),
    sdrLog: { noshowFor: S, noshowVia: "template", noshowAt: iso("2026-12-07 11:01") }, ...extra,
  });
  const repo = await world({
    leads: [
      furo("humano", 1),
      furo("robo", 2, { owner: SDR_BOT_USER }),
      furo("conversa", 3),
      furo("pessoa", 4, { sdrTeam: { out: { at: iso("2026-12-07 15:00"), by: "manu" } } }),
      furo("antigo", 5, { stageSince: iso("2026-11-02 11:00"), sdrLog: { noshowFor: iso("2026-11-02 11:00"), noshowVia: "template", noshowAt: iso("2026-11-02 11:01") } }),
      furo("closer", 6, { sdrTeam: { talk: { at: iso("2026-12-07 15:00"), by: "leo" } } }),
    ],
    threads: [
      { id: PHONE(1), phone: PHONE(1), leadId: "humano", lastAt: iso("2026-12-07 11:01"), lastDir: "out" },
      { id: PHONE(2), phone: PHONE(2), leadId: "robo", lastAt: iso("2026-12-07 11:01"), lastDir: "out" },
      { id: PHONE(3), phone: PHONE(3), leadId: "conversa", lastAt: iso("2026-12-07 20:00"), lastDir: "in" },
    ],
    messages: [{ id: "c1", thread: PHONE(3), leadId: "conversa", direction: "in", text: "pode ser amanhã?", at: iso("2026-12-07 20:00") }],
  });
  const wa = makeWa({ approved: ["sdr_remarcar_noshow", "sdr_retomada_conversa", "sdr_resgate_conversa"] });
  // Antes de passar, o no-show é do robô: ele responde na hora, sem esperar a dona.
  const humano0 = await repo.get("leads", "humano");
  assert.equal(noshowWithRobot(humano0, ms("2026-12-07 15:00")), true);
  assert.equal(teamHold({ cfg: CFG, lead: { ...humano0, sdrTeam: { window: { from: iso("2026-12-07 09:00"), by: "ana" } } }, msgs: [{ direction: "in", at: iso("2026-12-07 14:59") }], nowMs: ms("2026-12-07 15:00") }), null);

  await tickAt(repo, wa, "2026-12-07 16:00");
  const pessoa = await repo.get("leads", "pessoa");
  assert.equal(pessoa.sdrLog.noshowHandoffVia, "pessoa", "pessoa falou com ele: passa na hora");
  assert.equal(pessoa.sdrTeam.window.by, "manu");
  const closer = await repo.get("leads", "closer");
  assert.equal(closer.sdrLog.noshowHandoffVia, "pessoa");
  assert.equal(closer.sdrTeam.window.by, "ana", "closer que ligou não vira dona: fica o SDR do card");

  await tickAt(repo, wa, "2026-12-08 11:30");
  assert.equal(wa.sent.length, 0, "a 2ª tentativa do dia seguinte não sai com o horário das SDRs");
  const humano = await repo.get("leads", "humano");
  assert.equal(humano.sdrLog.noshowHandoffFor, S);
  assert.deepEqual(humano.sdrTeam.window, { from: iso("2026-12-08 11:30"), by: "ana", via: "noshow" });
  assert.equal(noshowWithRobot(humano, ms("2026-12-08 11:31")), false);
  const robo = await repo.get("leads", "robo");
  assert.equal(robo.sdrLog.noshowHandoffVia, "silencio");
  assert.equal(robo.sdrTeam, undefined, "card do Robô SDR fica sem dona, na lista de No show do time");
  assert.equal((await repo.get("leads", "conversa")).sdrLog.noshowHandoffFor, undefined, "lead conversando com o robô continua com ele");
  const antigo = await repo.get("leads", "antigo");
  assert.equal(antigo.sdrLog.noshowHandoffFor, undefined, "furo de antes de ligar a regra não ganha dona");
  assert.equal(antigo.sdrTeam, undefined);
});

// ── Reativação de sexta ──────────────────────────────────────────────────────

test("sexta: reativa a base parada, primeiro quem já conversou, uma vez por mês; resposta até 17h volta pro Novo lead #R-129", async () => {
  const parado = (id, i, extra = {}) => ({ id, name: "Carla Souza", phone: PHONE(i), stage: "Nutrição", stageSince: iso("2026-11-20 10:00"), createdAt: iso("2026-11-10 10:00"), ...extra });
  const thread = (i, leadId, at, lastDir = "out", lastText = "") => ({ id: PHONE(i), phone: PHONE(i), leadId, lastAt: iso(at), lastDir, lastText });
  const repo = await world({
    sdrBot: { fridayReactivation: true },
    leads: [
      parado("mudo", 1, { createdAt: iso("2026-11-15 10:00") }),
      parado("falou", 2),
      parado("recente", 3, { stageSince: iso("2026-12-08 10:00") }),
      parado("dona", 4, { stage: "Qualificando", sdrTeam: { out: { at: iso("2026-12-10 10:00"), by: "ana" }, window: { from: iso("2026-12-10 10:00"), by: "ana", via: "out" } } }),
      parado("mes", 5, { sdrLog: { friday: { lastAt: iso("2026-11-27 09:10") } } }),
      parado("naoquer", 6),
      parado("cadencia", 7, { stage: "Dia 3" }),
      parado("noshow", 8, { stage: "No show", callAt: "2026-11-19T10:00" }),
    ],
    threads: [
      thread(1, "mudo", "2026-11-21 10:00"),
      thread(2, "falou", "2026-11-25 10:00", "in", "vou ver e te falo"),
      thread(6, "naoquer", "2026-11-25 10:00", "in", "não tenho interesse"),
      thread(8, "noshow", "2026-11-19 11:00"),
    ],
    messages: [{ id: "f1", thread: PHONE(2), leadId: "falou", direction: "in", text: "vou ver e te falo", at: iso("2026-11-25 10:00") }],
  });
  const wa = makeWa({ approved: ["sdr_retomada_novidades"] });
  await tickAt(repo, wa, "2026-12-10 09:10");
  assert.equal(wa.sent.length, 0, "quinta não");
  await tickAt(repo, wa, "2026-12-11 09:10");
  assert.deepEqual(wa.sent.map((s) => s.to), [PHONE(2), PHONE(1), PHONE(8)], "quem já conversou primeiro, depois os mais novos");
  assert.ok(wa.sent.every((s) => s.name === "sdr_retomada_novidades" && s.params[0] === "Carla"));
  await tickAt(repo, wa, "2026-12-11 09:40");
  assert.equal(wa.sent.length, 3, "cada lead uma vez");

  // "falou" responde às 09:50 (horário delas): volta pro Novo lead como lead novo.
  await repo.create("wa_messages", { id: "r1", thread: PHONE(2), leadId: "falou", saas: "leverads", direction: "in", text: "oi, quero sim", at: iso("2026-12-11 09:50") });
  await repo.update("wa_threads", PHONE(2), { lastAt: iso("2026-12-11 09:50"), lastDir: "in", lastText: "oi, quero sim" });
  await tickAt(repo, wa, "2026-12-11 10:00");
  const falou = await repo.get("leads", "falou");
  assert.equal(falou.sdrLog.friday.replyTo, "sdrs");
  assert.equal(falou.stage, "Novo lead");
  assert.equal(falou.cadenciaDesde, iso("2026-12-11 10:00"), "a cadência de 7 dias recomeça");
  const msgs = (await repo.list("wa_messages")).filter((m) => m.leadId === "falou");
  assert.deepEqual(teamHold({ cfg: CFG, lead: falou, msgs, nowMs: ms("2026-12-11 10:05") }), { why: "lead_novo", until: iso("2026-12-11 10:10") });

  // "mudo" responde às 17:30: fica com o robô.
  await repo.create("wa_messages", { id: "r2", thread: PHONE(1), leadId: "mudo", saas: "leverads", direction: "in", text: "oi", at: iso("2026-12-11 17:30") });
  await repo.update("wa_threads", PHONE(1), { lastAt: iso("2026-12-11 17:30"), lastDir: "in" });
  await tickAt(repo, wa, "2026-12-11 17:35");
  const mudo = await repo.get("leads", "mudo");
  assert.equal(mudo.sdrLog.friday.replyTo, "robo");
  assert.equal(mudo.stage, "Nutrição");

  // Na sexta seguinte ninguém repete: uma vez a cada 30 dias.
  await tickAt(repo, wa, "2026-12-18 09:10");
  assert.equal(wa.sent.filter((s) => [PHONE(1), PHONE(2), PHONE(8)].includes(s.to)).length, 3);
});

// ── O agente (OpenBot) ───────────────────────────────────────────────────────

async function agentWorld(nowRef) {
  const repo = await world({
    sdrBot: { conversation: true, agentSince: "2026-01-01T00:00:00.000Z" },
    leads: [
      {
        id: "L1", name: "Rafael", phone: "41999990000", stage: "Novo lead", owner: "ana", createdAt: iso("2026-12-07 13:00"),
        sdrTeam: { out: { at: iso("2026-12-07 13:05"), by: "ana" }, window: { from: iso("2026-12-07 13:05"), by: "ana", via: "out" } },
      },
      { id: "L2", name: "Bia", phone: "41999991111", stage: "Novo lead", createdAt: iso("2026-12-01 10:00") },
    ],
    threads: [{ id: "5541999990000", phone: "5541999990000", leadId: "L1", name: "Rafael" }],
    messages: [
      { id: "m1", thread: "5541999990000", leadId: "L1", direction: "in", text: "oi", at: iso("2026-12-07 13:00") },
      { id: "m2", thread: "5541999990000", leadId: "L1", direction: "in", text: "como funciona?", at: iso("2026-12-07 13:50") },
    ],
  });
  const sent = [];
  const wa = { configured: () => true, sendText: async (to, text) => { sent.push({ to, text }); return { messageId: "wm_" + sent.length }; } };
  const agent = makeSdrAgent({ repo, whatsapp: wa, now: () => nowRef.t, partDelayMs: 0, log: { warn: () => {} } });
  return { repo, agent, sent };
}

test("agente: espera os 30 min da dona (team_hold com a hora), depois responde; a fila pergunta pela rota holds #R-125", async () => {
  const nowRef = { t: brt("2026-12-07 14:00") };
  const { agent, sent } = await agentWorld(nowRef);
  const r = await agent.send("L1", { parts: ["Oiii Rafael"] });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { ok: false, error: "team_hold", why: "sdr_dona", until: iso("2026-12-07 14:20"), by: "ana" });
  const h = await agent.holds({ leadIds: ["L1", "L2", "nao-existe"] });
  assert.deepEqual(Object.keys(h.body.holds), ["L1"]);
  nowRef.t = brt("2026-12-07 14:21");
  assert.equal((await agent.send("L1", { parts: ["Oiii Rafael, te explico"] })).status, 200);
  assert.equal(sent.length, 1);
});

test("agente: a SDR respondeu pelo CRM novo depois do lead, a resposta do robô não sai #R-126", async () => {
  const nowRef = { t: brt("2026-12-07 14:00") };
  const { agent, repo, sent } = await agentWorld(nowRef);
  const r = await agent.team({ events: [{ leadId: "L1", kind: "out", at: iso("2026-12-07 13:55"), by: "ana" }, { leadId: "sumiu", kind: "out", at: iso("2026-12-07 13:55"), by: "ana" }, { leadId: "L1", kind: "voo", at: iso("2026-12-07 13:55"), by: "ana" }] });
  assert.deepEqual(r.body, { ok: true, leads: 2, updated: 1, missing: ["sumiu"] });
  assert.equal((await repo.get("leads", "L1")).sdrTeam.out.at, iso("2026-12-07 13:55"));
  nowRef.t = brt("2026-12-07 14:25"); // passou dos 30 min do lead, mas ela já respondeu
  const s = await agent.send("L1", { parts: ["Oiii Rafael"] });
  assert.deepEqual([s.status, s.body.error], [409, "human_answered"]);
  assert.equal(sent.length, 0);
  // A fila fecha o job sem acordar o agente: o lead está respondido.
  const h = await agent.holds({ leadIds: ["L1"] });
  assert.deepEqual(h.body, { ok: true, holds: {}, answered: { L1: iso("2026-12-07 13:55") } });
});

// ── Dono da call ─────────────────────────────────────────────────────────────

test("call que o robô marca nos 7 dias úteis da SDR fica no nome dela; fora deles, no Robô SDR #R-130", async () => {
  const repo = await world({});
  const window = { from: iso("2026-12-07 09:05"), by: "manu", via: "out" };
  const lead = { id: "L1", saas: "leverads", owner: "ana", stage: "Qualificando", createdAt: iso("2026-12-07 09:00"), sdrTeam: { window } };
  const move = (l, when) => applyStageMove(repo, { lead: l, toStage: "Call agendada", patch: { callAt: "2026-12-17T10:00" }, author: SDR_AUTHOR, now: brt(when) });
  assert.equal((await move(lead, "2026-12-07 23:00")).owner, "manu", "de noite, mas nos dias dela");
  assert.equal((await move(lead, "2026-12-16 10:00")).owner, SDR_BOT_USER, "venceu a janela");
  assert.equal((await move({ ...lead, sdrTeam: { window: { ...window, by: "leo" } } }, "2026-12-07 23:00")).owner, SDR_BOT_USER, "janela de quem não é SDR não conta");
  await repo.update("products", "leverads", { sdrBot: { enabled: true } });
  assert.equal((await move(lead, "2026-12-07 23:00")).owner, SDR_BOT_USER, "sem o horário das SDRs, a regra de quem agenda");
});

// ── O que a revisão de 07/12 achou ───────────────────────────────────────────

const TODOS = [...DAILY, "sdr_retomada_novidades", "sdr_encerramento_atendimento"];

test("ligação em que a SDR falou com o lead conta como resposta: agente, retomada e corte da escada #R-126", async () => {
  // Retomada do dia: a Ana falou com ele por telefone hoje cedo.
  const repo = await world({
    sdrBot: { dailyRetomada: true },
    leads: [donaDesdeSegunda({ sdrTeam: { ...donaDesdeSegunda().sdrTeam, talk: { at: iso("2026-12-09 09:01"), by: "ana" } } })],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-07 08:59"), lastDir: "in" }],
    messages: [{ id: "i", thread: PHONE(1), leadId: "L1", direction: "in", text: "oi", at: iso("2026-12-07 08:59") }],
  });
  const wa = makeWa({ approved: TODOS });
  await tickAt(repo, wa, "2026-12-09 10:30");
  assert.equal(wa.sent.length, 0, "ela já falou com ele hoje");
  // Corte da escada: encerramento na segunda, a Ana falou com ele na terça.
  const corte = (sdrBot) => world({
    sdrBot: { ladder: true, ...sdrBot },
    leads: [{
      id: "C", name: "Carla", phone: PHONE(7), stage: "Qualificando", stageSince: iso("2026-11-20 10:00"), createdAt: iso("2026-11-10 10:00"),
      sdrLog: { firstTouchAt: iso("2026-11-10 10:05"), firstTouchVia: "template", ladder: { at: iso("2026-11-10 10:05"), step: 1, lastAt: iso("2026-12-07 10:00"), warm: false, done: true } },
      sdrTeam: { talk: { at: iso("2026-12-08 15:00"), by: "ana" } },
    }],
  });
  const ligada = await corte({});
  await tickAt(ligada, makeWa({ approved: TODOS }), "2026-12-09 11:00");
  assert.equal((await ligada.get("leads", "C")).stage, "Qualificando", "ela falou depois do encerramento: não vai pra Nutrição");
  const desligada = await corte({ teamHours: false });
  await tickAt(desligada, makeWa({ approved: TODOS }), "2026-12-09 11:00");
  assert.equal((await desligada.get("leads", "C")).stage, "Nutrição", "sem a regra, o robô é o de antes");
});

test("regra desligada no produto: carimbo da ponte não mexe no robô (escada) #R-126", async () => {
  const base = { id: "U", name: "Carla Souza", phone: PHONE(2), stage: "Qualificando", stageSince: iso("2026-11-15 10:00"), createdAt: iso("2026-10-10 10:00") };
  const com = await world({ sdrBot: { teamHours: false, ladder: true }, leads: [{ ...base, sdrTeam: { out: { at: iso("2026-11-30 10:00"), by: "leo" } } }] });
  const wa = makeWa({ approved: TODOS });
  await tickAt(com, wa, "2026-12-09 10:00");
  assert.deepEqual(wa.sent, [], "o robô nunca falou com ele: a escada não o pega por causa da ponte");
});

test("sexta e escada no mesmo ciclo: um template só, e o carimbo da escada fica #R-129", async () => {
  const repo = await world({
    sdrBot: { ladder: true, fridayReactivation: true },
    leads: [
      {
        id: "W", name: "Carla Souza", phone: PHONE(1), stage: "Qualificando", stageSince: iso("2026-11-15 10:00"), createdAt: iso("2026-11-10 10:00"),
        sdrLog: { firstTouchAt: iso("2026-11-10 10:05"), firstTouchVia: "template" },
      },
      // Closer falou com ele pelo CRM novo anteontem (sem janela): não está parado.
      { id: "K", name: "Bia Lima", phone: PHONE(2), stage: "Nutrição", stageSince: iso("2026-10-01 10:00"), createdAt: iso("2026-09-10 10:00"), sdrTeam: { talk: { at: iso("2026-12-09 15:00"), by: "leo" } } },
    ],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "W", lastAt: iso("2026-11-20 10:00"), lastDir: "in", lastText: "vou pensar" }],
    messages: [
      { id: "o1", thread: PHONE(1), leadId: "W", direction: "out", author: SDR_AUTHOR, via: "flow", text: "oi", at: iso("2026-11-10 10:05") },
      { id: "i1", thread: PHONE(1), leadId: "W", direction: "in", text: "vou pensar", at: iso("2026-11-20 10:00") },
    ],
  });
  const wa = makeWa({ approved: TODOS });
  await tickAt(repo, wa, "2026-12-11 09:10");
  assert.equal(wa.sent.length, 1, JSON.stringify(wa.sent));
  const w = await repo.get("leads", "W");
  assert.ok(w.sdrLog.ladder?.lastAt, "a escada saiu e o carimbo dela ficou");
  assert.equal(w.sdrLog.friday, undefined);
});

test("retomada diária não sai no no-show que o robô ainda está remarcando #R-127 #R-128", async () => {
  const S = iso("2026-12-09 11:00");
  const repo = await world({
    sdrBot: { dailyRetomada: true },
    leads: [donaDesdeSegunda({
      stage: "No show", stageSince: S, callAt: "2026-12-09T10:00",
      sdrLog: { firstTouchAt: iso("2026-12-07 09:05"), firstTouchVia: "human", noshowFor: S, noshowVia: "template", noshowAt: iso("2026-12-09 11:01") },
    })],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-09 11:01"), lastDir: "out", lastOutAuthor: SDR_AUTHOR }],
    messages: [
      { id: "i0", thread: PHONE(1), leadId: "L1", direction: "in", text: "quero saber", at: iso("2026-12-07 09:00") },
      { id: "r1", thread: PHONE(1), leadId: "L1", direction: "out", author: SDR_AUTHOR, via: "flow", text: "resgate", at: iso("2026-12-09 11:01") },
    ],
  });
  const wa = makeWa({ approved: TODOS });
  await tickAt(repo, wa, "2026-12-10 10:30");
  assert.deepEqual(wa.sent, []);
});

test("lead sem nome: a retomada de sempre, dia sim, dia não (nunca o texto do dia anterior) #R-127", async () => {
  const repo = await world({
    sdrBot: { dailyRetomada: true },
    leads: [donaDesdeSegunda({ name: "PECAS" })],
    threads: [{ id: PHONE(1), phone: PHONE(1), leadId: "L1", lastAt: iso("2026-12-07 08:59"), lastDir: "in" }],
    messages: [{ id: "i", thread: PHONE(1), leadId: "L1", direction: "in", text: "oi", at: iso("2026-12-07 08:59") }],
  });
  const wa = makeWa({ approved: TODOS });
  const days = [];
  for (const d of ["08", "09", "10", "11", "14", "15"]) {
    const before = wa.sent.length;
    await tickAt(repo, wa, `2026-12-${d} 10:30`);
    if (wa.sent.length > before) days.push(d);
  }
  assert.deepEqual(days, ["08", "10", "14"]);
  assert.ok(wa.sent.every((s) => s.name === "sdr_retomada_conversa" && s.params[0] === "de novo"));
});

test("no-show que respondeu ao resgate depois de 50h passa às SDRs 24h depois da resposta #R-128", async () => {
  const S = iso("2026-12-07 11:00");
  const repo = await world({
    leads: [{
      id: "X", name: "Carla", phone: PHONE(5), stage: "No show", stageSince: S, callAt: "2026-12-07T10:00", createdAt: iso("2026-12-01 10:00"),
      sdrLog: { noshowFor: S, noshowVia: "template", noshowAt: iso("2026-12-07 11:01") },
    }],
    threads: [{ id: PHONE(5), phone: PHONE(5), leadId: "X", lastAt: iso("2026-12-09 13:00"), lastDir: "in" }],
    messages: [{ id: "c1", thread: PHONE(5), leadId: "X", direction: "in", text: "semana que vem talvez", at: iso("2026-12-09 13:00") }],
  });
  const wa = makeWa({ approved: TODOS });
  await tickAt(repo, wa, "2026-12-10 10:00");
  assert.equal((await repo.get("leads", "X")).sdrLog.noshowHandoffFor, undefined, "ainda não fez 24h da resposta");
  const x0 = await repo.get("leads", "X");
  assert.equal(noshowWithRobot(x0, ms("2026-12-10 10:00"), ms("2026-12-09 13:00")), true, "73h do furo, mas 21h da conversa: segue com o robô");
  await tickAt(repo, wa, "2026-12-10 14:00");
  const x = await repo.get("leads", "X");
  assert.equal(x.sdrLog.noshowHandoffFor, S);
  assert.deepEqual(x.sdrTeam.window, { from: iso("2026-12-10 14:00"), by: "ana", via: "noshow" });
});

test("lead que já escreveu e que a SDR discou: a resposta do agente e o 1º toque não saem juntos #R-125", async () => {
  const repo = await world({
    sdrBot: { conversation: true, agentSince: "2026-01-01T00:00:00.000Z", firstTouchDelayMin: 1 },
    leads: [{ id: "N", name: "Rafael Silva", phone: PHONE(3), stage: "Novo lead", createdAt: iso("2026-12-07 10:00"), sdrTeam: { dial: { at: iso("2026-12-07 10:02"), by: "ana" } } }],
    threads: [{ id: PHONE(3), phone: PHONE(3), leadId: "N", lastAt: iso("2026-12-07 10:01"), lastDir: "in" }],
    messages: [{ id: "i", thread: PHONE(3), leadId: "N", direction: "in", text: "quero saber mais", at: iso("2026-12-07 10:01") }],
  });
  const wa = makeWa({ approved: TODOS });
  await tickAt(repo, wa, "2026-12-07 10:10");
  await tickAt(repo, wa, "2026-12-07 10:15");
  assert.deepEqual(wa.sent, [], "acabou a espera do lead novo: a vez é do agente");
  await tickAt(repo, wa, "2026-12-07 10:21");
  assert.equal(wa.sent.length, 1, "o agente não respondeu em 10 min: o 1º toque sai");
});
