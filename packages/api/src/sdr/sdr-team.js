// O TIME DE SDR E O ROBÔ (Leo, 07/12/2026). As SDRs (Ana e Manuela) agendam
// no horário delas: seg a qui das 8h às 22h, sex das 8h às 17h. Fora disso
// (noite, fim de semana, feriado nacional) quem agenda é o robô. No horário
// delas o robô só entra quando o lead fica esperando:
//
//   - lead que acabou de chegar: 10 min pra uma pessoa pegar (ligar com
//     conversa, agendar ou mandar WhatsApp); ninguém pegou, o robô assume;
//   - lead que uma pessoa pegou: ela é a dona por 7 dias úteis e o robô espera
//     30 min pela resposta dela a cada mensagem do lead; passou disso, ele
//     responde seguindo a conversa, até ela voltar a escrever.
//
// O que a pessoa fez vem do CRM NOVO: desde 24/11 (Manuela) e 30/11 (Ana) o
// WhatsApp delas sai por lá, as ligações são do discador de lá e o "Eu ligo"
// é do Aeroporto. Nada disso passa pelo banco daqui, e o robô respondia o lead
// no meio da conversa delas (29 dos 70 leads em que elas escreveram de 30/11 a
// 07/12). A ponte do OpenBot (porta do SDR, VPS2) lê o CRM novo e carimba no
// lead pela rota POST /api/sdr/agent/team:
//
//   lead.sdrTeam.out     última mensagem de pessoa no WhatsApp       { at, by }
//   lead.sdrTeam.dial    última ligação discada, qualquer desfecho    { at, by }
//   lead.sdrTeam.talk    última ligação em que a pessoa falou com ele { at, by }
//   lead.sdrTeam.claim   "Eu ligo" no Aeroporto                      { at, by }
//   lead.sdrTeam.window  a dona do lead por 7 dias úteis      { from, by, via }
//
// `by` é o id do usuário daqui (users.id). Leitura pura, sem repo: o motor
// (sdr-flow.js), as rotas do agente (sdr-agent.js) e o cérebro nativo
// (sdr-brain.js) fazem a mesma pergunta e recebem a mesma resposta. A ponte
// grava os carimbos sempre; sem `sdrBot.teamHours` no produto ninguém os lê e
// o robô é o de antes (o horário é a chave que liga a regra).

import { isNationalHoliday } from "../shared/holidays.js";
import { SDR_BOT_AUTHOR } from "../shared/sdr-bot-user.js";
import { isNoShowStage } from "../crm/stages.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BRT = 3 * HOUR; // Brasília, UTC-3 fixo (sem horário de verão desde 2019)
// Relógio de dois servidores (CRM novo × este): o carimbo de uma pessoa pode
// chegar alguns segundos "antes" da chegada do lead.
const SKEW_MS = 2 * MIN;

// Expediente das SDRs por dia da semana (0 = domingo … 6 = sábado), em horas
// de Brasília [início, fim). Dia fora da lista é do robô.
export const TEAM_HOURS = { 1: [8, 22], 2: [8, 22], 3: [8, 22], 4: [8, 22], 5: [8, 17] };
export const TEAM_KINDS = ["out", "dial", "talk", "claim"];
// O que faz de uma pessoa a dona do lead (Leo, 07/12, item 3): mandar WhatsApp
// ou falar com ele por ligação. Discar sem atender e o "Eu ligo" só seguram o
// primeiro toque do robô (item 2: "se nenhuma SDR ligou nem escreveu").
const ENGAGES = new Set(["out", "talk"]);

const clock = (ms) => new Date(ms - BRT); // campos UTC = relógio de Brasília
const iso = (ms) => new Date(ms).toISOString();
const msOf = (v) => { const n = Date.parse(v || ""); return Number.isFinite(n) ? n : NaN; };

export const brtDay = (ms) => clock(ms).toISOString().slice(0, 10);

// `sdrBot.teamHours` do produto: { "1": [8, 22], … } ou `true` (o padrão
// acima). Qualquer outra coisa = regra desligada.
export function teamHoursOf(raw) {
  if (raw === true) return TEAM_HOURS;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [day, span] of Object.entries(raw)) {
    const d = Number(day);
    const [start, end] = Array.isArray(span) ? span.map(Number) : [];
    if (!Number.isInteger(d) || d < 0 || d > 6) continue;
    if (!(start >= 0 && end <= 24 && end > start)) continue;
    out[d] = [start, end];
  }
  return Object.keys(out).length ? out : null;
}

// As SDRs estão no horário delas agora? Feriado nacional é sempre do robô.
export function isTeamTime(cfg, at) {
  const hours = cfg?.teamHours;
  if (!hours) return false;
  const c = clock(new Date(at).getTime());
  if (isNationalHoliday(c.toISOString())) return false;
  const span = hours[c.getUTCDay()];
  if (!span) return false;
  const h = c.getUTCHours() + c.getUTCMinutes() / 60;
  return h >= span[0] && h < span[1];
}

// Dia útil: seg a sex, fora feriado nacional.
export function isBusinessDay(ms) {
  const c = clock(ms);
  const dow = c.getUTCDay();
  return dow >= 1 && dow <= 5 && !isNationalHoliday(c.toISOString());
}

const brtMidnight = (ms) => { const c = clock(ms); return Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()) + BRT; };

// Fim do expediente de hoje (22h de seg a qui, 17h na sexta): depois dele a
// espera acaba, quanto faltasse dela.
const teamTimeEndMs = (cfg, ms) => brtMidnight(ms) + (cfg.teamHours[clock(ms).getUTCDay()]?.[1] ?? 24) * HOUR;

// Fim (exclusivo) do n-ésimo dia útil, contando como dia 1 o primeiro dia útil
// a partir de `fromMs` (o próprio dia, se for útil). Lead pego na segunda às
// 10h com n = 7: segunda é o dia 1 e a janela vai até a terça seguinte, 23h59.
export function businessDaysEnd(fromMs, n) {
  let day = brtMidnight(fromMs);
  let count = 0;
  for (let i = 0; i < 400 && count < n; i++) {
    if (isBusinessDay(day + 12 * HOUR)) count++;
    day += DAY;
  }
  return day;
}

// Em qual dia útil da janela `nowMs` está (1 = o primeiro). 0 = antes dela.
export function businessDayIndex(fromMs, nowMs) {
  let day = brtMidnight(fromMs);
  const today = brtMidnight(nowMs);
  let count = 0;
  for (let i = 0; i < 400 && day <= today; i++) {
    if (isBusinessDay(day + 12 * HOUR)) count++;
    day += DAY;
  }
  return count;
}

// Início do ciclo do lead: a chegada, ou o último recomeço (card puxado de
// volta pro Novo lead, no-show passado às SDRs, resposta à reativação de
// sexta). Pessoa que pegou o lead ANTES disso não é mais a dona.
export function cycleStartMs(lead) {
  return Math.max(
    msOf(lead?.createdAt) || 0,
    msOf(lead?.cadenciaDesde) || 0,
    msOf(lead?.sdrLog?.noshowHandoffAt) || 0,
    msOf(lead?.sdrLog?.friday?.replyAt) || 0,
  );
}

// A janela da dona no ciclo atual, aberta ou já vencida; null se não houver
// (ou se a regra está desligada no produto).
function windowInCycle(lead, cfg) {
  return cfg?.teamHours ? rawWindow(lead, cfg) : null;
}

function rawWindow(lead, cfg) {
  const w = lead?.sdrTeam?.window;
  const from = msOf(w?.from);
  if (!Number.isFinite(from) || from < cycleStartMs(lead) - SKEW_MS) return null;
  return { ...w, fromMs: from, endMs: businessDaysEnd(from, cfg?.teamWindowDays || 7) };
}

// A dona do lead AGORA (janela de 7 dias úteis aberta), ou null.
export function teamWindow(lead, nowMs, cfg) {
  const w = windowInCycle(lead, cfg);
  return w && nowMs < w.endMs ? w : null;
}

// A janela da dona deste ciclo já venceu (o lead é do robô desde então).
export function teamWindowEnded(lead, nowMs, cfg) {
  const w = windowInCycle(lead, cfg);
  return !!w && nowMs >= w.endMs;
}

// Última fala de PESSOA com o lead: a mensagem do inbox daqui (autor é um
// usuário) ou, pelo CRM novo (carimbo da ponte), a mensagem de WhatsApp ou a
// ligação em que a pessoa falou com ele (R-126). 0 = nenhuma. `team` false =
// só o inbox daqui (regra desligada no produto).
export function personOutMs(lead, msgs = [], humanIds = new Set(), team = true) {
  const here = [...msgs].reverse().find((m) => m.direction === "out" && humanIds.has(m.author));
  const t = team ? lead?.sdrTeam || {} : {};
  return Math.max(msOf(here?.at) || 0, msOf(t.out?.at) || 0, msOf(t.talk?.at) || 0);
}

// Alguém do time está em cima do lead novo (discou, pegou no Aeroporto,
// escreveu ou falou com ele) desde `sinceMs`?
export function teamTouchedSince(lead, sinceMs) {
  const t = lead?.sdrTeam || {};
  return TEAM_KINDS.some((k) => (msOf(t[k]?.at) || 0) >= sinceMs - SKEW_MS);
}

// Quem do time escreveu ou falou com o lead (pelo CRM novo) por último desde
// `sinceMs`: o id da pessoa, ou "".
export function teamEngagedBy(lead, sinceMs) {
  const t = lead?.sdrTeam || {};
  const last = [...ENGAGES].map((k) => t[k]).filter((e) => (msOf(e?.at) || 0) >= sinceMs - SKEW_MS)
    .sort((a, b) => msOf(b.at) - msOf(a.at))[0];
  return last?.by || "";
}

// Uma pessoa escreveu ou falou com o lead (pelo CRM novo) desde `sinceMs`?
export const teamEngagedSince = (lead, sinceMs) => !!teamEngagedBy(lead, sinceMs);

// O robô respondeu o lead (conversa, não toque agendado) depois de `sinceMs`?
// Toque do motor (via "flow") e do relógio (via "toque") não contam: a
// retomada das 9h reabre a conversa PRA ela, não toma o lead.
const robotAnsweredSince = (msgs, sinceMs) => msgs.some((m) => m.direction === "out" && m.author === SDR_BOT_AUTHOR
  && !["flow", "toque"].includes(m.via) && (msOf(m.at) || 0) > sinceMs);

// O no-show é do robô do resgate (sdr-flow.js, seção 3) até o motor passá-lo
// às SDRs (seção 3c: um dia sem resposta, ou uma pessoa falou com o lead).
// Leo, 07/12, item 8: o robô remarca; sem retorno, vai pras SDRs. As 72h
// (contadas do furo ou da última mensagem da conversa, `lastMsgMs`) são só a
// rede de segurança pro furo de antes de ligar a regra.
export function noshowWithRobot(lead, nowMs, lastMsgMs = 0) {
  if (!isNoShowStage(lead?.stage)) return false;
  const log = lead?.sdrLog || {};
  if (log.noshowFor !== lead.stageSince || log.noshowHandoffFor === lead.stageSince) return false;
  if (!["text", "template"].includes(log.noshowVia)) return false;
  const at = msOf(log.noshowAt);
  return Number.isFinite(at) && nowMs - Math.max(at, lastMsgMs || 0) < 72 * HOUR && !teamEngagedBy(lead, at + SKEW_MS);
}

// Resposta à reativação de sexta enviada HOJE: o lead que responde no horário
// delas vai pras SDRs como lead novo (Leo, 07/12, item 7). Devolve a hora da
// primeira resposta, ou NaN.
export function fridayReplyMs(lead, msgs, nowMs) {
  const sent = msOf(lead?.sdrLog?.friday?.lastAt);
  if (!Number.isFinite(sent) || brtDay(sent) !== brtDay(nowMs)) return NaN;
  const first = msgs.find((m) => m.direction === "in" && (msOf(m.at) || 0) > sent);
  return first ? msOf(first.at) : NaN;
}

// O robô espera a pessoa antes de responder este lead? null = pode responder;
// { why, until, by? } = espera. `why`: "lead_novo" (os 10 min de quem acabou de
// chegar) ou "sdr_dona" (os 30 min da dona do lead).
export function teamHold({ cfg, lead, msgs = [], humanIds = new Set(), nowMs = Date.now() } = {}) {
  if (!cfg?.teamHours || !lead || !isTeamTime(cfg, nowMs)) return null;
  const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
  if (!lastIn) return null;
  if (noshowWithRobot(lead, nowMs, msOf(msgs[msgs.length - 1]?.at) || 0)) return null;
  const win = teamWindow(lead, nowMs, cfg);
  if (!win) {
    const reply = fridayReplyMs(lead, msgs, nowMs);
    const arrival = Math.max(cycleStartMs(lead), Number.isFinite(reply) ? reply : 0);
    const until = Math.min(arrival + (cfg.teamNewLeadMin || 10) * MIN, teamTimeEndMs(cfg, nowMs));
    return nowMs < until ? { why: "lead_novo", until: iso(until) } : null;
  }
  // O robô já entrou nesta ausência: segue a conversa até a dona voltar.
  if (robotAnsweredSince(msgs, Math.max(win.fromMs, personOutMs(lead, msgs, humanIds)))) return null;
  const until = Math.min((msOf(lastIn.at) || 0) + (cfg.teamReplyMin || 30) * MIN, teamTimeEndMs(cfg, nowMs));
  return nowMs < until ? { why: "sdr_dona", until: iso(until), by: win.by || "" } : null;
}

// Junta carimbos novos da ponte ao lead. Devolve o `sdrTeam` novo, ou null se
// nada mudou. A dona: a primeira SDR que escreveu ou falou com o lead no
// ciclo; janela vencida e SDR pegando de novo = janela nova (item 3: "a SDR
// que agendou, ou que ligou e mandou WhatsApp, fica dona por 7 dias úteis").
// No CRM novo closers e admin também discam e pegam lead: o que eles fazem
// carimba (segura o 1º toque, conta como fala humana), mas só quem `canOwn`
// (papel de SDR) vira dona.
export function mergeTeamEvents(lead, events = [], cfg = null, canOwn = () => true, nowMs = Date.now()) {
  const cur = lead?.sdrTeam || {};
  const next = { ...cur };
  const cycle = cycleStartMs(lead);
  let changed = false;
  // Em ordem: a ponte reenvia lotes (primeira carga, volta de queda) e a janela
  // depende de qual fala veio primeiro.
  // Carimbo do futuro (relógio errado do outro lado) travaria o lead: fora.
  const sorted = events.filter((e) => TEAM_KINDS.includes(e?.kind) && msOf(e?.at) <= nowMs + SKEW_MS && e?.by)
    .sort((a, b) => msOf(a.at) - msOf(b.at));
  for (const e of sorted) {
    const at = msOf(e.at);
    const by = String(e.by).slice(0, 64);
    if (at > (msOf(next[e.kind]?.at) || 0)) { next[e.kind] = { at: iso(at), by }; changed = true; }
    if (!ENGAGES.has(e.kind) || at < cycle - SKEW_MS || !canOwn(by)) continue;
    const w = rawWindow({ ...lead, sdrTeam: next }, cfg);
    // Sem janela no ciclo, ou a de antes venceu: esta fala abre uma nova. Fala
    // que chegou atrasada (de antes do início da janela atual) só a antecipa
    // se a janela dela ainda cobrisse esse início.
    const opens = !w || at >= w.endMs
      || (at < w.fromMs && businessDaysEnd(at, cfg?.teamWindowDays || 7) > w.fromMs);
    if (opens) {
      next.window = { from: iso(at), by, via: e.kind };
      changed = true;
    }
  }
  return changed ? next : null;
}
