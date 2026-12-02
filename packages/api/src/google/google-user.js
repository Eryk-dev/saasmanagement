// Google POR USUÁRIO — cada pessoa conecta a PRÓPRIA conta (@leverads.com.br)
// no seu usuário do cockpit. Usa o MESMO app OAuth do google.js
// (GOOGLE_CLIENT_ID/SECRET), mas o refresh token vive em CADA usuário
// (users.google), não no app_config.
//
// Desde 22/08/2026 (transição pros e-mails @leverads) a conexão pessoal deixa
// de ser só espelho de agenda: com os escopos do Meet, a conta do RESPONSÁVEL
// passa a ORGANIZAR a call dele (createMeetForLead usa client.forUser) — a
// gravação cai no Drive dele e o resumo é lido pela conta dele. A conta única
// do time (google.js) segue como fallback de quem não conectou, organizadora
// das calls antigas e remetente do Gmail dos disparos. SDR não precisa de
// e-mail: a call é sempre do closer.
import { callInviteCanceled } from "./meet-time.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CAL_URL = "https://www.googleapis.com/calendar/v3";
const USER_SCOPE = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/meetings.space.created",   // criar/organizar a sala da call
  "https://www.googleapis.com/auth/meetings.space.settings",  // sala aberta + gravação/transcrição automáticas
  "https://www.googleapis.com/auth/meetings.space.readonly",  // ler a transcrição pós-call
  "https://www.googleapis.com/auth/drive.readonly",           // fallback: Doc de transcrição no Drive
  "openid",
  "email",
].join(" ");
const TZ = "America/Sao_Paulo";

export function makeGoogleUser({ fetch: f = globalThis.fetch, clientId = "", clientSecret = "", repo } = {}) {
  const configured = () => !!(clientId && clientSecret);
  const cache = new Map(); // userId -> { token, exp } (access token em memória)

  const userRec = async (userId) => (userId && repo ? await repo.get("users", userId) : null);
  const connectedFor = async (userId) => !!(await userRec(userId))?.google?.refreshToken;
  const accountFor = async (userId) => (await userRec(userId))?.google?.account || "";
  // Pronta pra ORGANIZAR a call (criar o Meet + abrir a sala + ler transcrição)?
  // Conexão antiga (só calendar.events) fica de fora até a pessoa reconectar —
  // criar o Meet sem os escopos da sala deixaria a call sem gravação nem resumo,
  // pior que o fallback da conta do time.
  const meetReadyFor = async (userId) => {
    const g = (await userRec(userId))?.google;
    const sc = String(g?.scopes || "");
    return !!(g?.refreshToken && /meetings\.space\.created/.test(sc) && /meetings\.space\.settings/.test(sc) && /meetings\.space\.readonly/.test(sc));
  };

  function authUrl(redirectUri, state) {
    const q = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code",
      scope: USER_SCOPE, access_type: "offline", prompt: "consent", state,
    });
    return `${AUTH_URL}?${q}`;
  }

  async function tokenPost(params) {
    const res = await f(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status >= 400 || body.error) {
      throw new Error(`Google -> ${res.status}: ${body.error_description || body.error || "falha no token"}`);
    }
    return body;
  }

  // Troca o code do callback pelos tokens e PERSISTE o refresh token no usuário.
  async function exchangeCodeForUser(code, redirectUri, userId) {
    if (!userId) throw new Error("exchangeCodeForUser: userId obrigatório");
    const b = await tokenPost({
      code, client_id: clientId, client_secret: clientSecret,
      redirect_uri: redirectUri, grant_type: "authorization_code",
    });
    let acct = "";
    try { acct = JSON.parse(Buffer.from(String(b.id_token).split(".")[1], "base64url").toString()).email || ""; } catch { /* opcional */ }
    const u = await userRec(userId);
    const prev = u?.google || {};
    const google = {
      refreshToken: b.refresh_token || prev.refreshToken || "",
      account: acct || prev.account || "",
      scopes: b.scope || prev.scopes || "",
      connectedAt: new Date().toISOString(),
    };
    await repo.update("users", userId, { google });
    cache.set(userId, { token: b.access_token || "", exp: Date.now() + (Number(b.expires_in) || 3600) * 1000 - 60_000 });
    return { account: google.account };
  }

  async function accessToken(userId) {
    const c = cache.get(userId);
    if (c && c.token && Date.now() < c.exp) return c.token;
    const g = (await userRec(userId))?.google;
    if (!g?.refreshToken) throw new Error("Usuário sem Google conectado");
    const b = await tokenPost({
      refresh_token: g.refreshToken, client_id: clientId, client_secret: clientSecret,
      grant_type: "refresh_token",
    });
    const tok = { token: b.access_token, exp: Date.now() + (Number(b.expires_in) || 3600) * 1000 - 60_000 };
    cache.set(userId, tok);
    return tok.token;
  }

  async function disconnect(userId) {
    cache.delete(userId);
    if (await userRec(userId)) await repo.update("users", userId, { google: null });
  }

  // Upsert de evento SIMPLES (sem Meet) no calendário primário do usuário.
  // sendUpdates=none: NÃO manda convite pro cliente pela conta pessoal (a conta
  // do time já convida no Meet) — é só o bloco de agenda de quem é responsável.
  // Evento apagado na mão (404 no PATCH) → recria do zero.
  async function upsertEvent(userId, { eventId = "", summary, description = "", start, end }) {
    const token = await accessToken(userId);
    const base = `${CAL_URL}/calendars/primary/events`;
    const url = (eventId ? `${base}/${encodeURIComponent(eventId)}` : base) + "?sendUpdates=none";
    const res = await f(url, {
      method: eventId ? "PATCH" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ summary, description, start, end }),
    });
    const b = await res.json().catch(() => ({}));
    if (res.status === 404 && eventId) return upsertEvent(userId, { summary, description, start, end });
    if (res.status >= 400 || b.error) throw new Error(`Calendar -> ${res.status}: ${b.error?.message || "falha ao gravar o evento"}`);
    return { eventId: b.id };
  }

  async function deleteEvent(userId, eventId) {
    if (!eventId) return;
    try {
      const token = await accessToken(userId);
      await f(`${CAL_URL}/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`, {
        method: "DELETE", headers: { authorization: `Bearer ${token}` },
      });
    } catch { /* best-effort */ }
  }

  // Horários OCUPADOS na agenda primária da pessoa entre timeMin e timeMax (ISO):
  // só os intervalos e o id do evento, nunca título ou convidados. Livre
  // ("Disponível"), cancelado e convite recusado não ocupam; dia inteiro ocupado
  // vira o dia todo. Cache de 60s pra grade não bater no Google a cada render;
  // `fresh` (a conferência ao salvar) lê sempre ao vivo.
  const busyCache = new Map(); // `${userId}|${min}|${max}` -> { at, items }
  async function listBusy(userId, timeMin, timeMax, { fresh = false } = {}) {
    const key = `${userId}|${timeMin}|${timeMax}`;
    const hit = busyCache.get(key);
    if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.items;
    const token = await accessToken(userId);
    const q = new URLSearchParams({ timeMin, timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "250" });
    const res = await f(`${CAL_URL}/calendars/primary/events?${q}`, { headers: { authorization: `Bearer ${token}` } });
    const b = await res.json().catch(() => ({}));
    if (res.status >= 400 || b.error) throw new Error(`Calendar -> ${res.status}: ${b.error?.message || "falha ao ler a agenda"}`);
    const at = (x) => x?.dateTime || (x?.date ? `${x.date}T00:00:00-03:00` : "");
    const items = (b.items || [])
      .filter((ev) => ev.status !== "cancelled" && ev.transparency !== "transparent"
        && !(ev.attendees || []).some((a) => a.self && a.responseStatus === "declined"))
      .map((ev) => ({ id: ev.id, start: at(ev.start), end: at(ev.end) }))
      .filter((x) => x.start && x.end);
    busyCache.set(key, { at: Date.now(), items });
    if (busyCache.size > 500) busyCache.delete(busyCache.keys().next().value);
    return items;
  }

  // Um evento da agenda primária (ligar à mão a marcação pelo link a um card).
  // null = não existe mais.
  async function getEvent(userId, eventId) {
    const token = await accessToken(userId);
    const res = await f(`${CAL_URL}/calendars/primary/events/${encodeURIComponent(eventId)}`, { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 404 || res.status === 410) return null;
    const b = await res.json().catch(() => ({}));
    if (res.status >= 400 || b.error) throw new Error(`Calendar -> ${res.status}: ${b.error?.message || "falha ao ler o evento"}`);
    return b;
  }

  return { configured, connectedFor, accountFor, meetReadyFor, authUrl, exchangeCodeForUser, accessToken, disconnect, upsertEvent, deleteEvent, listBusy, getEvent };
}

// callAt/integrationAt são hora de Brasília sem fuso ("YYYY-MM-DDTHH:MM"): o
// Calendar recebe o horário cru + timeZone (sem conversão). Data pura (10 chars)
// vira evento de dia inteiro.
function calTimes(at, minutes) {
  const v = String(at || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(v + "T00:00:00");
    const nx = new Date(d.getTime() + 86_400_000);
    const day = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    return { start: { date: day(d) }, end: { date: day(nx) } };
  }
  const s = new Date(v + (v.length === 16 ? ":00" : ""));
  const e = new Date(s.getTime() + minutes * 60_000);
  const naive = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:00`;
  return { start: { dateTime: naive(s), timeZone: TZ }, end: { dateTime: naive(e), timeZone: TZ } };
}

// Espelha call/integração do lead na agenda PESSOAL do responsável. Best-effort
// puro: nunca lança. Guarda o eventId + o dono na própria lead (calCall*/calInteg*)
// pra que reagendar atualize o MESMO evento e reatribuir/limpar apague o antigo.
// Retorna um patch com os campos de rastreio (aplicado na lead pelo chamador).
export async function syncPersonalCalendar(repo, gu, lead) {
  if (!gu || !gu.configured() || !lead) return {};
  const who = (lead.company ? `${lead.name} (${lead.company})` : lead.name) || "cliente";
  // Link da sala do TIPO: a call de venda tem o dela, a integração tem a
  // própria (integrationCallUrl) — o bloco do integrador levava o link da venda.
  const meetLineOf = (url) => (url ? `Meet: ${url}` : "");

  async function one({ at, responsible, minutes, idField, userField, summary, meetUrl }) {
    const curId = lead[idField] || "";
    const curUser = lead[userField] || "";
    const patch = {};
    let want = false;
    try { want = !!(at && responsible && (await gu.connectedFor(responsible))); } catch { want = false; }
    if (want) {
      const { start, end } = calTimes(at, minutes);
      const description = [`Lead: ${lead.name}`, lead.phone ? `WhatsApp: ${lead.phone}` : "", lead.email ? `E-mail: ${lead.email}` : "", meetLineOf(meetUrl)]
        .filter(Boolean).join("\n");
      let eventId = curId;
      // Reatribuído pra outra pessoa: apaga da agenda antiga.
      if (curId && curUser && curUser !== responsible) { await gu.deleteEvent(curUser, curId); eventId = ""; }
      try {
        const r = await gu.upsertEvent(responsible, { eventId, summary, description, start, end });
        if (r.eventId !== curId || curUser !== responsible) { patch[idField] = r.eventId; patch[userField] = responsible; }
      } catch { /* mantém o que tinha */ }
    } else if (curId && curUser) {
      await gu.deleteEvent(curUser, curId);
      patch[idField] = ""; patch[userField] = "";
    }
    return patch;
  }

  // Meet organizado pela PRÓPRIA conta do responsável (meetOrganizer): o evento
  // real já está na agenda dele como organizador — espelhar duplicaria o bloco.
  // responsible vazio também derruba o espelho antigo, se havia.
  const callResp = lead.meetOrganizer && lead.meetOrganizer === lead.closer ? "" : lead.closer;
  const integResp = lead.integrationMeetOrganizer && lead.integrationMeetOrganizer === lead.integrator ? "" : lead.integrator;
  const patch = {
    // convite cancelado no No show antes do horário: sem bloco (o horário segue no lead só pro placar e pro resgate)
    ...(await one({ at: callInviteCanceled(lead) ? "" : lead.callAt, responsible: callResp, minutes: 45, idField: "calCallEventId", userField: "calCallUser", summary: `Call · ${who}`, meetUrl: lead.callUrl })),
    ...(await one({ at: lead.integrationAt, responsible: integResp, minutes: 60, idField: "calIntegEventId", userField: "calIntegUser", summary: `Integração · ${who}`, meetUrl: lead.integrationCallUrl })),
  };
  if (Object.keys(patch).length) { try { await repo.update("leads", lead.id, patch); } catch { /* fail-open */ } }
  return patch;
}
