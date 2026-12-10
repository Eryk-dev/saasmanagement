// Resumo estratégico de call — cola o circuito Meet → transcrição → Claude →
// timeline do lead. summarizeLead faz UMA call; startCallSummaries é o poller
// que detecta calls encerradas (Meet criado pelo cockpit) e resume sozinho.
// O resumo vira activity "call_summary" (visível no drawer) e preenche o
// próximo toque do GPS quando a IA sugere follow-up e o lead está em aberto.
import { logActivity, appointmentAt } from "../crm/lead-flow.js";
import { syncClientPending } from "../customers/client-pending.js";
import { kindOf } from "../crm/stages.js";
import { followupDayOf, dayStartIso } from "../shared/followup-contacts.js";
import { fetchRoomTranscript, keepTranscript, meetCode } from "./meeting-transcripts.js";

const CLOSED_STAGE = /perdid|ganh|fechad|won|lost|cliente/i;

// Dois tipos de call por lead, cada um com seu Meet e dedup próprios (a call de
// integração NÃO sobrescreve a de venda): campos do lead, marcador de dedup e o
// método de IA que resume. `call` = venda; `integracao` = onboarding pós-venda.
const MEET_KINDS = {
  call: {
    urlField: "callUrl", eventField: "meetEventId", schedField: "meetScheduledAt",
    dedupField: "callSummaryFor", stampField: "callSummaryAt", ai: "summarizeCall",
    organizerField: "meetOrganizer",
  },
  integracao: {
    urlField: "integrationCallUrl", eventField: "integrationMeetEventId", schedField: "integrationScheduledAt",
    dedupField: "integrationSummaryFor", stampField: "integrationSummaryAt", ai: "summarizeIntegration",
    organizerField: "integrationMeetOrganizer",
  },
};

// A PRESENÇA que viaja no texto (10/12). O resumo diz em `compareceu` se o lead
// participou da conversa, e o placar daqui lê o campo (metrics-core.js
// `callWitness`). O CRM novo recebe o resumo como TEXTO: o Espelho monta a
// linha "Temperatura: frio — <porquê>" e não conhece campo novo. Por isso,
// quando o lead não compareceu, o porquê da temperatura começa com esta frase
// fixa: é por ela que o CRM novo separa a sala vazia do cliente que veio e não
// se interessou (crm.calls.no_show). Mudar a frase aqui exige mudar lá.
export const NO_SHOW_MARK = "Não compareceu";
export function markAttendance(summary) {
  if (!summary || typeof summary !== "object") return summary;
  const why = String(summary.temperaturaPorque || "").trim();
  const marked = why.toLowerCase().startsWith(NO_SHOW_MARK.toLowerCase());
  if (summary.compareceu === false && !marked) return { ...summary, temperaturaPorque: why ? `${NO_SHOW_MARK}. ${why}` : `${NO_SHOW_MARK}.` };
  // a frase é reservada: no lead que compareceu ela não pode abrir o porquê
  if (summary.compareceu === true && marked) return { ...summary, temperaturaPorque: `Compareceu. ${why}` };
  return summary;
}

// Texto da timeline (plain, multiline, sem travessão — regra do Leo).
export function formatSummaryText(s) {
  const lines = [
    `Resumo da call (IA) · temperatura: ${s.temperatura}${s.temperaturaPorque ? ` (${s.temperaturaPorque})` : ""}`,
    "",
    s.resumo,
  ];
  if (s.dores?.length) lines.push("", "Dores confirmadas:", ...s.dores.map((d) => `• ${d}`));
  if (s.objecoes?.length) {
    lines.push("", "Objeções:");
    for (const o of s.objecoes) lines.push(`• ${o.objecao} ${o.resolvida ? "(tratada)" : "(EM ABERTO)"}: ${o.comoFoiTratada}`);
  }
  if (s.compromissos?.length) lines.push("", "Combinados:", ...s.compromissos.map((c) => `• ${c}`));
  if (s.followup?.nota) lines.push("", `Follow-up sugerido: ${s.followup.nota}`);
  if (s.followup?.whatsapp) lines.push("", `WhatsApp sugerido: "${s.followup.whatsapp}"`);
  return lines.join("\n");
}

// Texto da timeline da call de INTEGRAÇÃO (onboarding).
export function formatIntegrationText(s) {
  const lines = [
    `Resumo da integração (IA) · cliente ${s.sentimento}${s.sentimentoPorque ? ` (${s.sentimentoPorque})` : ""}`,
    "",
    s.resumo,
  ];
  if (s.configurado?.length) lines.push("", "Configurado:", ...s.configurado.map((c) => `• ${c}`));
  if (s.pendencias?.length) {
    lines.push("", "Pendências:");
    for (const p of s.pendencias) lines.push(`• ${p.item} (${p.responsavel})`);
  }
  if (s.proximosPassos?.length) lines.push("", "Próximos passos:", ...s.proximosPassos.map((p) => `• ${p}`));
  if (s.followup?.nota) lines.push("", `Acompanhamento: ${s.followup.nota}`);
  if (s.followup?.whatsapp) lines.push("", `WhatsApp sugerido: "${s.followup.whatsapp}"`);
  return lines.join("\n");
}

export function makeCallSummarizer({ repo, google, googleUser = null, anthropic, log = console }) {
  // Token certo pra ler a transcrição: a conta de quem ORGANIZOU o Meet
  // (lead.meetOrganizer, transição @leverads) — só o organizador enxerga a
  // gravação. Call antiga (sem organizador) segue na conta do time, então a
  // transição não perde nenhum resumo pendente. Devolve null sem conta apta.
  async function googleFor(lead, cfg) {
    const org = lead?.[cfg.organizerField] || "";
    if (org && googleUser && (await googleUser.connectedFor(org).catch(() => false))) return google.forUser(googleUser, org);
    return (await google.connected()) ? google : null;
  }

  // Resume a última call do lead. Devolve { ok, reason?, summary? } — reasons
  // são estáveis pro drawer traduzir: not_configured, not_connected, no_meet,
  // transcript_not_ready, already_done.
  async function summarizeLead(leadId, { force = false, kind = "call" } = {}) {
    if (!anthropic.configured()) return { ok: false, reason: "not_configured" };
    const cfg = MEET_KINDS[kind] || MEET_KINDS.call;
    const lead = await repo.get("leads", leadId);
    if (!lead) return { ok: false, reason: "not_found" };
    const g = await googleFor(lead, cfg);
    if (!g) return { ok: false, reason: "not_connected" };
    const code = (String(lead[cfg.urlField] || "").match(/meet\.google\.com\/([a-z0-9-]+)/i) || [])[1];
    if (!code) return { ok: false, reason: "no_meet" };
    if (!force && lead[cfg.dedupField] && lead[cfg.dedupField] === lead[cfg.eventField]) {
      return { ok: false, reason: "already_done" };
    }

    // Meet API primeiro, Doc do Drive do organizador depois, com os motivos de
    // falha de sempre (meeting-transcripts.js, a mesma busca do agente Cases).
    const got = await fetchRoomTranscript(g, { code, eventId: lead[cfg.eventField], leadName: lead.name, since: lead[cfg.schedField] }, { log, ctx: { lead: leadId, kind } });
    if (!got.ok) return got;
    const t = got.t;
    // A transcrição inteira fica guardada pro agente Cases: a Meet API só
    // entrega por um tempo e buscar de novo é lento. Falhar aqui não segura o
    // resumo.
    await keepTranscript(repo, { code, kind, leadId: lead.id, saas: lead.saas || "", eventId: lead[cfg.eventField] || "", t, by: "resumo" })
      .catch((err) => log.warn?.({ lead: lead.id, kind, err: err.message }, "transcrição da call não foi guardada (o resumo segue)"));

    const product = lead.saas ? await repo.get("products", lead.saas) : null;
    const brt = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const { summary: raw } = await anthropic[cfg.ai]({
      transcript: t.text,
      lead: { name: lead.name, company: lead.company, niche: lead.niche, stage: lead.stage },
      productName: product?.name || "LeverAds",
      callDate: t.startTime ? brt(t.startTime) : "",
      today: brt(new Date()),
    });
    const summary = kind === "integracao" ? raw : markAttendance(raw);

    await logActivity(repo, {
      saas: lead.saas || "",
      lead: lead.id,
      type: "system",
      text: kind === "integracao" ? formatIntegrationText(summary) : formatSummaryText(summary),
      meta: {
        event: "call_summary",
        kind, // "call" (venda) | "integracao" (onboarding) — o card e a análise de pitch se orientam por isso
        // O vídeo da call, quando já está pronto; senão o Doc da transcrição (ou
        // nada), e refreshRecordings troca pelo vídeo quando ele aparecer.
        recordingUrl: t.recordingUrl || "",
        transcriptUrl: t.transcriptUrl || "",
        meetEventId: lead[cfg.eventField] || "",
        temperatura: summary.temperatura || summary.sentimento || "",
        summary,
      },
      author: "cockpit",
      at: t.endTime || undefined,
    });

    // Compromissos que ficaram com o CLIENTE viram tarefa com prazo (e o chip
    // "aguardando cliente" no card). Só na integração: na call de venda a
    // pendência do lead é objeção, não combinado de entrega. Best-effort.
    if (kind === "integracao") {
      try {
        const customer = lead.customerId ? await repo.get("customers", lead.customerId).catch(() => null) : null;
        await syncClientPending(repo, lead, summary, { source: "call", customer });
      } catch { /* fail-open: o resumo já está gravado */ }
    }

    // Follow-up/acompanhamento sugerido entra como próximo toque do GPS (só em
    // lead aberto e com horário no futuro; "quando" vem em hora de Brasília).
    const patch = { [cfg.dedupField]: lead[cfg.eventField] || code, [cfg.stampField]: new Date().toISOString() };
    const q = summary.followup?.quando || "";
    if (q && !CLOSED_STAGE.test(String(lead.stage || ""))) {
      const at = new Date(/[Zz]|[+-]\d{2}:\d{2}$/.test(q) ? q : `${q.length === 16 ? `${q}:00` : q}-03:00`);
      if (Number.isFinite(at.getTime()) && at.getTime() > Date.now()) {
        // COMPROMISSO MARCADO MANDA: com call/integração já agendada, a sugestão
        // da IA não muda o HORÁRIO do GPS (o card mostraria uma hora que não é a
        // do compromisso e o time lê errado). A NOTA dela entra do mesmo jeito,
        // que é onde está o valor ("confirmar o pagamento antes da reunião").
        const product = lead.saas ? await repo.get("products", lead.saas).catch(() => null) : null;
        const booked = appointmentAt(product, lead);
        if (kindOf(product, lead.stage) === "followup") {
          // Follow-up é por DIA, sem horário (followup-contacts.js): sem dia
          // ainda por vir, o DIA sugerido vira o do próximo contato.
          if (!booked) {
            patch.followupAt = followupDayOf(at.toISOString());
            patch.nextActionAt = dayStartIso(patch.followupAt);
          }
        } else {
          patch.nextActionAt = booked || at.toISOString();
        }
        if (summary.followup.nota) patch.nextActionNote = summary.followup.nota;
      }
    }
    await repo.update("leads", lead.id, patch);
    return { ok: true, kind, summary, recordingUrl: t.recordingUrl || "" };
  }

  // Um passe do poller: TODAS as calls (venda + integração) cujo horário já
  // passou (folga de 50 min pra acontecer) e que ainda não foram resumidas.
  async function tick() {
    // Sem gate na conta do time: com a transição @leverads, a call pode ter
    // sido organizada pela conta do responsável — summarizeLead resolve o
    // token por lead e devolve not_connected quando nenhuma conta serve.
    if (!anthropic.configured()) return { scanned: 0, summarized: 0 };
    const now = Date.now();
    const jobs = [];
    for (const l of await repo.list("leads")) {
      for (const kind of Object.keys(MEET_KINDS)) {
        const cfg = MEET_KINDS[kind];
        if (!String(l[cfg.urlField] || "").includes("meet.google.com")) continue;
        if (l[cfg.dedupField] && l[cfg.dedupField] === l[cfg.eventField]) continue;
        const at = l[cfg.schedField] ? new Date(l[cfg.schedField]).getTime() : NaN;
        if (!Number.isFinite(at)) continue;
        if (at + 50 * 60_000 < now && at > now - 7 * 86_400_000) jobs.push({ id: l.id, kind }); // terminou há pouco, até 7 dias
      }
    }
    let done = 0;
    for (const j of jobs) {
      try {
        const r = await summarizeLead(j.id, { kind: j.kind });
        if (r.ok) { done++; log.info?.({ lead: j.id, kind: j.kind }, "call resumida"); }
      } catch (err) {
        log.warn?.({ lead: j.id, kind: j.kind, err: err.message }, "resumo de call falhou (re-tenta no próximo ciclo)");
      }
    }
    return { scanned: jobs.length, summarized: done };
  }

  // O VÍDEO da call fica pronto depois da transcrição: o resumo nasce com o link
  // do Doc (ou sem link) e o card mostrava "gravação" abrindo só o texto (Leo,
  // 03/12/2026). Este passe volta nos resumos recentes que ainda não apontam
  // para um vídeo e troca o link quando o Google termina de processar. O Doc
  // que estava no lugar vai para `transcriptUrl`.
  const isVideoLink = (url) => /^https:\/\/drive\.google\.com\/file\//.test(String(url || ""));
  // Quando cada resumo foi conferido pela última vez (em memória): sem vídeo
  // (call não gravada, conta desconectada), a busca se repete só a cada meia
  // hora, e não a cada passe do poller.
  const recordingChecks = new Map();
  const RECHECK_MS = 30 * 60_000;

  // Contas que podem enxergar o evento da call: a de quem organizou (se ainda
  // conectada) e a do time, nessa ordem.
  async function googlesFor(lead, cfg) {
    const list = [];
    const org = lead?.[cfg.organizerField] || "";
    if (org && googleUser && (await googleUser.connectedFor(org).catch(() => false))) list.push(google.forUser(googleUser, org));
    if (await google.connected().catch(() => false)) list.push(google);
    return list;
  }

  // Um resumo (activity call_summary): devolve { found, url } e, fora do
  // ensaio, grava o link do vídeo. `silent`: trocar um link não precisa
  // recarregar o cockpit de quem está com a tela aberta.
  async function refreshRecording(activity, { dryRun = false } = {}) {
    const meta = activity?.meta || {};
    if (meta.event !== "call_summary" || !meta.meetEventId || isVideoLink(meta.recordingUrl)) return { found: false, reason: "skip" };
    const lead = activity.lead ? await repo.get("leads", activity.lead) : null;
    if (!lead) return { found: false, reason: "no_lead" };
    const cfg = MEET_KINDS[meta.kind] || MEET_KINDS.call;
    // A sala só serve de pista se a call do resumo ainda é a call atual do lead.
    const code = lead[cfg.eventField] === meta.meetEventId ? meetCode(lead[cfg.urlField]) : "";
    const clients = await googlesFor(lead, cfg);
    if (!clients.length) return { found: false, reason: "not_connected" };
    let url = "";
    for (const g of clients) {
      if (typeof g.findRecording !== "function") continue;
      url = await g.findRecording({ eventId: meta.meetEventId, code }).catch(() => "");
      if (url) break;
    }
    if (!isVideoLink(url)) return { found: false, reason: "no_video" };
    if (dryRun) return { found: true, url };
    // Relê antes de gravar: o `meta` da listagem pode estar velho.
    const fresh = await repo.get("activities", activity.id);
    if (!fresh?.meta || isVideoLink(fresh.meta.recordingUrl)) return { found: false, reason: "skip" };
    const before = String(fresh.meta.recordingUrl || "");
    await repo.update("activities", activity.id, {
      meta: { ...fresh.meta, recordingUrl: url, ...(!fresh.meta.transcriptUrl && before ? { transcriptUrl: before } : {}) },
    }, { silent: true });
    return { found: true, url };
  }

  // Um passe: os resumos dos últimos `sinceDays` dias ainda sem vídeo, no
  // máximo `limit` buscas no Google por vez.
  async function refreshRecordings({ sinceDays = 3, limit = 40, now = Date.now() } = {}) {
    const since = new Date(now - sinceDays * 86_400_000).toISOString();
    const pending = (await repo.listWhere("activities", { type: "system", at: { gte: since } }, { fields: ["lead", "meta", "at"] }))
      .filter((a) => a.meta?.event === "call_summary" && a.meta.meetEventId && !isVideoLink(a.meta.recordingUrl));
    for (const [id, at] of recordingChecks) if (now - at > sinceDays * 86_400_000) recordingChecks.delete(id);
    let checked = 0;
    let found = 0;
    for (const a of pending) {
      if (checked >= limit) break;
      if (now - (recordingChecks.get(a.id) ?? -Infinity) < RECHECK_MS) continue;
      recordingChecks.set(a.id, now);
      checked++;
      try {
        const r = await refreshRecording(a);
        if (r.found) { found++; recordingChecks.delete(a.id); log.info?.({ lead: a.lead, kind: a.meta.kind || "call" }, "gravação da call encontrada"); }
      } catch (err) {
        log.warn?.({ lead: a.lead, err: err.message }, "busca da gravação da call falhou (re-tenta depois)");
      }
    }
    return { pending: pending.length, checked, found };
  }

  return { summarizeLead, tick, refreshRecording, refreshRecordings };
}

// Poller de produção: a cada 10 min, single-flight, mesmo padrão do
// startMarketingAutoSync. Silencioso quando IA/Google não estão configurados.
export function startCallSummaries(repo, { google, googleUser = null, anthropic, intervalMs = 600_000, log = console } = {}) {
  const worker = makeCallSummarizer({ repo, google, googleUser, anthropic, log });
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await worker.tick();
      // Depois dos resumos: o vídeo das calls recentes que ainda só têm o Doc.
      await worker.refreshRecordings();
    }
    catch (err) { log.warn?.({ err: err.message }, "poller de resumos falhou"); }
    finally { running = false; }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  setTimeout(run, 15_000).unref?.(); // primeiro passe pouco depois do boot
  return { stop: () => clearInterval(timer), run };
}
