// Google Meet no cockpit — conectar a conta (OAuth) e criar a call do lead
// direto na agenda: POST /api/leads/:id/meet cria o evento com Meet no
// calendário da conta conectada (lead convidado por e-mail quando houver) e
// grava o link em lead.callUrl (o mesmo campo do drawer/Agenda).
import { randomUUID } from "node:crypto";
import { makeGoogle } from "./google.js";
import { makeGoogleUser, syncPersonalCalendar } from "./google-user.js";
import { publicBase } from "../platform/request.js";
import { logActivity, appointmentAt } from "../crm/lead-flow.js";
import { toNaiveBrt } from "../crm/agenda-slots.js";
import { makeCallSummarizer } from "../calls/call-summaries.js";
import { makeIntegrationBriefer } from "../calls/integration-brief.js";
import { UPSTREAM_FAILED, NOT_CONFIGURED } from "../platform/http-status.js";
import { integrationSlotConflict, integrationConflictMessage, integrationEventIds } from "../crm/integration-slot.js";
import { makeBookingSync, stampRecordBookingLink } from "./booking-sync.js";
import { TZ, callInviteCanceled, callMoment, noShowAheadOfCall, teamMayOrganize, wallClockBrt } from "./meet-time.js";
import { checkMeetingInput, makeRecordMeetings } from "../calls/record-meetings.js";
import { meetingHostFor } from "../customers/cs-followups.js";

// Reexportado: quem já importava daqui segue funcionando.
export { callMoment, wallClockBrt };


export function registerGoogleRoutes(app, repo, { google, googleUser, anthropic } = {}) {
  const client = google || makeGoogle({
    clientId: process.env.GOOGLE_CLIENT_ID || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    repo,
  });
  // Cliente POR USUÁRIO (mesmo app OAuth, token em cada users.google): cada
  // pessoa conecta a própria conta pra receber a réplica das calls/integrações.
  const gu = googleUser || makeGoogleUser({
    clientId: process.env.GOOGLE_CLIENT_ID || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    repo,
  });
  const summarizer = anthropic ? makeCallSummarizer({ repo, google: client, googleUser: gu, anthropic, log: app.log }) : null;
  const briefer = anthropic ? makeIntegrationBriefer({ repo, google: client, googleUser: gu, anthropic, log: app.log }) : null;
  const recordMeetings = makeRecordMeetings({ repo, google: client, googleUser: gu, anthropic, log: app.log });

  // Anti-CSRF do callback (rota aberta): só aceita state emitido por aqui, com
  // validade curta. O valor guarda { exp, userId }: userId preenchido = conexão
  // PESSOAL (token vai pro usuário); null = conexão da conta única do time.
  const states = new Map(); // state -> { exp, userId }
  const sweep = () => { const now = Date.now(); for (const [k, v] of states) if (v.exp < now) states.delete(k); };

  const redirectUri = (req) => `${publicBase(req)}/api/google/callback`;

  app.get("/api/google/status", async () => {
    const scopes = client.grantedScopes ? await client.grantedScopes() : "";
    return {
      configured: client.configured(),
      connected: await client.connected(),
      account: await client.account(),
      // true quando a conexão atual já concedeu o drive.readonly (fallback de
      // transcrição pelo Drive). Só reflete conexões novas — reconectar atualiza.
      driveReadonly: /drive\.readonly/.test(scopes),
      // Calendário onde o Meet nasce. Quando aponta pra outra identidade e a
      // conta conectada não tem acesso, o Calendar responde 404 — é o primeiro
      // lugar pra olhar quando "não cria o link".
      meetCalendar: process.env.GOOGLE_MEET_CALENDAR_ID || "primary",
    };
  });

  app.get("/api/google/auth-url", async (req, reply) => {
    if (!client.configured()) {
      return reply.code(NOT_CONFIGURED).send({ error: "Google não configurado — defina GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no servidor" });
    }
    sweep();
    const state = randomUUID();
    states.set(state, { exp: Date.now() + 10 * 60_000, userId: null });
    return { url: client.authUrl(redirectUri(req), state) };
  });

  // ── Conexão PESSOAL do Google (por usuário logado) ──────────────────────────
  // Status da conta Google do usuário logado (fresh — o SPA consulta depois de
  // conectar). Exige sessão (req.authUser); key mestra não tem usuário.
  app.get("/api/google/user/status", async (req, reply) => {
    const uid = req.authUser?.id;
    if (!uid) return reply.code(401).send({ error: "Entre com seu usuário pra conectar o Google pessoal" });
    return { configured: gu.configured(), connected: await gu.connectedFor(uid), account: await gu.accountFor(uid), meetReady: await gu.meetReadyFor(uid) };
  });

  // Link de consentimento que amarra o token ao usuário logado (via state).
  app.get("/api/google/user/auth-url", async (req, reply) => {
    const uid = req.authUser?.id;
    if (!uid) return reply.code(401).send({ error: "Entre com seu usuário pra conectar o Google pessoal" });
    if (!gu.configured()) return reply.code(NOT_CONFIGURED).send({ error: "Google não configurado no servidor (GOOGLE_CLIENT_ID/SECRET)" });
    sweep();
    const state = randomUUID();
    states.set(state, { exp: Date.now() + 10 * 60_000, userId: uid });
    return { url: gu.authUrl(redirectUri(req), state) };
  });

  // Horários OCUPADOS na agenda do Google de uma pessoa, pra grade de agendar
  // a integração travar o que o cockpit não conhece (marcação pelo link,
  // compromisso pessoal). Só intervalos, sem título. Sem conexão Google:
  // connected=false e a grade fica com o que o cockpit sabe.
  // ?user=&from=YYYY-MM-DD&to=YYYY-MM-DD&exclude=<lead> (os eventos do card não contam)
  app.get("/api/google/busy", async (req, reply) => {
    const user = String(req.query?.user || "");
    const from = String(req.query?.from || "");
    const to = String(req.query?.to || from);
    const ymd = /^\d{4}-\d{2}-\d{2}$/;
    if (!user || !ymd.test(from) || !ymd.test(to)) return reply.code(400).send({ error: "user, from e to (YYYY-MM-DD) obrigatórios" });
    const timeMin = new Date(`${from}T00:00:00-03:00`);
    const timeMax = new Date(`${to}T23:59:59-03:00`);
    if (!(timeMax > timeMin) || timeMax - timeMin > 62 * 86_400_000) return reply.code(400).send({ error: "intervalo inválido (até 62 dias)" });
    if (!gu.configured() || !(await gu.connectedFor(user).catch(() => false))) return { connected: false, busy: [] };
    const lead = req.query?.exclude ? await repo.get("leads", String(req.query.exclude)).catch(() => null) : null;
    const skip = integrationEventIds(lead);
    try {
      const items = await gu.listBusy(user, timeMin.toISOString(), timeMax.toISOString());
      return { connected: true, busy: items.filter((b) => !skip.has(b.id)).map(({ start, end }) => ({ start, end })) };
    } catch (err) {
      req.log.warn({ err: err.message, user }, "Google: leitura dos horários ocupados falhou");
      return { connected: true, busy: [], error: "não foi possível ler a agenda do Google agora" };
    }
  });

  // Marcação pelo link de convite que a rotina não ligou a nenhum card: quem
  // recebeu o aviso escolhe o card e liga aqui (booking-sync.js → linkEvent).
  // Body: { user: dono da agenda, leadId }.
  const bookings = makeBookingSync({ repo, googleUser: gu, google: client, log: app.log });
  app.post("/api/google/bookings/:eventId/link", async (req, reply) => {
    if (!gu.configured()) return reply.code(NOT_CONFIGURED).send({ error: "Google não configurado no servidor" });
    try {
      const r = await bookings.linkEvent({ userId: req.body?.user, eventId: req.params.eventId, leadId: req.body?.leadId, by: req.authUser?.id || "" });
      if (r.code) return reply.code(r.code).send({ error: r.error });
      return { ok: true, lead: r.lead };
    } catch (err) {
      req.log.warn({ err: err.message, event: req.params.eventId }, "Google: ligar marcação ao card falhou");
      return reply.code(422).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  // Desconectar minha conta Google pessoal.
  app.post("/api/google/user/disconnect", async (req, reply) => {
    const uid = req.authUser?.id;
    if (!uid) return reply.code(401).send({ error: "Sessão necessária" });
    await gu.disconnect(uid);
    return { ok: true };
  });

  // Callback do consentimento (ABERTA — o navegador chega sem a key; o state
  // de uso único é a autorização). Fecha num HTML mínimo.
  app.get("/api/google/callback", async (req, reply) => {
    const { code, state, error } = req.query || {};
    const page = (title, body) => reply.type("text/html").send(
      `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;padding:48px;max-width:520px;margin:auto"><h2>${title}</h2><p style="color:#555;line-height:1.5">${body}</p></body>`,
    );
    sweep();
    if (error) return page("Conexão cancelada", `O Google retornou: ${String(error).slice(0, 120)}. Volte ao cockpit e tente de novo.`);
    const entry = state ? states.get(String(state)) : null;
    if (!entry) { reply.code(400); return page("Link expirado", "Este link de conexão não é mais válido. Volte ao cockpit (Ajustes → Integrações) e clique em Conectar Google de novo."); }
    states.delete(String(state));
    if (!code) return page("Faltou o código", "O Google não enviou o código de autorização. Tente conectar de novo.");
    try {
      if (entry.userId) {
        // Conexão PESSOAL: token vai pro usuário que abriu o link.
        const r = await gu.exchangeCodeForUser(String(code), redirectUri(req), entry.userId);
        return page("Sua conta Google conectada ✓", `Conta <b>${r.account || "conectada"}</b>. Suas calls e integrações agendadas vão aparecer na sua agenda do Google. Pode fechar esta aba e voltar pro cockpit.`);
      }
      const rec = await client.exchangeCode(String(code), redirectUri(req));
      return page("Google conectado ✓", `Conta <b>${rec.account || "conectada"}</b> pronta pra criar calls com Meet. Pode fechar esta aba e voltar pro cockpit.`);
    } catch (err) {
      req.log.warn({ err: err.message }, "Google: exchangeCode falhou");
      return page("Falha na conexão", String(err.message || err).slice(0, 200));
    }
  });

  // Cria a call do lead: evento no calendário primário da conta conectada,
  // horário = lead.callAt (hora de Brasília) ou daqui a 30 min, duração 45 min.
  // Quem responde pela sala de cada tipo: closer na venda; na integração o
  // integrador, ou o closer enquanto o integrador não foi definido.
  const meetResponsible = (lead, kind) => (kind === "integracao" ? (lead.integrator || lead.closer) : lead.closer) || "";

  // Cria o Meet de UM lead (venda ou integração) — corpo compartilhado entre a
  // rota manual e o gatilho automático (card entrando em Integração com horário
  // marcado). Lança em falha; quem chama decide se vira 502 ou silêncio.
  async function createMeetForLead(lead, { kind = "call", guests = [], email = "", log = app.log, organizerOverride = "" } = {}) {
    const product = lead.saas ? await repo.get("products", lead.saas) : null;

    // Tipo de call: "call" (venda, usa lead.callAt) ou "integracao" (onboarding,
    // usa lead.integrationAt e grava campos PRÓPRIOS pra não sobrescrever a venda).
    const whenRaw = kind === "integracao" ? lead.integrationAt : lead.callAt;

    // O horário da call chega em DOIS formatos na base: "YYYY-MM-DDTHH:MM"
    // (naive, do input datetime-local, que SIGNIFICA hora de Brasília) e ISO
    // completo com fuso (lead que entrou por integração). Grudar "-03:00" no
    // segundo produzia "…Z-03:00" = Invalid Date, e o botão de criar Meet
    // estourava com "Invalid time value" — foi o que aconteceu na prática.
    // callMoment normaliza os dois no MESMO instante.
    const s = callMoment(whenRaw) || new Date(Date.now() + 30 * 60_000);
    const e = new Date(s.getTime() + 45 * 60_000);
    // O Calendar recebe a hora de PAREDE em São Paulo + timeZone (nunca UTC
    // cru): assim o evento cai às 17:30 pra quem está no Brasil, tenha o
    // servidor o fuso que tiver.
    const start = { dateTime: wallClockBrt(s), timeZone: TZ };
    const end = { dateTime: wallClockBrt(e), timeZone: TZ };

    // Convidados: e-mail do LEAD (quando cadastrado) + extras da chamada
    // (guests/email) + extras salvos no lead (meetGuests, string com vírgulas).
    const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || "").trim());
    const extraFromBody = [...(Array.isArray(guests) ? guests : []), email].filter(Boolean);
    const extraFromLead = String(lead.meetGuests || "").split(/[,;\s]+/);
    const attendees = [...new Set([lead.email, ...extraFromBody, ...extraFromLead]
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(emailOk))].slice(0, 15);
    // Extras novos ficam salvos no lead pro próximo Meet já vir preenchido.
    const guestsToSave = attendees.filter((e) => e !== String(lead.email || "").toLowerCase()).join(", ");

    // Organizador do Meet: a conta @leverads do RESPONSÁVEL (closer na venda,
    // integrador na integração) quando ela está conectada com os escopos da
    // sala — a gravação cai no Drive dele e o resumo é lido pela conta dele.
    // Sem conexão pronta, a conta do time organiza (o comportamento de sempre).
    // O SDR marca a call mas nunca organiza: a call é do closer. Integração
    // ainda sem integrador definido (fechou e marcou a data na hora) fica com
    // o closer que vendeu — a sala não pode esperar a atribuição (Leo, 11/09).
    const responsible = meetResponsible(lead, kind);
    // `organizerOverride`: outro closer pronto organiza quando a conta do
    // responsável falhou (só o gatilho automático usa; ver autoCallMeet).
    const organizerId = organizerOverride || (responsible && (await gu.meetReadyFor(responsible).catch(() => false)) ? responsible : "");
    if (!organizerId && !teamMayOrganize(lead.saas)) {
      const who = responsible ? (await repo.get("users", responsible).catch(() => null))?.name || "o responsável" : "";
      const err = new Error(responsible
        ? `a sala de ${product?.name || "LeverAds"} nasce na conta @leverads de quem faz a call — ${who} precisa conectar (ou reconectar) a conta em Ajustes → Integrações → Minha conta Google`
        : `defina o ${kind === "integracao" ? "integrador (ou o closer)" : "closer"} antes de criar o Meet — a sala de ${product?.name || "LeverAds"} nasce na conta @leverads dele`);
      err.code = "personal_account_required";
      throw err;
    }
    const gclient = organizerId ? client.forUser(gu, organizerId) : client;

    try {
      const { meetUrl, eventId, htmlLink, calendarId, fellBackFrom } = await gclient.createMeetEvent({
        summary: `${kind === "integracao" ? (lead.integrationMeetLabel || "Integração") : "Call"} ${product?.name || "LeverAds"} · ${lead.name}${lead.company ? ` (${lead.company})` : ""}`,
        description: [`Lead: ${lead.name}`, lead.phone ? `WhatsApp: ${lead.phone}` : "", lead.company ? `Empresa: ${lead.company}` : ""].filter(Boolean).join("\n"),
        start, end,
        attendees,
        // Calendário do convite: default primary; GOOGLE_MEET_CALENDAR_ID aponta
        // pra identidade do remetente (ex.: contato@leverads.com.br) se a conta
        // conectada tiver acesso.
        calendarId: organizerId ? "primary" : (process.env.GOOGLE_MEET_CALENDAR_ID || "primary"),
      });
      if (fellBackFrom) {
        log.warn({ calendarId: fellBackFrom }, "Google: calendário configurado inacessível — Meet criado no primário da conta conectada");
      }
      // Sala aberta (sem "pedir pra entrar") + gravação/transcrição automáticas —
      // best-effort: o que o plano da conta não suportar volta como false.
      let meetConfig = { open: false, recording: false, transcription: false };
      const code = (meetUrl.match(/meet\.google\.com\/([a-z0-9-]+)/i) || [])[1];
      if (code) {
        try { meetConfig = await gclient.configureSpace(code); }
        catch (err) { log.warn({ err: err.message }, "Google: configuração da sala falhou (Meet criado mesmo assim)"); }
      }
      // Horário REAL da call em ISO UTC — é a referência do poller que resume a
      // call depois que ela termina. Mesmo instante do evento criado acima.
      const scheduledAt = s.toISOString();
      // Grava no conjunto de campos do TIPO (integração NÃO pisa na call de venda).
      const patch = kind === "integracao"
        ? { integrationCallUrl: meetUrl, integrationMeetEventId: eventId, integrationScheduledAt: scheduledAt, integrationMeetOrganizer: organizerId }
        : { callUrl: meetUrl, meetEventId: eventId, meetScheduledAt: scheduledAt, meetOrganizer: organizerId };
      if (guestsToSave) patch.meetGuests = guestsToSave;
      await repo.update("leads", lead.id, patch);
      // Espelha na agenda pessoal (closer da call / integrador da integração), já com o link do Meet.
      try { await syncPersonalCalendar(repo, gu, { ...lead, ...patch }); } catch { /* fail-open */ }
      try {
        await logActivity(repo, {
          saas: lead.saas || "", lead: lead.id, type: "system",
          meta: { event: "meet_created", kind, url: meetUrl, calendarEvent: htmlLink, attendees, meetConfig, calendarId, fellBackFrom, organizer: organizerId },
          author: "cockpit",
        });
      } catch { /* fail-open */ }
      return { ok: true, kind, callUrl: meetUrl, eventId, htmlLink, attendees, meetConfig, calendarId, fellBackFrom, organizer: organizerId };
    } catch (err) {
      log.warn({ err: err.message, lead: lead.id }, "Google: criação do Meet falhou");
      throw err;
    }
  }

  // Gatilho automático: card em INTEGRAÇÃO com horário marcado e ainda sem
  // link — cria o Meet (convite da chamada) sozinho, então o cartão já chega
  // com o link pro integrador e o convite na agenda do cliente. Re-checa o
  // lead fresco antes de criar (dois PATCHes rápidos não duplicam o evento).
  // Sala que os gatilhos automáticos NÃO criam (produto @leverads sem a conta
  // pessoal do responsável): deixa o motivo na timeline do lead, uma vez por
  // horário marcado, senão a call fica sem link e ninguém sabe por quê.
  async function noteMeetSkip(lead, kind) {
    const at = kind === "integracao" ? lead.integrationAt : lead.callAt;
    const key = `${kind}:${at || ""}`;
    if (lead.meetSkipNoted === key) return;
    try {
      await repo.update("leads", lead.id, { meetSkipNoted: key });
      await logActivity(repo, {
        saas: lead.saas || "", lead: lead.id, type: "system",
        meta: { event: "meet_skipped", kind, responsible: meetResponsible(lead, kind) },
        author: "cockpit",
      });
    } catch { /* fail-open */ }
  }

  // MESMA régua da call de venda (autoCallMeet), pedido do Leo em 11/09: a
  // integração também roda no Meet com o cliente. Sem sala, ela nasce na conta
  // @leverads do responsável (integrador, ou o closer enquanto não há
  // integrador); com sala, remarcação MOVE o evento (convite atualizado pro
  // cliente) e sala nascida na conta do time é recriada na do responsável
  // enquanto a integração não aconteceu (a que já passou fica: o resumo
  // pendente mora na sala velha).
  async function autoIntegrationMeet(leadId) {
    if (!client.configured()) return null;
    const fresh = await repo.get("leads", leadId);
    if (!fresh || !fresh.integrationAt) return null;
    const resp = meetResponsible(fresh, "integracao");
    if (fresh.integrationCallUrl) {
      const s = callMoment(fresh.integrationAt);
      const reorg = !teamMayOrganize(fresh.saas) && !fresh.integrationMeetOrganizer
        && s && s.getTime() > Date.now()
        && resp && (await gu.meetReadyFor(resp).catch(() => false));
      if (!reorg) return moveIntegrationMeet(leadId);
      if (fresh.integrationMeetEventId && (await client.connected().catch(() => false))) {
        try { await client.deleteCalendarEvent(fresh.integrationMeetEventId); } catch { /* o convite novo prevalece */ }
      }
      return createMeetForLead(fresh, { kind: "integracao" });
    }
    const ok = (resp && (await gu.meetReadyFor(resp).catch(() => false)))
      || (teamMayOrganize(fresh.saas) && (await client.connected().catch(() => false)));
    if (!ok) {
      if (!teamMayOrganize(fresh.saas)) await noteMeetSkip(fresh, "integracao");
      return null;
    }
    return createMeetForLead(fresh, { kind: "integracao" });
  }

  // Remarcação da integração: o EVENTO do calendário acompanha o integrationAt
  // novo (sendUpdates=all manda o e-mail de atualização pro cliente) e o
  // integrationScheduledAt segue junto — é ele que o poller do resumo usa pra
  // saber quando a integração aconteceu. Espelho do moveCallMeet.
  async function moveIntegrationMeet(leadId) {
    if (!client.configured()) return null;
    const fresh = await repo.get("leads", leadId);
    if (!fresh || !fresh.integrationAt || !fresh.integrationCallUrl || !fresh.integrationMeetEventId) return null;
    const s = callMoment(fresh.integrationAt);
    if (!s) return null;
    if (fresh.integrationScheduledAt && Math.abs(Date.parse(fresh.integrationScheduledAt) - s.getTime()) < 60_000) return null;
    const org = fresh.integrationMeetOrganizer && (await gu.connectedFor(fresh.integrationMeetOrganizer).catch(() => false)) ? fresh.integrationMeetOrganizer : "";
    if (!org && !(await client.connected().catch(() => false))) return null;
    const gclient = org ? client.forUser(gu, org) : client;
    const e = new Date(s.getTime() + 45 * 60_000);
    await gclient.patchCalendarEvent(fresh.integrationMeetEventId, {
      start: { dateTime: wallClockBrt(s), timeZone: TZ },
      end: { dateTime: wallClockBrt(e), timeZone: TZ },
    });
    await repo.update("leads", fresh.id, { integrationScheduledAt: s.toISOString() });
    return { moved: true, at: s.toISOString() };
  }

  // Integração DESMARCADA (integrationAt limpo no drawer): o evento morre
  // (e-mail de cancelamento pro cliente), o espelho pessoal some e os campos
  // da sala zeram — a próxima marcação nasce com sala nova. Só age com o
  // integrationAt JÁ limpo. Espelho do cancelCallMeet.
  async function cancelIntegrationMeet(leadId) {
    const fresh = await repo.get("leads", leadId);
    if (!fresh || fresh.integrationAt) return null;
    const patch = {};
    if (fresh.integrationMeetEventId) {
      const org = fresh.integrationMeetOrganizer && (await gu.connectedFor(fresh.integrationMeetOrganizer).catch(() => false)) ? fresh.integrationMeetOrganizer : "";
      const gclient = org ? client.forUser(gu, org) : client;
      if (org || (client.configured() && (await client.connected().catch(() => false)))) {
        try {
          await gclient.deleteCalendarEvent(fresh.integrationMeetEventId, org ? "primary" : undefined);
          Object.assign(patch, { integrationCallUrl: "", integrationMeetEventId: "", integrationScheduledAt: "", integrationMeetOrganizer: "" });
        } catch (err) {
          app.log.warn({ err: err.message, lead: leadId }, "Google: cancelamento do evento da integração falhou");
        }
      }
    }
    if (Object.keys(patch).length) await repo.update("leads", fresh.id, patch);
    // Sem integrationAt, o espelho pessoal (calIntegEventId) sai da agenda do integrador.
    try { await syncPersonalCalendar(repo, gu, { ...fresh, ...patch }); } catch { /* fail-open */ }
    return { ok: true, eventRemoved: "integrationMeetEventId" in patch };
  }

  // Nova reunião com o CLIENTE (Clientes → Marcar nova reunião): roda no lead
  // dele, pelos campos da integração, e ganha o mesmo Meet gravado e o resumo
  // de onboarding/CS. Reunião que JÁ aconteceu solta a sala: remarcar movia o
  // MESMO evento e o dedup do resumo (integrationSummaryFor ===
  // integrationMeetEventId) pulava a reunião nova pra sempre. Antes de soltar,
  // tenta resumir a anterior; sem transcrição, só segue com `force` (a tela
  // confirma), porque a sala velha sai do alcance do poller.
  async function releaseIntegrationRoom(lead, { force = false } = {}) {
    if (!lead.integrationCallUrl) return { released: false };
    const at = callMoment(lead.integrationAt);
    if (at && at.getTime() > Date.now()) return { released: false }; // ainda vai acontecer: remarcar move a sala
    let previous = null;
    const pending = lead.integrationMeetEventId && lead.integrationSummaryFor !== lead.integrationMeetEventId;
    if (pending && summarizer) {
      previous = await summarizer.summarizeLead(lead.id, { kind: "integracao" })
        .catch((err) => ({ ok: false, reason: "error", detail: String(err.message || err).slice(0, 160) }));
      const canStillCome = ["transcript_not_ready", "call_in_progress", "error"].includes(previous.reason);
      if (!previous.ok && canStillCome && !force) return { released: false, blocked: true, previous };
    }
    await repo.update("leads", lead.id, {
      integrationCallUrl: "", integrationMeetEventId: "", integrationScheduledAt: "",
      integrationMeetOrganizer: "", integrationConfirmed: false,
    });
    return { released: true, previous };
  }

  // Marca (ou remarca) a reunião do lead nos campos da integração: solta a
  // sala que já foi usada, grava o horário, refaz o GPS e a agenda pessoal e
  // deixa o Meet nascer/mover. Serve a ficha do cliente e o Remarcar da
  // atividade de Integração. Devolve { error, code } quando não dá.
  async function scheduleIntegrationMeeting(lead, body, extra = {}) {
    const when = toNaiveBrt(String(body?.at || ""));
    const at = callMoment(when);
    if (!at) return { code: 422, error: "informe data e hora da reunião" };
    if (at.getTime() <= Date.now()) return { code: 422, error: "a reunião precisa ser no futuro" };
    const responsible = String(body?.responsible || "").trim();
    if (responsible && !(await repo.get("users", responsible))) return { code: 422, error: "responsável não encontrado" };
    const integrator = responsible || lead.integrator || "";
    const conflict = await integrationSlotConflict(repo, gu, { lead, at: when, integrator });
    if (conflict) {
      const name = (await repo.get("users", integrator).catch(() => null))?.name || integrator;
      return { code: 409, error: integrationConflictMessage(conflict, name), reason: "integration_slot_taken" };
    }

    const room = await releaseIntegrationRoom(lead, { force: !!body?.force });
    if (room.blocked) {
      return {
        code: 409, error: "a reunião anterior ainda não tem resumo",
        reason: "previous_without_summary", previous: room.previous,
      };
    }
    const patch = { integrationAt: when, integrationConfirmed: false, ...extra };
    if (responsible) patch.integrator = responsible;
    let fresh = await repo.update("leads", lead.id, patch);
    try {
      const next = appointmentAt(lead.saas ? await repo.get("products", lead.saas) : null, fresh);
      if (next && next !== fresh.nextActionAt) fresh = await repo.update("leads", lead.id, { nextActionAt: next });
    } catch { /* fail-open: o GPS antigo continua valendo */ }
    try { await syncPersonalCalendar(repo, gu, fresh); } catch { /* fail-open */ }
    let meetError = "";
    try { await autoIntegrationMeet(lead.id); }
    catch (err) { meetError = String(err.message || err).slice(0, 300); }
    fresh = (await repo.get("leads", lead.id)) || fresh;
    if (!fresh.integrationCallUrl && !meetError) {
      meetError = client.configured() ? "o Meet não foi criado: o responsável precisa conectar a conta @leverads em Ajustes → Integrações" : "Google não configurado no servidor";
    }
    return { ok: true, when, at, fresh, meetError, room };
  }
  const meetingError = (reply, r) => reply.code(r.code).send(r.reason ? { error: r.error, reason: r.reason, previous: r.previous } : { error: r.error });

  // Reunião com o cliente marcada pela ficha (Lever CRM, Fase 1B-b): mora na
  // integração aberta mais recente ou, sem ela, num check-in de CS novo, com
  // Meet próprio (calls/record-meetings.js). Não sobrescreve mais o horário de
  // integração do lead da venda nem exige lead vinculado.
  // `host` (opcional) = o tipo escolhido na ficha: { collection, id } de um
  // registro aberto ou { kind } de um acompanhamento novo (meetingHostFor).
  app.post("/api/customers/:id/meeting", async (req, reply) => {
    const customer = await repo.get("customers", req.params.id);
    if (!customer) return reply.code(404).send({ error: "Not found" });
    const by = req.authUser?.id || "cockpit";
    try {
      const body = { at: req.body?.at, responsible: req.body?.responsible };
      await checkMeetingInput(repo, body);
      const host = await meetingHostFor(repo, customer, { by, host: req.body?.host || null });
      const { meeting, meetError } = await recordMeetings.schedule(host.collection, host.id, { ...body, label: host.label }, { by });
      return { ok: true, at: meeting.at, callUrl: meeting.meetUrl || "", meetError, host, meeting };
    } catch (err) {
      if (err.statusCode) return reply.code(err.statusCode).send({ error: err.message, ...(err.reason ? { reason: err.reason } : {}) });
      throw err;
    }
  });

  // Link da agenda mandado pela ficha (o cliente escolhe o horário): o registro
  // da reunião fica esperando a marcação de `responsible`, e a rotina do link
  // de convite (booking-sync.js) liga a marcação a ele.
  app.post("/api/customers/:id/meeting-link", async (req, reply) => {
    const customer = await repo.get("customers", req.params.id);
    if (!customer) return reply.code(404).send({ error: "Not found" });
    const by = req.authUser?.id || "cockpit";
    const user = await repo.get("users", String(req.body?.responsible || ""));
    if (!user) return reply.code(422).send({ error: "escolha quem vai atender" });
    if (!user.bookingUrl) return reply.code(422).send({ error: `${user.name || user.id} ainda não cadastrou o link de convite da agenda (Configurações → Integrações)` });
    try {
      const host = await meetingHostFor(repo, customer, { by, host: req.body?.host || null });
      await stampRecordBookingLink(repo, { collection: host.collection, id: host.id, userId: user.id, label: host.label, by });
      return { ok: true, host };
    } catch (err) {
      if (err.statusCode) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  // Remarcar da atividade de Integração (Minhas atividades): mesma régua da
  // ficha do cliente, no lead. Integração que já aconteceu solta a sala (o
  // resumo dela não se perde e a nova ganha o seu); a que ainda vai acontecer
  // só move o convite. O card continua na etapa.
  app.post("/api/leads/:id/integration-meeting", async (req, reply) => {
    const lead = await repo.get("leads", req.params.id);
    if (!lead) return reply.code(404).send({ error: "Not found" });
    const r = await scheduleIntegrationMeeting(lead, req.body);
    if (!r.ok) return meetingError(reply, r);
    const { when, at, fresh, meetError, room } = r;
    await logActivity(repo, {
      saas: lead.saas || "", lead: lead.id, type: "system", author: req.authUser?.id || "cockpit",
      text: `Integração remarcada para ${at.toLocaleString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
      meta: { event: "integration_rescheduled", at: when, callUrl: fresh.integrationCallUrl || "" },
    });
    return {
      ok: true, at: when, callUrl: fresh.integrationCallUrl || "", meetError,
      released: room.released, previous: room.previous || null, lead: fresh,
    };
  });

  // "Gerar resumo" da última reunião, a partir da ficha do cliente (permissão
  // da tela Clientes; a rota do lead exige Pipeline/Atividades).
  app.post("/api/customers/:id/meeting-summary", async (req, reply) => {
    if (!summarizer) return reply.code(NOT_CONFIGURED).send({ error: "IA não configurada — defina OPENROUTER_API_KEY (ou ANTHROPIC_API_KEY) no servidor" });
    const customer = await repo.get("customers", req.params.id);
    if (!customer) return reply.code(404).send({ error: "Not found" });
    if (!customer.leadId) return reply.code(422).send({ error: "esse cliente não tem lead vinculado: a reunião e o resumo moram no lead" });
    try {
      const r = await summarizer.summarizeLead(customer.leadId, { force: !!req.body?.force, kind: "integracao" });
      if (!r.ok && r.reason === "not_found") return reply.code(404).send({ error: "Not found" });
      return r;
    } catch (err) {
      req.log.warn({ err: err.message, customer: customer.id }, "resumo da reunião do cliente falhou");
      return reply.code(UPSTREAM_FAILED).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  // Mesmo gatilho pra CALL DE VENDA marcada pelo SDR automatizado (sdr-brain):
  // o robô agenda e o Meet nasce sozinho, com convite quando o lead tem e-mail;
  // o link chega ao lead pelo lembrete de 10 minutos (sdr-flow). Re-checa o
  // lead fresco (agendamentos rápidos em sequência não duplicam o evento).
  // Remarcação: o EVENTO do calendário acompanha o callAt novo (sendUpdates=all
  // manda o e-mail de atualização pro lead). Sem isto o convite ficava no
  // horário velho (visto 23/08: Gilberto remarcou 11h→9h e o convite não
  // mexeu; a base tinha 8+ convites defasados de remarcações antigas).
  async function moveCallMeet(leadId) {
    if (!client.configured()) return null;
    const fresh = await repo.get("leads", leadId);
    if (!fresh || !fresh.callAt || !fresh.callUrl || !fresh.meetEventId) return null;
    const s = callMoment(fresh.callAt);
    if (!s) return null;
    if (fresh.meetScheduledAt && Math.abs(Date.parse(fresh.meetScheduledAt) - s.getTime()) < 60_000) return null;
    // O evento mora no calendário de quem ORGANIZOU: a conta pessoal do closer
    // quando ele conectou a dele, senão a conta do time. Patch pela conta
    // errada dá 404 e o convite seguia mentindo o horário antigo (caso
    // Alcindotzwicins, 25/08: remarcado pra hoje, convite preso em ontem).
    const org = fresh.meetOrganizer && (await gu.connectedFor(fresh.meetOrganizer).catch(() => false)) ? fresh.meetOrganizer : "";
    if (!org && !(await client.connected().catch(() => false))) return null;
    const gclient = org ? client.forUser(gu, org) : client;
    const e = new Date(s.getTime() + 45 * 60_000);
    await gclient.patchCalendarEvent(fresh.meetEventId, {
      start: { dateTime: wallClockBrt(s), timeZone: TZ },
      end: { dateTime: wallClockBrt(e), timeZone: TZ },
    });
    await repo.update("leads", fresh.id, { meetScheduledAt: s.toISOString() });
    return { moved: true, at: s.toISOString() };
  }

  async function autoCallMeet(leadId) {
    if (!client.configured()) return null;
    const fresh = await repo.get("leads", leadId);
    if (!fresh || !fresh.callAt) return null;
    // Convite cancelado de propósito (card em No show antes do horário): a
    // sala não renasce sozinha num PATCH de closer. Remarcar cria normalmente.
    if (callInviteCanceled(fresh)) return null;
    if (fresh.callUrl) {
      // Sala de produto @leverads que nasceu na conta do TIME (antes da trava
      // de 01/09) com a call ainda por acontecer: RECRIA na conta do closer —
      // sala da uniquebox com gente @leverads dentro não grava, e gravar toda
      // call de venda é a regra. Call passada nunca é recriada (o resumo
      // pendente mora na sala velha). Fora disso, remarcação: move o evento.
      const s = callMoment(fresh.callAt);
      const reorg = !teamMayOrganize(fresh.saas) && !fresh.meetOrganizer
        && s && s.getTime() > Date.now()
        && fresh.closer && (await gu.meetReadyFor(fresh.closer).catch(() => false));
      if (!reorg) return moveCallMeet(leadId);
      if (fresh.meetEventId && (await client.connected().catch(() => false))) {
        // Convite velho sai da agenda (e-mail de cancelamento pro lead) —
        // best-effort: sem isso o lead ficaria com dois convites válidos.
        try { await client.deleteCalendarEvent(fresh.meetEventId); } catch { /* o convite novo prevalece */ }
      }
      return createCallMeetWithFallback(fresh);
    }
    const ok = (fresh.closer && (await gu.meetReadyFor(fresh.closer).catch(() => false)))
      || (teamMayOrganize(fresh.saas) && (await client.connected().catch(() => false)));
    if (!ok) {
      if (!teamMayOrganize(fresh.saas)) await noteMeetSkip(fresh, "call");
      // Conta do closer não está pronta: outro closer pronto organiza (a call
      // com link vale mais que a gravação na conta certa).
      return createCallMeetWithFallback(fresh, "conta Google do closer sem conexão/escopos do Meet");
    }
    return createCallMeetWithFallback(fresh);
  }

  // SALA COM SEGUNDA CHANCE (raio-x 30/09): em 2 semanas 65 lembretes do dia
  // da call saíram SEM link e 13 dos 19 furos silenciosos nunca receberam o
  // link — a criação na conta do closer falhava (token, API) e o erro era
  // engolido. Agora: falhou na conta do responsável → tenta outro closer
  // pronto como organizador; falhou tudo → o motivo fica em sdrLog.meetError
  // (o lembrete de 2h mostra no alerta) em vez de sumir no log.
  async function createCallMeetWithFallback(fresh, skipReason = "") {
    let first = skipReason;
    if (!skipReason) {
      try { return await createMeetForLead(fresh, { kind: "call" }); }
      catch (err) { first = String(err?.message || err).slice(0, 200); }
    }
    const stampMeet = async (patch) => {
      const cur = (await repo.get("leads", fresh.id).catch(() => null))?.sdrLog || fresh.sdrLog || {};
      await repo.update("leads", fresh.id, { sdrLog: { ...cur, ...patch } }).catch(() => {});
    };
    const users = await repo.list("users").catch(() => []);
    const others = users
      .filter((u) => u.id !== fresh.closer && (u.roles || []).some((r) => r === "closer" || r === "admin") && (!u.saas || u.saas === fresh.saas))
      .sort((a, b) => (a.id === "leonardo" ? -1 : b.id === "leonardo" ? 1 : 0));
    for (const u of others) {
      if (!(await gu.meetReadyFor(u.id).catch(() => false))) continue;
      try {
        const r = await createMeetForLead(fresh, { kind: "call", organizerOverride: u.id });
        await stampMeet({ meetFallback: u.id, meetError: first, meetErrorAt: new Date().toISOString() });
        app.log.warn({ lead: fresh.id, closer: fresh.closer, organizer: u.id, err: first }, "Google: sala da call criada na conta de OUTRO closer (fallback)");
        return r;
      } catch (err) { first = `${first} · ${u.id}: ${String(err?.message || err).slice(0, 80)}`; }
    }
    await stampMeet({ meetError: first.slice(0, 300), meetErrorAt: new Date().toISOString() });
    return null;
  }

  // Call DESMARCADA sem horário novo (lead cancelou; sdr-brain): o evento do
  // calendário morre (sendUpdates=all manda o e-mail de cancelamento pro
  // convidado), o espelho na agenda pessoal do closer some e os campos do Meet
  // zeram — a próxima marcação nasce com sala nova. Só age com o callAt JÁ
  // limpo: convite de call ainda de pé nunca é apagado por engano. A única
  // exceção é o card em No show com a call AINDA POR VIR (02/12/2026): o time
  // já sabe que o lead não vem, o convite sai e o horário fica no lead, com o
  // carimbo callInviteCanceledFor (meet-time.js) pra nada recriar a sala nem
  // o bloco na agenda pessoal.
  async function cancelCallMeet(leadId) {
    const fresh = await repo.get("leads", leadId);
    if (!fresh) return null;
    const furoAntecipado = noShowAheadOfCall(fresh);
    if (fresh.callAt && !furoAntecipado) return null;
    const patch = furoAntecipado ? { callInviteCanceledFor: fresh.callAt } : {};
    if (fresh.meetEventId) {
      // Apaga com a conta que ORGANIZOU o Meet (a pessoal do closer quando foi
      // ela, senão a do time) — o evento mora no calendário do organizador.
      const org = fresh.meetOrganizer && (await gu.connectedFor(fresh.meetOrganizer).catch(() => false)) ? fresh.meetOrganizer : "";
      const gclient = org ? client.forUser(gu, org) : client;
      if (org || (client.configured() && (await client.connected().catch(() => false)))) {
        try {
          await gclient.deleteCalendarEvent(fresh.meetEventId, org ? "primary" : undefined);
          Object.assign(patch, { callUrl: "", meetEventId: "", meetScheduledAt: "", meetOrganizer: "" });
        } catch (err) {
          app.log.warn({ err: err.message, lead: leadId }, "Google: cancelamento do evento da call falhou");
        }
      }
    }
    if (Object.keys(patch).length) await repo.update("leads", fresh.id, patch);
    // Sem callAt (ou com o convite cancelado no No show), o espelho pessoal
    // (calCallEventId) sai da agenda do closer.
    try { await syncPersonalCalendar(repo, gu, { ...fresh, ...patch }); } catch { /* fail-open */ }
    return { ok: true, eventRemoved: "meetEventId" in patch };
  }

  app.post("/api/leads/:id/meet", async (req, reply) => {
    if (!client.configured()) return reply.code(NOT_CONFIGURED).send({ error: "Google não configurado (GOOGLE_CLIENT_ID/SECRET)" });
    const lead = await repo.get("leads", req.params.id);
    if (!lead) return reply.code(404).send({ error: "Not found" });
    const kind = req.body?.kind === "integracao" ? "integracao" : "call";
    // Sala JÁ existe: não duplica o evento (o Meet agora nasce sozinho no
    // agendamento, e o botão do Meu dia chega depois). O gatilho do tipo ainda
    // resolve remarcação e a recriação de sala nascida na conta do time.
    const existingUrl = kind === "integracao" ? lead.integrationCallUrl : lead.callUrl;
    if (existingUrl) {
      const r = await (kind === "integracao" ? autoIntegrationMeet(lead.id) : autoCallMeet(lead.id)).catch(() => null);
      if (r?.callUrl) return r; // sala recriada na conta do responsável
      const fresh = (await repo.get("leads", lead.id)) || lead;
      return {
        ok: true, kind, existing: true,
        callUrl: kind === "integracao" ? fresh.integrationCallUrl : fresh.callUrl,
        organizer: (kind === "integracao" ? fresh.integrationMeetOrganizer : fresh.meetOrganizer) || "",
      };
    }
    // Conta apta: a @leverads do responsável pela call sempre serve; a do time
    // só organiza produto do Workspace dela (UniqueKids) — nos demais, sala da
    // uniquebox não grava, então o erro pede a conexão pessoal em vez de criar.
    const resp = meetResponsible(lead, kind);
    const respReady = !!(resp && (await gu.meetReadyFor(resp).catch(() => false)));
    const anyAccount = respReady || (teamMayOrganize(lead.saas) && (await client.connected()));
    if (!anyAccount && teamMayOrganize(lead.saas)) return reply.code(NOT_CONFIGURED).send({ error: "Google não conectado — conecte a conta do time em Ajustes → Integrações, ou a sua conta @leverads no card Minha conta Google" });
    try {
      return await createMeetForLead(lead, { kind, guests: req.body?.guests, email: req.body?.email, log: req.log });
    } catch (err) {
      // 422 pro caso "conecte a sua conta @leverads": é conserto do usuário,
      // não falha do Google (e 5xx o proxy da hospedagem engole).
      const code = err.code === "personal_account_required" ? 422 : UPSTREAM_FAILED;
      return reply.code(code).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  // Cancela o convite da call DESMARCADA: é o cancelCallMeet do robô por HTTP,
  // pra quem desmarca de fora (a Ponte do CRM novo limpa o horário pelo PATCH e
  // chama aqui). Com a call ainda marcada não apaga nada (409): convite de pé
  // nunca some por engano. Sem evento, responde ok com eventRemoved: false.
  // Exceção (02/12/2026): card em No show com a call ainda por vir — a Ponte
  // move pra No show e chama aqui; o convite sai e o horário fica no lead.
  app.post("/api/leads/:id/meet/cancel", async (req, reply) => {
    const lead = await repo.get("leads", req.params.id);
    if (!lead) return reply.code(404).send({ error: "Not found" });
    if (lead.callAt && !noShowAheadOfCall(lead)) return reply.code(409).send({ error: "a call ainda está marcada: desmarque o horário antes de cancelar o convite" });
    const r = await cancelCallMeet(lead.id);
    return { ok: true, eventRemoved: !!r?.eventRemoved };
  });

  // Encerra a conferência que ficou ABERTA na sala do lead. Sala esquecida
  // aberta trava gravação/transcrição (o Google só fecha quando o último sai),
  // e sem isso alguém tinha que entrar no Meet pra clicar em encerrar.
  app.post("/api/leads/:id/meet/end", async (req, reply) => {
    const lead = await repo.get("leads", req.params.id);
    if (!lead) return reply.code(404).send({ error: "Not found" });
    const kind = req.body?.kind === "integracao" ? "integracao" : "call";
    const url = kind === "integracao" ? lead.integrationCallUrl : lead.callUrl;
    const code = (String(url || "").match(/meet\.google\.com\/([a-z0-9-]+)/i) || [])[1];
    if (!code) return reply.code(422).send({ error: "esse lead não tem sala do Meet nesse tipo de call" });
    // Só o ORGANIZADOR consegue encerrar a sala: usa o token de quem criou o
    // Meet (meetOrganizer), com a conta do time pras calls antigas.
    const org = kind === "integracao" ? lead.integrationMeetOrganizer : lead.meetOrganizer;
    const gclient = org && (await gu.connectedFor(org).catch(() => false)) ? client.forUser(gu, org) : client;
    if (!org && !(await client.connected())) return reply.code(NOT_CONFIGURED).send({ error: "Google não conectado — Ajustes → Integrações → Conectar Google" });
    try {
      const r = await gclient.endActiveConference(code);
      return { ok: true, ...r };
    } catch (err) {
      // 422, NUNCA 5xx: o proxy da hospedagem troca o corpo de qualquer 5xx
      // pela página de erro dele (HTML "Not Found"), e aí o motivo real da Meta
      // não chega a quem clicou. Mesmo tratamento das rotas de WhatsApp.
      return reply.code(422).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  // Resumo estratégico da call (transcrição do Meet → Claude → timeline).
  // force = re-resumir mesmo já tendo resumo desta call.
  app.post("/api/leads/:id/call-summary", async (req, reply) => {
    if (!summarizer) return reply.code(NOT_CONFIGURED).send({ error: "IA não configurada — defina OPENROUTER_API_KEY (ou ANTHROPIC_API_KEY) no servidor" });
    try {
      const r = await summarizer.summarizeLead(req.params.id, { force: !!req.body?.force, kind: req.body?.kind === "integracao" ? "integracao" : "call" });
      if (!r.ok && r.reason === "not_found") return reply.code(404).send({ error: "Not found" });
      return r;
    } catch (err) {
      req.log.warn({ err: err.message, lead: req.params.id }, "resumo de call falhou");
      return reply.code(UPSTREAM_FAILED).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  // Briefing de passagem pro integrador (transcrição da call de VENDA → ordem de
  // serviço do onboarding). Gerado sozinho quando o card entra em Integração;
  // esta rota é o "gerar agora" do drawer. force = refazer.
  app.post("/api/leads/:id/integration-brief", async (req, reply) => {
    if (!briefer) return reply.code(NOT_CONFIGURED).send({ error: "IA não configurada — defina OPENROUTER_API_KEY (ou ANTHROPIC_API_KEY) no servidor" });
    try {
      const r = await briefer.briefLead(req.params.id, { force: !!req.body?.force });
      if (!r.ok && r.reason === "not_found") return reply.code(404).send({ error: "Not found" });
      return r;
    } catch (err) {
      req.log.warn({ err: err.message, lead: req.params.id }, "briefing de integração falhou");
      return reply.code(UPSTREAM_FAILED).send({ error: String(err.message || err).slice(0, 300) });
    }
  });

  return { client, googleUser: gu, briefer, autoIntegrationMeet, moveIntegrationMeet, cancelIntegrationMeet, autoCallMeet, moveCallMeet, cancelCallMeet };
}
