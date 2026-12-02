// Google Meet — client OAuth (troca de code, refresh, criação de evento com
// Meet) e rotas (status, auth-url com state anti-CSRF, callback, POST
// /api/leads/:id/meet gravando callUrl). Tudo offline com fetch mockado.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");
const { makeGoogle } = await import("../src/google/google.js");

// id_token fake com e-mail no payload (assinatura não é validada — display only)
const idToken = () => `x.${Buffer.from(JSON.stringify({ email: "time@leverads.com.br" })).toString("base64url")}.y`;

function makeGoogleFetch() {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const ok = (body) => ({ status: 200, json: async () => body });
    if (String(url).includes("oauth2.googleapis.com/token")) {
      const params = Object.fromEntries(new URLSearchParams(String(init.body)));
      if (params.grant_type === "authorization_code") {
        return ok({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, id_token: idToken() });
      }
      return ok({ access_token: "at-2", expires_in: 3600 });
    }
    if (String(url).includes("/calendars/primary/events")) {
      return ok({ id: "ev1", hangoutLink: "https://meet.google.com/abc-defg-hij", htmlLink: "https://calendar.google.com/event?eid=1" });
    }
    if (String(url).includes("meet.googleapis.com/v2/spaces/abc-defg-hij")) {
      return ok({ name: "spaces/sp123", meetingCode: "abc-defg-hij" });
    }
    if (String(url).includes("meet.googleapis.com/v2/spaces/sp123")) {
      return ok({}); // PATCH de config aceito
    }
    return ok({});
  };
  f.calls = calls;
  return f;
}

test("google client: exchangeCode persiste refresh token + conta; accessToken renova; evento sai com Meet", async () => {
  const repo = makeMemRepo();
  const f = makeGoogleFetch();
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });

  assert.equal(g.configured(), true);
  assert.equal(await g.connected(), false);
  assert.ok(g.authUrl("https://x/cb", "st1").includes("state=st1"));

  const rec = await g.exchangeCode("code-1", "https://x/cb");
  assert.equal(rec.refreshToken, "rt-1");
  assert.equal(rec.account, "time@leverads.com.br");
  assert.equal(await g.connected(), true);

  const ev = await g.createMeetEvent({
    summary: "Call LeverAds · Ana",
    start: { dateTime: "2026-07-14T15:00:00", timeZone: "America/Sao_Paulo" },
    end: { dateTime: "2026-07-14T15:45:00", timeZone: "America/Sao_Paulo" },
    attendees: ["ana@x.com", "closer@leverads.com.br"],
  });
  assert.equal(ev.meetUrl, "https://meet.google.com/abc-defg-hij");
  const calReq = f.calls.find((c) => c.url.includes("/calendars/primary/events"));
  assert.ok(calReq.url.includes("conferenceDataVersion=1"));
  const sent = JSON.parse(calReq.init.body);
  assert.deepEqual(sent.attendees.map((a) => a.email), ["ana@x.com", "closer@leverads.com.br"]);
  assert.equal(sent.start.timeZone, "America/Sao_Paulo");
  assert.equal(sent.conferenceData.createRequest.conferenceSolutionKey.type, "hangoutsMeet");

  // sala: aberta + gravação + transcrição (3 PATCHes com updateMask próprios)
  const applied = await g.configureSpace("abc-defg-hij");
  assert.deepEqual(applied, { open: true, recording: true, transcription: true });
  const patches = f.calls.filter((c) => c.url.includes("spaces/sp123") && c.init.method === "PATCH");
  assert.equal(patches.length, 3);
  assert.ok(patches[0].url.includes("config.accessType"));
  assert.equal(JSON.parse(patches[0].init.body).config.accessType, "OPEN");
  assert.ok(patches[1].url.includes("recordingConfig.autoRecordingGeneration"));
  assert.ok(patches[2].url.includes("transcriptionConfig.autoTranscriptionGeneration"));
});

test("rotas: status/auth-url/callback com state + POST /leads/:id/meet grava callUrl", async () => {
  const repo = makeMemRepo();
  // UniqueKids: produto do Workspace da conta do time — o único em que a rota
  // ainda cria o Meet sem conta pessoal (nos demais, exige o @leverads do closer).
  await repo.create("products", { id: "uniquekids", name: "UniqueKids", funnel: [] });
  await repo.create("leads", { id: "le1", saas: "uniquekids", name: "Ana", company: "Loja X", callAt: "2026-07-14T15:00", email: "ana@x.com" });
  const g = makeGoogle({ fetch: makeGoogleFetch(), clientId: "cid", clientSecret: "sec", repo });
  const app = Fastify();
  registerRoutes(app, repo, { google: g });

  // ainda não conectado
  let st = (await app.inject({ url: "/api/google/status" })).json();
  assert.deepEqual(st, { configured: true, connected: false, account: "", driveReadonly: false, meetCalendar: "primary" });
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/le1/meet" })).statusCode, 424);

  // auth-url emite state; callback com state desconhecido é 400
  const { url } = (await app.inject({ url: "/api/google/auth-url" })).json();
  const state = new URL(url).searchParams.get("state");
  assert.ok(state);
  assert.equal((await app.inject({ url: "/api/google/callback?code=c&state=errado" })).statusCode, 400);
  const cb = await app.inject({ url: `/api/google/callback?code=c&state=${state}` });
  assert.equal(cb.statusCode, 200);
  assert.ok(cb.body.includes("Google conectado"));

  st = (await app.inject({ url: "/api/google/status" })).json();
  assert.equal(st.connected, true);
  assert.equal(st.account, "time@leverads.com.br");

  // cria o Meet: convidados = lead + extras do body (dedup, inválido fora),
  // sala configurada, callUrl/meetEventId/meetGuests gravados no lead
  const meet = (await app.inject({ method: "POST", url: "/api/leads/le1/meet", payload: { guests: ["closer@leverads.com.br", "ana@x.com", "invalido"] } })).json();
  assert.equal(meet.callUrl, "https://meet.google.com/abc-defg-hij");
  assert.deepEqual(meet.attendees, ["ana@x.com", "closer@leverads.com.br"]);
  assert.deepEqual(meet.meetConfig, { open: true, recording: true, transcription: true });
  const lead = await repo.get("leads", "le1");
  assert.equal(lead.callUrl, "https://meet.google.com/abc-defg-hij");
  assert.equal(lead.meetEventId, "ev1");
  assert.equal(lead.meetGuests, "closer@leverads.com.br"); // extra persistido pro próximo Meet
  const acts = (await repo.list("activities")).filter((a) => a.lead === "le1");
  assert.ok(acts.some((a) => a.meta?.event === "meet_created"));

  assert.equal((await app.inject({ method: "POST", url: "/api/leads/nao-existe/meet" })).statusCode, 404);
  await app.close();
});

test("createMeetEvent: calendário configurado inacessível (404) não trava a call — cai no primário e avisa", async () => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).includes("oauth2.googleapis.com/token")) return { status: 200, json: async () => ({ access_token: "at", expires_in: 3600 }) };
    if (String(url).includes("/calendars/primary/events")) {
      return { status: 200, json: async () => ({ id: "ev9", hangoutLink: "https://meet.google.com/xyz-abcd-efg" }) };
    }
    // qualquer outro calendário: a conta conectada não enxerga
    return { status: 404, json: async () => ({ error: { message: "Not Found" } }) };
  };
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });

  const ev = await g.createMeetEvent({ summary: "s", start: {}, end: {}, calendarId: "contato@leverads.com.br" });
  assert.equal(ev.meetUrl, "https://meet.google.com/xyz-abcd-efg");
  assert.equal(ev.calendarId, "primary");
  assert.equal(ev.fellBackFrom, "contato@leverads.com.br");
  assert.ok(calls.some((u) => u.includes("/calendars/contato%40leverads.com.br/events")), "tentou o configurado primeiro");

  // 404 no PRÓPRIO primário (conta sem calendário/desconectada) vira mensagem
  // que diz o que fazer, com a conta no texto — não o "Not Found" cru do Google.
  const f404 = async (url) => (String(url).includes("token")
    ? { status: 200, json: async () => ({ access_token: "at", expires_in: 3600 }) }
    : { status: 404, json: async () => ({ error: { message: "Not Found" } }) });
  const g2 = makeGoogle({ fetch: f404, clientId: "cid", clientSecret: "sec", repo });
  await assert.rejects(() => g2.createMeetEvent({ summary: "s", start: {}, end: {} }), (err) => {
    assert.match(err.message, /contato@uniquebox\.com\.br/);
    assert.match(err.message, /Ajustes → Integrações/);
    return true;
  });
});

test("createMeetEvent: cria o evento no calendarId indicado (controle do remetente do convite)", async () => {
  const repo = makeMemRepo();
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const ok = (b) => ({ status: 200, json: async () => b });
    if (String(url).includes("oauth2.googleapis.com/token")) return ok({ access_token: "at", refresh_token: "rt", expires_in: 3600, id_token: idToken() });
    if (String(url).includes("/events?")) return ok({ id: "ev", hangoutLink: "https://meet.google.com/xyz", htmlLink: "" });
    return ok({});
  };
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });
  await g.exchangeCode("c", "https://x/cb");
  await g.createMeetEvent({ summary: "s", start: {}, end: {}, calendarId: "contato@leverads.com.br" });
  const ev = calls.find((c) => c.url.includes("/events?"));
  assert.match(ev.url, /\/calendars\/contato%40leverads\.com\.br\/events/); // e-mail encodado no path
  // default segue primary
  const calls2 = [];
  const f2 = makeGoogleFetch(); const g2 = makeGoogle({ fetch: f2, clientId: "cid", clientSecret: "sec", repo: makeMemRepo() });
  await g2.exchangeCode("c", "https://x/cb");
  await g2.createMeetEvent({ summary: "s", start: {}, end: {} });
  assert.ok(f2.calls.some((c) => c.url.includes("/calendars/primary/events")));
});

test("POST /meet: e-mail do body entra nos convidados", async () => {
  const repo = makeMemRepo();
  await repo.create("leads", { id: "le2", saas: "uniquekids", name: "Bia" });
  const g = makeGoogle({ fetch: makeGoogleFetch(), clientId: "cid", clientSecret: "sec", repo });
  const app = Fastify();
  registerRoutes(app, repo, { google: g });
  const state = new URL((await app.inject({ url: "/api/google/auth-url" })).json().url).searchParams.get("state");
  await app.inject({ url: `/api/google/callback?code=c&state=${state}` });
  const meet = (await app.inject({ method: "POST", url: "/api/leads/le2/meet", payload: { email: "bia@cliente.com" } })).json();
  assert.ok(meet.attendees.includes("bia@cliente.com"));
  await app.close();
});

test("POST /meet/cancel: call desmarcada apaga o evento e zera a sala; call marcada não apaga (409)", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "uniquekids", name: "UniqueKids", funnel: [] });
  await repo.create("leads", { id: "le3", saas: "uniquekids", name: "Caio", callAt: "2026-07-14T15:00", email: "caio@x.com" });
  const f = makeGoogleFetch();
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });
  const app = Fastify();
  registerRoutes(app, repo, { google: g });
  const state = new URL((await app.inject({ url: "/api/google/auth-url" })).json().url).searchParams.get("state");
  await app.inject({ url: `/api/google/callback?code=c&state=${state}` });
  await app.inject({ method: "POST", url: "/api/leads/le3/meet" });
  assert.equal((await repo.get("leads", "le3")).meetEventId, "ev1");

  // call ainda marcada: nada é apagado
  const marcada = await app.inject({ method: "POST", url: "/api/leads/le3/meet/cancel" });
  assert.equal(marcada.statusCode, 409);
  assert.equal((await repo.get("leads", "le3")).meetEventId, "ev1");
  assert.equal(f.calls.some((c) => c.init?.method === "DELETE"), false);

  // horário limpo: o evento morre (com aviso ao convidado) e a sala zera
  await repo.update("leads", "le3", { callAt: "" });
  const feita = await app.inject({ method: "POST", url: "/api/leads/le3/meet/cancel" });
  assert.deepEqual(feita.json(), { ok: true, eventRemoved: true });
  const apagou = f.calls.find((c) => c.init?.method === "DELETE");
  assert.ok(apagou.url.includes("/events/ev1") && apagou.url.includes("sendUpdates=all"));
  const lead = await repo.get("leads", "le3");
  assert.equal(lead.callUrl, "");
  assert.equal(lead.meetEventId, "");

  // repetir é seguro; lead que não existe é 404
  assert.deepEqual((await app.inject({ method: "POST", url: "/api/leads/le3/meet/cancel" })).json(), { ok: true, eventRemoved: false });
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/nao-existe/meet/cancel" })).statusCode, 404);
  await app.close();
});

// 02/12/2026, pedido do dono no CRM Lever: "No show →" dado antes da hora da
// call cancela o convite do lead. O horário fica no card (placar e resgate).
test("POST /meet/cancel: card em No show com a call ainda por vir cancela o convite e mantém o horário; call passada ou outra etapa seguem 409", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "uniquekids", name: "UniqueKids", funnel: [] });
  const POR_VIR = "2099-03-10T15:00";
  await repo.create("leads", { id: "le4", saas: "uniquekids", name: "Dani", stage: "Call agendada", callAt: POR_VIR, email: "dani@x.com" });
  const f = makeGoogleFetch();
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });
  const app = Fastify();
  registerRoutes(app, repo, { google: g });
  const state = new URL((await app.inject({ url: "/api/google/auth-url" })).json().url).searchParams.get("state");
  await app.inject({ url: `/api/google/callback?code=c&state=${state}` });
  await app.inject({ method: "POST", url: "/api/leads/le4/meet" });
  assert.equal((await repo.get("leads", "le4")).meetEventId, "ev1");
  const apagados = () => f.calls.filter((c) => c.init?.method === "DELETE");

  // ainda em Call agendada: convite de pé não some
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/le4/meet/cancel" })).statusCode, 409);
  assert.equal(apagados().length, 0);

  // No show com a call JÁ PASSADA: é histórico (a sala guarda o resumo), não apaga
  await repo.update("leads", "le4", { stage: "No show", callAt: "2020-01-10T15:00" });
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/le4/meet/cancel" })).statusCode, 409);
  assert.equal(apagados().length, 0);

  // No show com a call POR VIR: o evento morre (com aviso ao convidado), a sala
  // zera, o horário FICA e o carimbo guarda qual horário teve o convite cancelado
  await repo.update("leads", "le4", { stage: "No show", callAt: POR_VIR });
  const feita = await app.inject({ method: "POST", url: "/api/leads/le4/meet/cancel" });
  assert.deepEqual(feita.json(), { ok: true, eventRemoved: true });
  assert.equal(apagados().length, 1);
  assert.ok(apagados()[0].url.includes("/events/ev1") && apagados()[0].url.includes("sendUpdates=all"));
  const lead = await repo.get("leads", "le4");
  assert.equal(lead.callAt, POR_VIR);
  assert.equal(lead.stage, "No show");
  assert.equal(lead.callUrl, "");
  assert.equal(lead.meetEventId, "");
  assert.equal(lead.callInviteCanceledFor, POR_VIR);

  // repetir é seguro: sem evento, nada a apagar
  assert.deepEqual((await app.inject({ method: "POST", url: "/api/leads/le4/meet/cancel" })).json(), { ok: true, eventRemoved: false });
  assert.equal(apagados().length, 1);
  await app.close();
});

test("convite cancelado no No show: não renasce sala nem bloco na agenda pessoal; remarcar volta ao normal", async () => {
  const { callInviteCanceled, noShowAheadOfCall } = await import("../src/google/meet-time.js");
  const { syncPersonalCalendar } = await import("../src/google/google-user.js");
  const POR_VIR = "2099-03-10T15:00";
  const base = { id: "le5", name: "Edu", closer: "ana", stage: "No show", callAt: POR_VIR, callInviteCanceledFor: POR_VIR };

  // o carimbo só vale para ESSE horário e enquanto o card está em No show
  assert.equal(callInviteCanceled(base), true);
  assert.equal(callInviteCanceled({ ...base, callAt: "2099-03-11T10:00" }), false);   // remarcou: horário novo
  assert.equal(callInviteCanceled({ ...base, stage: "Call agendada" }), false);        // voltou pra call no mesmo horário
  assert.equal(callInviteCanceled({ ...base, callInviteCanceledFor: "" }), false);     // No show comum, sem cancelamento
  assert.equal(callInviteCanceled({ ...base, callAt: "" }), false);

  // só o No show com a call por vir pode ter o convite de uma call marcada cancelado
  const agora = Date.parse("2099-03-10T12:00:00-03:00");
  assert.equal(noShowAheadOfCall(base, agora), true);
  assert.equal(noShowAheadOfCall({ ...base, stage: "Call agendada" }, agora), false);
  assert.equal(noShowAheadOfCall(base, Date.parse("2099-03-10T15:00:00-03:00")), false);  // a hora chegou
  assert.equal(noShowAheadOfCall({ ...base, callAt: "" }, agora), false);

  // agenda pessoal: com o convite cancelado o bloco antigo sai e nenhum nasce; sem o carimbo, o bloco nasce como sempre
  const chamadas = [];
  const gu = {
    configured: () => true,
    connectedFor: async () => true,
    upsertEvent: async (user, ev) => { chamadas.push(["upsert", user, ev.summary]); return { eventId: "novo" }; },
    deleteEvent: async (user, id) => { chamadas.push(["delete", user, id]); },
  };
  const repo = { update: async () => {} };
  const cancelado = await syncPersonalCalendar(repo, gu, { ...base, calCallEventId: "velho", calCallUser: "ana" });
  assert.deepEqual(chamadas, [["delete", "ana", "velho"]]);
  assert.deepEqual(cancelado, { calCallEventId: "", calCallUser: "" });
  chamadas.length = 0;
  assert.deepEqual(await syncPersonalCalendar(repo, gu, base), {});
  assert.deepEqual(chamadas, []);
  await syncPersonalCalendar(repo, gu, { ...base, callInviteCanceledFor: "" });
  assert.deepEqual(chamadas, [["upsert", "ana", "Call · Edu"]]);
});

test("sem GOOGLE_CLIENT_ID/SECRET: auth-url e meet respondem 503 com instrução", async () => {
  const repo = makeMemRepo();
  await repo.create("leads", { id: "le1", saas: "leverads", name: "Ana" });
  const app = Fastify();
  registerRoutes(app, repo, { google: makeGoogle({ repo }) });
  assert.equal((await app.inject({ url: "/api/google/auth-url" })).statusCode, 424);
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/le1/meet" })).statusCode, 424);
  const st = (await app.inject({ url: "/api/google/status" })).json();
  assert.equal(st.configured, false);
  await app.close();
});
