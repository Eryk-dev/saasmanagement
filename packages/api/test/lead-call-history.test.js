// Histórico de calls (Leo, 07/08): callAt é um campo só — sobrescrever/limpar
// um callAt que JÁ PASSOU arquiva o antigo em lead.callHistory, pra call feita
// nunca sumir da agenda. Futuro remarcado NÃO arquiva (não aconteceu).
import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");

async function buildApp() {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [{ stage: "Follow-up", kind: "followup" }] });
  const app = Fastify();
  registerRoutes(app, repo);
  return { app, repo };
}

const PAST = "2026-08-06T16:00";     // já aconteceu
const PAST2 = "2026-08-06T19:30";
const FUTURE = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16);

test("remarcar por cima de call PASSADA arquiva em callHistory (com o closer)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "l1", saas: "leverads", stage: "Follow-up", closer: "leonardo", callAt: PAST });

  await app.inject({ method: "PATCH", url: "/api/leads/l1", payload: { callAt: FUTURE } });
  let l = await repo.get("leads", "l1");
  assert.equal(l.callAt, FUTURE);
  assert.deepEqual(l.callHistory, [{ at: PAST, closer: "leonardo" }]);

  // Repetir o MESMO horário não duplica; sobrescrever de novo com outro
  // passado arquiva o segundo também.
  await app.inject({ method: "PATCH", url: "/api/leads/l1", payload: { callAt: FUTURE } });
  await repo.update("leads", "l1", { callAt: PAST2 });
  await app.inject({ method: "PATCH", url: "/api/leads/l1", payload: { callAt: "" } }); // limpar também arquiva
  l = await repo.get("leads", "l1");
  assert.deepEqual(l.callHistory.map((h) => h.at), [PAST, PAST2]);
  assert.equal(l.callAt, "");
  await app.close();
});

test("call FUTURA sobrescrita não arquiva (não aconteceu)", async () => {
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "l2", saas: "leverads", stage: "Follow-up", callAt: FUTURE });
  await app.inject({ method: "PATCH", url: "/api/leads/l2", payload: { callAt: "" } });
  const l = await repo.get("leads", "l2");
  assert.equal(l.callHistory, undefined);
  await app.close();
});

// 2ª REUNIÃO (Leo, 28/10/2026): a call anterior vai pro histórico COM a sala
// dela (meetEventId/callUrl), e a nova nasce com os campos do Meet zerados
// pelo cliente — o espelho `meetings` mantém a sala da reunião arquivada.
test("2ª reunião: a call passada arquiva a sala junto e o espelho de reuniões a preserva", async () => {
  const { callsOfLead } = await import("../src/crm/meetings.js");
  const { app, repo } = await buildApp();
  await repo.create("leads", { id: "l3", saas: "leverads", stage: "Call agendada", closer: "leonardo", callAt: PAST, callUrl: "https://meet.google.com/aaa-bbbb-ccc", meetEventId: "ev1" });
  await app.inject({ method: "PATCH", url: "/api/leads/l3", payload: { callAt: FUTURE, callConfirmed: false, callUrl: "", meetEventId: "", meetScheduledAt: "", meetOrganizer: "", calCallEventId: "", calCallUser: "" } });
  const l = await repo.get("leads", "l3");
  assert.equal(l.callAt, FUTURE);
  assert.equal(l.callUrl, "", "a nova call nasce sem sala (o servidor cria outra)");
  assert.deepEqual(l.callHistory, [{ at: PAST, closer: "leonardo", meetEventId: "ev1", callUrl: "https://meet.google.com/aaa-bbbb-ccc" }]);
  const calls = callsOfLead(l);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].eventId, "ev1", "a reunião arquivada lembra a própria sala");
  assert.equal(calls[1].current, true);
  await app.close();
});

// O callAt é hora de Brasília sem fuso e o servidor roda em UTC: remarcar uma
// call de daqui a 1 h não pode arquivá-la como feita (Jurandir, 09/12/2026:
// remarcada às 8h25 das 9h para as 16h, a Agenda seguiu ocupando as 9h).
test("call de daqui a 1 h (hora de Brasília) remarcada com o servidor em UTC não arquiva", async () => {
  const tz = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    const brt = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 16);
    const soon = brt(Date.now() + 3600000);
    const later = brt(Date.now() + 8 * 3600000);
    const { app, repo } = await buildApp();
    await repo.create("leads", { id: "l4", saas: "leverads", stage: "Follow-up", closer: "leonardo", callAt: soon });
    await app.inject({ method: "PATCH", url: "/api/leads/l4", payload: { callAt: later } });
    const l = await repo.get("leads", "l4");
    assert.equal(l.callAt, later);
    assert.equal(l.callHistory, undefined);
    await app.close();
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});
