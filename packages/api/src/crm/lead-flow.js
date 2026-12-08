// Núcleo do processo comercial: timeline (activities) + movimento de estágio.
// TODA mudança de estágio de lead passa por applyStageMove (PATCH genérico e
// aceite de proposta) — é o que garante histórico consistente (activity `stage`),
// motivo de perda preenchido e o "GPS" (nextActionAt) re-agendado pela cadência
// do estágio. TODO toque registrado (activities TOUCH) re-agenda o próximo passo
// sozinho via onActivityCreated.

import { randomUUID } from "node:crypto";
import { kindOf, cadenceOf, firstStage, stageByKind, isNoShowStage, isWonLead, LOSS_KINDS, TOUCH_TYPES } from "./stages.js";
import { NOMES_DIAS as CADENCIA_DIAS, ETAPA_DIA_1 } from "./cadencia-stages.js";
import { removePlanHistory } from "../billing/plan-history.js";
import { cancelLeadOnboardings } from "../customers/onboardings.js";
import { followupDayOf, todayBrt, dayStartIso, followupStepOf, firstFollowupDay, nextFollowupDay, FOLLOWUP_STEPS } from "../shared/followup-contacts.js";
import { loadFollowupContacts } from "./followup-config.js";
import { SDR_BOT_AUTHOR, SDR_BOT_USER } from "../shared/sdr-bot-user.js";
import { teamHoursOf, teamWindow } from "../sdr/sdr-team.js";

const HOUR = 3_600_000;
const DAY = 86_400_000;

// O funil trabalha de segunda a sexta: agendamento do GPS que cair em sáb/dom
// rola pra segunda às 08:00 no fuso do negócio (America/Sao_Paulo, UTC-3 fixo,
// mesma convenção do marketing). Dia útil passa intacto.
const BRT = 3 * HOUR;
export function rollToBusinessDay(date) {
  const d = new Date(date);
  const clock = new Date(d.getTime() - BRT); // campos UTC = relógio de Brasília
  const dow = clock.getUTCDay();
  if (dow !== 0 && dow !== 6) return d;
  clock.setUTCDate(clock.getUTCDate() + (dow === 6 ? 2 : 1));
  clock.setUTCHours(8, 0, 0, 0); // "primeiros horários de segunda"
  return new Date(clock.getTime() + BRT);
}

// Dono automático de um lead novo sem responsável: o ÚNICO usuário com papel
// "sdr" do produto vira o dono (owner) — todo card entra com um SDR responsável.
// Com 2+ SDRs, só com a distribuição ligada no produto
// (`product.leadDistribution = "round_robin"`, Lever CRM Fase 2): a vez passa
// pelos SDRs presentes em ordem, pulando quem está ausente (`awayUntil` no
// futuro) ou inativo; a última escolha fica em app_config/lead_rr_<saas>. Sem
// a opção, ninguém é escolhido (o time decide na mão). Espelha o
// auto-integrador do applyStageMove.
export async function autoLeadOwner(repo, saas, { now = Date.now() } = {}) {
  try {
    const users = await repo.list("users");
    const sdrs = users.filter((u) => Array.isArray(u.roles) && u.roles.includes("sdr") && (!u.saas || u.saas === saas));
    if (sdrs.length === 1) return sdrs[0].id;
    const product = saas ? await repo.get("products", saas) : null;
    if (product?.leadDistribution !== "round_robin") return null;
    return await nextInRotation(repo, saas, sdrs, now);
  } catch { return null; }
}

async function nextInRotation(repo, saas, sdrs, now) {
  const present = sdrs
    .filter((u) => u.active !== false && !(Date.parse(u.awayUntil || "") > now))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (!present.length) return null;
  const key = `lead_rr_${saas}`;
  const state = await repo.get("app_config", key);
  const i = present.findIndex((u) => u.id === state?.last);
  const pick = present[(i + 1) % present.length];
  const at = new Date(now).toISOString();
  if (state) await repo.update("app_config", key, { last: pick.id, at }, { silent: true });
  else await repo.create("app_config", { id: key, last: pick.id, at });
  return pick.id;
}

// SDR DE QUEM AGENDOU (Leo, 07/12/2026): quem leva o card pra etapa de call
// vira o SDR (owner) dele. O robô (autor "sdr-bot") entra como a pessoa "Robô
// SDR" (shared/sdr-bot-user.js), e só se o usuário dele existe: sem ele o owner
// apontaria pra ninguém. Gente só com o papel de SDR no produto do lead, a
// mesma régua do autoLeadOwner: closer que marca a própria call não vira SDR.
// Devolve "" quando ninguém assume (autor "api"/"system", closer, admin).
export async function schedulerSdr(repo, { author = "", saas = "" } = {}) {
  try {
    if (author === SDR_BOT_AUTHOR) return (await repo.get("users", SDR_BOT_USER)) ? SDR_BOT_USER : "";
    if (!author || author === SDR_BOT_USER) return "";
    const user = await repo.get("users", author);
    const isSdr = Array.isArray(user?.roles) && user.roles.includes("sdr") && (!user.saas || user.saas === saas);
    return isSdr ? user.id : "";
  } catch { return ""; }
}

export async function logActivity(repo, { saas = "", lead = "", type = "note", text = "", meta = {}, author = "system", at } = {}) {
  const now = new Date().toISOString();
  return repo.create("activities", {
    id: "ac_" + randomUUID(),
    saas, lead, type, text, meta, author,
    at: at || now,
    createdAt: now,
  });
}

// Próximo toque de um lead que ACABOU de entrar num estágio (create ou move):
// firstTouchHours (SLA de 1º contato) vence; senão retryDays; senão sem prazo.
// Fim de semana rola pra segunda (cadastro de sábado é prioridade de segunda cedo;
// a Nutrição usa firstTouchHours: 168 = 7 dias e cai sempre em dia útil).
export function initialNextActionAt(product, stage, now = new Date()) {
  const cad = cadenceOf(product, stage || firstStage(product));
  const ms = cad.firstTouchHours ? cad.firstTouchHours * HOUR : cad.retryDays ? cad.retryDays * DAY : 0;
  return ms ? rollToBusinessDay(new Date(now.getTime() + ms)).toISOString() : "";
}

// `callAt`/`integrationAt` são hora de Brasília SEM fuso ("YYYY-MM-DDTHH:MM"),
// do jeito que o <input type="datetime-local"> entrega. Vira ISO UTC.
export function brtToIso(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  const withZone = /[Zz]|[+-]\d{2}:\d{2}$/.test(v) ? v : `${v.length === 16 ? `${v}:00` : v}-03:00`;
  const d = new Date(withZone);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
}

// COMPROMISSO MARCADO MANDA NO GPS. O lead tem hora combinada com o cliente
// (call de venda ou reunião de integração), e o "próximo passo" tem que ser ela:
// mostrar outro horário no card faz o time ler a hora errada do compromisso.
//
// Só vale pro compromisso DA ETAPA (call na etapa de call, follow-up marcado na
// etapa de follow-up, integração na entrega) e só se ainda está no futuro —
// compromisso que já passou não é próximo passo, aí o toque volta a sair da
// cadência ou do resumo da call.
//
// O follow-up entrou aqui em 25/08/2026: sem ele, esta função devolvia "" na
// etapa de follow-up e o resumo por IA (call-summaries.js) sobrescrevia o GPS
// com o horário SUGERIDO por cima do horário que o closer tinha marcado. Os
// dois divergiam e a agenda desenhava DUAS pílulas de follow-up pro mesmo lead
// (caso Wanderley/Rood/Yuri, 25/08). Compromisso marcado manda, follow-up
// também é compromisso marcado.
//
// Follow-up é só DIA (05/10/2026): o compromisso vale o dia inteiro, então
// conta enquanto o dia não passou, e o GPS fica em 00:00 de Brasília dele.
export function appointmentAt(product, lead, stage = lead?.stage, now = new Date()) {
  const kind = kindOf(product, stage);
  if (kind === "followup") {
    return appointmentAhead("followupAt", lead?.followupAt, now) ? dayStartIso(lead.followupAt) : "";
  }
  const raw = kind === "call" ? lead?.callAt
    : (kind === "integracao" || kind === "posvenda") ? lead?.integrationAt
      : "";
  const iso = brtToIso(raw);
  return iso && new Date(iso).getTime() > now.getTime() ? iso : "";
}

// Compromisso ainda por vir? Call/integração pelo instante; follow-up (só dia)
// enquanto o dia não passou no relógio de Brasília.
export function appointmentAhead(field, value, now = new Date()) {
  if (field === "followupAt") {
    const day = followupDayOf(value);
    return !!day && day >= todayBrt(now);
  }
  const iso = brtToIso(value);
  return !!iso && new Date(iso).getTime() > now.getTime();
}

// UM COMPROMISSO MARCADO POR VEZ (Leo, 26/08). Call e follow-up são passos
// DIFERENTES do mesmo lead: quando os dois ficam marcados no futuro, o card
// aparece duas vezes na agenda, em horas diferentes, e ninguém sabe qual vale —
// "não pode ter uma call marcada e um follow-up junto marcado, futuro".
//
// A regra é sempre "a intenção NOVA manda": marcou follow-up, a call futura que
// nunca aconteceu sai; marcou call, o follow-up futuro sai. Compromisso que já
// PASSOU nunca é tocado: call feita é história do card (é o que desenha o "✓
// call feita" na agenda e alimenta o placar), e apagá-la seria perder o fato.
//
// Devolve só o que precisa ser limpo — o chamador mescla no patch.
export function clearRivalAppointment(lead, patch = {}, kind, now = new Date()) {
  const valueOf = (field) => (patch[field] != null ? patch[field] : lead?.[field]);
  const ahead = (field) => appointmentAhead(field, valueOf(field), now);
  // Campo que o próprio patch está escrevendo não é "rival": é a intenção nova.
  if (kind === "followup" && patch.callAt == null && ahead("callAt")) return { callAt: "" };
  if (kind === "call" && patch.followupAt == null && ahead("followupAt")) return { followupAt: "" };
  return {};
}

// Kinds da "região de venda" do funil: estar neles (ou ter vindo deles) é o que
// separa mover um card de DESFAZER um fechamento no applyStageMove.
const SOLD_KINDS = new Set(["ganho", "integracao", "posvenda"]);

// DESFAZE o fechamento de um lead puxado de volta pro funil aberto: o cliente
// que NASCEU deste fechamento (link bidirecional customer.leadId, criado pelo
// convertWonLead) sai da base junto com a assinatura e as faturas automáticas —
// senão o card volta pro funil mas a venda continua contando em Clientes/MRR.
// Billing REAL trava a remoção: assinatura com preapproval do Mercado Pago ou
// fatura com pagamento do MP não são apagadas daqui (o dinheiro existiu; fica
// pro Financeiro resolver na mão) — nesse caso só o vínculo do lead é limpo.
export async function revertWonLead(repo, lead, { author = "system" } = {}) {
  const customers = await repo.list("customers").catch(() => []);
  const customer = customers.find((c) => c.id === lead.customerId)
    || customers.find((c) => c.leadId === lead.id) || null;
  let removed = false;
  if (customer && customer.leadId === lead.id) {
    const subs = (await repo.list("subscriptions")).filter((s) => s.customer === customer.id);
    const invoices = (await repo.list("invoices")).filter((i) =>
      i.customer === customer.id || subs.some((s) => s.id === i.subscription));
    const realBilling = subs.some((s) => s.mpPreapprovalId) || invoices.some((i) => i.mpPaymentId);
    if (!realBilling) {
      for (const i of invoices) await repo.remove("invoices", i.id);
      for (const s of subs) await repo.remove("subscriptions", s.id);
      // UniqueKids: a jornada nasce em lote no fechamento — só some o que ainda
      // não foi usado (consulta sem data nem registro; manual sem conteúdo).
      for (const c of (await repo.list("consultations").catch(() => []))) {
        if (c.customerId === customer.id && !c.at && !c.meetUrl && !c.summary && !c.transcriptUrl) {
          await repo.remove("consultations", c.id);
        }
      }
      for (const m of (await repo.list("deliverables").catch(() => []))) {
        const untouched = (m.status || "building") === "building"
          && !(m.sections || []).some((s) => String(s?.content || "").trim());
        if (m.customerId === customer.id && untouched) await repo.remove("deliverables", m.id);
      }
      await repo.remove("customers", customer.id);
      await removePlanHistory(repo, customer.id);
      removed = true;
    }
  }
  // A integração que nasceu desta venda e ainda não começou sai junto.
  try { await cancelLeadOnboardings(repo, lead); } catch { /* best-effort */ }
  try {
    await logActivity(repo, {
      saas: lead.saas || "", lead: lead.id, type: "system", author,
      meta: { event: "won_reverted", ...(customer ? { customerId: customer.id } : {}), customerRemoved: removed },
    });
  } catch { /* timeline é best-effort */ }
  return { customerId: customer?.id || "", removed };
}

// Calcula os campos derivados de um movimento de estágio e loga a activity
// `stage` (o histórico real do funil). Retorna o patch a MESCLAR no PATCH do
// cliente — campos explícitos do cliente sempre vencem (stageSince do optimistic
// move, lostReason do modal de perda, nextActionAt manual).
// Pré-condição do chamador: lead.stage !== toStage.
export async function applyStageMove(repo, { lead, toStage, patch = {}, author = "api", now = new Date() }) {
  const product = lead.saas ? await repo.get("products", lead.saas) : null;
  const kind = kindOf(product, toStage);
  // Etapa de call EXIGE horário. Card em etapa de call sem hora não aparece na
  // Agenda, não gera Meet, não ocupa slot do closer e não conta como call
  // agendada em lugar nenhum — vira um fantasma que só aparece no kanban.
  // A trava mora aqui porque TODA mudança de etapa passa por applyStageMove:
  // tela, MCP, API externa e aceite de proposta.
  if (kind === "call") {
    const at = patch.callAt != null ? patch.callAt : lead.callAt;
    if (!String(at || "").trim()) {
      const err = new Error(`A etapa "${toStage}" exige data e hora da call — mande callAt junto da mudança de etapa.`);
      err.statusCode = 422;
      err.code = "CALL_SEM_HORARIO";
      throw err;
    }
  }
  const out = {
    stageSince: patch.stageSince != null ? patch.stageSince : now.toISOString(),
    stageAttempts: 0, // contador de toques é POR estágio
  };
  let lostReason = "";
  if (kind && LOSS_KINDS.has(kind)) {
    // Perda estruturada: motivo do patch > motivo já gravado > "nao_informado"
    // (soft — API/MCP/espelho nunca tomam 422; o relatório expõe o buraco).
    lostReason = patch.lostReason || lead.lostReason || "nao_informado";
    out.lostReason = lostReason;
    out.nextActionAt = ""; // terminal sai da fila do GPS
    out.nextActionNote = "";
    // Lead descartado ENCERRA a conversa de WhatsApp junto (sai da lista viva
    // do inbox); mensagem nova do lead reabre sozinha (recordMessage).
    try {
      const { findThreadByPhone } = await import("../whatsapp/wa-store.js");
      const t = lead.phone ? await findThreadByPhone(repo, lead.phone) : null;
      if (t && (t.status || "open") !== "closed") {
        await repo.update("wa_threads", t.id, { status: "closed", closedAt: now.toISOString(), closedBy: author, closeReason: `lead ${kind}` });
      }
    } catch { /* conversa não trava o movimento do card */ }
  } else {
    // Revival (saiu de perdido/ganho pra estágio ativo) limpa a perda antiga,
    // a menos que o cliente mande outra no mesmo PATCH.
    if (patch.lostReason == null && lead.lostReason) { out.lostReason = ""; out.lostNote = ""; }
    // Card puxado de VOLTA da região de venda (Ganho/Integração/pós-venda) pra
    // uma etapa aberta do funil: o fechamento é desfeito. A venda é FATO do
    // lead (customerId/wonAt) e sobreviveria ao movimento — sem limpar, o card
    // volta pro Follow-up mas segue contando no Ganho do mês, e o cliente
    // criado na conversão fica vivo em Clientes/MRR. Perda NÃO desfaz (cai no
    // ramo de cima): churn depois de vender é outra história.
    const fromKind = kindOf(product, lead.stage);
    const extraDeal = lead.dealType && lead.dealType !== "nova_venda";
    if (SOLD_KINDS.has(fromKind) && !SOLD_KINDS.has(kind) && extraDeal) {
      // Upsell/renovação/reativação pertence ao cliente que já existe: voltar
      // o card desfaz só o QUANDO, nunca o vínculo nem o cliente.
      out.wonAt = "";
    } else if (SOLD_KINDS.has(fromKind) && !SOLD_KINDS.has(kind) && (lead.customerId || lead.wonAt)) {
      out.customerId = "";
      out.wonAt = "";
      try { await revertWonLead(repo, lead, { author }); } catch { /* nunca trava o movimento */ }
    }
    // Card entrando em follow-up com uma call ainda no FUTURO: essa call não
    // vai acontecer (o closer já decidiu que o próximo passo é o follow-up), e
    // deixá-la marcada é o que fazia o mesmo lead ocupar duas horas na agenda.
    // Vale nos dois sentidos — ver clearRivalAppointment.
    Object.assign(out, clearRivalAppointment(lead, patch, kind, now));
    // Card saindo da região de venda (Ganho/Integração/pós-venda) pra uma
    // etapa aberta com a integração ainda no FUTURO: essa reunião não vai
    // acontecer (foi marcada errado ou a venda caiu), e deixá-la gravada era o
    // que mantinha o lead na Agenda do integrador depois do card ter mudado de
    // coluna (caso Morales, 16/10/2026). Integração que JÁ aconteceu fica: é
    // história. O PATCH limpa o Meet e o espelho pessoal ao ver o campo vazio.
    if (!SOLD_KINDS.has(kind) && patch.integrationAt == null
      && appointmentAhead("integrationAt", lead?.integrationAt, now)) {
      out.integrationAt = "";
      out.integrationConfirmed = false;
    }
    // Card que VOLTA pro Novo lead (pessoa puxando de volta) num funil com as
    // colunas de dia recomeça a cadência de 7 dias do zero. Sem isso o relógio,
    // que conta do cadastro, mandaria um card antigo direto pra Qualificando na
    // passada seguinte (cadencia-runner.js).
    if (toStage === ETAPA_DIA_1 && (product?.funnel || []).some((f) => CADENCIA_DIAS.includes(f?.stage))) {
      out.cadenciaDesde = now.toISOString();
    }
    // Follow-up em 4 contatos: entrar na etapa recomeça a sequência no
    // Contato 1, marcado num DIA (o que veio no patch, ou hoje + o prazo do
    // Contato 1). Sem horário: não ocupa agenda de ninguém.
    if (kind === "followup") {
      out.followupStep = 0;
      let day = followupDayOf(patch.followupAt);
      if (!day) {
        let contacts = null;
        try { contacts = await loadFollowupContacts(repo); } catch { /* padrão do código */ }
        day = firstFollowupDay(contacts, now);
      }
      out.followupAt = day;
      if (patch.nextActionAt == null) out.nextActionAt = dayStartIso(day);
    } else if (kind === "ganho") {
      out.nextActionAt = "";
      out.nextActionNote = "";
    } else if (patch.nextActionAt == null) {
      // Compromisso da etapa (call/integração já marcada) vence a cadência: o
      // próximo passo é a hora combinada com o cliente, não um prazo genérico.
      const merged = { ...lead, ...patch };
      out.nextActionAt = appointmentAt(product, merged, toStage, now)
        || initialNextActionAt(product, toStage, now);
    }
    // Entrega e pós-venda: card entrando em integração/CS/ganho sem integrador
    // definido, o ÚNICO usuário com papel integrator do produto assume sozinho
    // ("a integração é responsabilidade do Eryk"). O closer da venda fica
    // intacto no campo dele. Com 0 ou 2+ integradores, ninguém chuta.
    if (["integracao", "posvenda", "ganho"].includes(kind) && !lead.integrator && patch.integrator == null) {
      try {
        const users = await repo.list("users");
        const integrators = users.filter((u) =>
          Array.isArray(u.roles) && u.roles.includes("integrator") && (!u.saas || u.saas === lead.saas));
        if (integrators.length === 1) out.integrator = integrators[0].id;
      } catch { /* atribuição é conveniência: nunca bloqueia o movimento */ }
    }
  }
  // Entrou na etapa de call: o SDR passa a ser quem agendou (schedulerSdr).
  // `owner` explícito no PATCH vence: é como o CRM novo manda o SDR escolhido
  // no "Agendar call", já que a chave dele chega aqui com autor "api".
  // Remarcar na mesma etapa não passa por aqui, então não troca o SDR.
  if (kind === "call" && patch.owner === undefined) {
    let sdr = await schedulerSdr(repo, { author, saas: lead.saas || "" });
    // Nos 7 dias úteis da SDR dona do lead (sdr-team.js), a call que o robô
    // marca fica no nome DELA (Leo, 07/12/2026: "7 dias úteis dela"; R-130).
    const teamHours = teamHoursOf(product?.sdrBot?.teamHours);
    if (sdr === SDR_BOT_USER && teamHours) {
      const win = teamWindow(lead, new Date(now).getTime(), { teamHours, teamWindowDays: Number(product?.sdrBot?.teamWindowDays) || 7 });
      const dona = win?.by ? await repo.get("users", win.by).catch(() => null) : null;
      if (Array.isArray(dona?.roles) && dona.roles.includes("sdr") && (!dona.saas || dona.saas === lead.saas)) sdr = dona.id;
    }
    if (sdr && sdr !== lead.owner) out.owner = sdr;
  }
  try {
    await logActivity(repo, {
      saas: lead.saas || "",
      lead: lead.id,
      type: "stage",
      meta: {
        from: lead.stage || firstStage(product),
        to: toStage,
        ...(lostReason ? { lostReason } : {}),
      },
      author,
      at: out.stageSince,
    });
  } catch { /* histórico é best-effort: nunca bloqueia o movimento */ }
  return out;
}

// Hook do POST genérico de activities: toque (whatsapp/call/email/meeting)
// atualiza as denormalizações do lead (últ. contato, tentativas no estágio) e
// re-agenda o próximo passo pela cadência do estágio atual — registrou o toque,
// o GPS já marca o próximo. `meta.nextActionAt` vence a cadência quando a
// pessoa escolhe uma data manual, sem impedir que o 1º contato promova o lead
// de Novo para Qualificando. Nota só atualiza o "últ. contato".
// `meta.reschedule === false` registra sem mexer na agenda (ex.: backfill).
export async function onActivityCreated(repo, activity) {
  if (!activity || !activity.lead) return null;
  const isTouch = TOUCH_TYPES.has(activity.type);
  if (!isTouch && activity.type !== "note") return null; // stage/system não são toque
  const lead = await repo.get("leads", activity.lead);
  if (!lead) return null;
  const patch = {
    lastActivityAt: activity.at || new Date().toISOString(),
    lastActivityType: activity.type,
  };
  if (isTouch && activity.meta?.reschedule !== false) {
    const manualNextRaw = String(activity.meta?.nextActionAt || "").trim();
    const manualNextMs = manualNextRaw ? new Date(manualNextRaw).getTime() : NaN;
    const manualNextAt = Number.isFinite(manualNextMs) ? new Date(manualNextMs).toISOString() : "";
    patch.stageAttempts = (Number(lead.stageAttempts) || 0) + 1;
    const product = lead.saas ? await repo.get("products", lead.saas) : null;
    const stage = lead.stage || firstStage(product);
    // FOLLOW-UP EM 4 CONTATOS: só o contato REGISTRADO (meta.followupContact =
    // N) anda a sequência — o próximo contato cai o prazo dele (dias úteis,
    // Configurações → Follow-up) depois do dia do registro; depois do 4º o card fica na fila
    // de hoje, sem dia, esperando o operador escolher o destino. Qualquer outro
    // toque na etapa (Inbox, robô, ligação avulsa) não mexe no dia marcado.
    if (kindOf(product, stage) === "followup") {
      const n = Math.round(Number(activity.meta?.followupContact) || 0);
      if (n >= 1 && n <= FOLLOWUP_STEPS) {
        let contacts = null;
        try { contacts = await loadFollowupContacts(repo); } catch { /* padrão do código */ }
        const step = Math.max(followupStepOf(lead), n);
        const doneDay = followupDayOf(activity.at) || todayBrt();
        const next = step >= FOLLOWUP_STEPS ? "" : nextFollowupDay(contacts, step, doneDay);
        patch.followupStep = step;
        patch.followupAt = next;
        patch.nextActionAt = dayStartIso(next || todayBrt());
      }
      return repo.update("leads", lead.id, patch);
    }
    const cad = cadenceOf(product, stage);
    if (cad.retryDays) {
      const base = new Date(activity.at || Date.now()).getTime();
      patch.nextActionAt = rollToBusinessDay(new Date(base + cad.retryDays * DAY)).toISOString();
    }
    // 1º ato do SDR feito num estágio "novo": por definição o lead deixou de ser
    // novo — segue sozinho pra qualificação (o processo continua lá amanhã). O
    // movimento canônico (applyStageMove) zera tentativas, loga o histórico e
    // re-agenda o GPS pela cadência do estágio de destino.
    //
    // EXCEÇÃO — funil com as colunas de dia: ali o toque do SDR não promove.
    // O lead anda pela cadência de 7 dias no relógio (cadencia-runner) e só
    // vai pra "Qualificando" quando ela acaba.
    const temColunasDeDia = (product?.funnel || []).some((f) => CADENCIA_DIAS.includes(f?.stage));
    if (!temColunasDeDia && kindOf(product, stage) === "novo") {
      const target = stageByKind(product, "qualificacao") || stageByKind(product, "contato");
      if (target && target.stage !== stage) {
        const movePatch = await applyStageMove(repo, {
          lead, toStage: target.stage,
          author: activity.author || "system",
          now: new Date(activity.at || Date.now()),
        });
        return repo.update("leads", lead.id, {
          ...patch, ...movePatch,
          ...(manualNextAt ? { nextActionAt: manualNextAt } : {}),
          stage: target.stage,
        });
      }
    }
    if (manualNextAt) patch.nextActionAt = manualNextAt;
  }
  return repo.update("leads", lead.id, patch);
}

// Mensagem de SAÍDA no WhatsApp pro lead (inbox ou robô SDR): quem recebeu
// mensagem nossa já está sendo qualificado (Leo, 23/08). Lead NOVO ganha o
// toque de 1º contato (activity + onActivityCreated, que já promove e agenda
// a cadência); lead em CONTATO vai pra qualificação pelo caminho canônico,
// uma vez só (depois vira no-op). Nunca anda pra trás: call, proposta e
// afins ficam onde estão; No show fica (o resgate não devolve o card pro
// SDR) e lead ganho não mexe. Nunca lança — mover card não trava envio.
export async function onOutboundMessage(repo, leadId, { author = "system", text = "mensagem no WhatsApp", now = new Date() } = {}) {
  if (!leadId) return null;
  try {
    const lead = await repo.get("leads", leadId);
    if (!lead) return null;
    const product = lead.saas ? await repo.get("products", lead.saas) : null;
    const stage = lead.stage || firstStage(product);
    const kind = kindOf(product, stage);
    if (kind === "novo") {
      const activity = await logActivity(repo, { saas: lead.saas || "", lead: lead.id, type: "whatsapp", text, author, at: now.toISOString() });
      return onActivityCreated(repo, activity);
    }
    if (kind !== "contato" || isNoShowStage(stage) || isWonLead(product, lead)) return null;
    // Coluna de dia da cadência também é `contato`, mas ali o toque NÃO promove:
    // quem tira o lead da cadência é o fim dela (cadencia-runner). Sem esta
    // guarda, o primeiro toque em "Dia 3" mandaria pra Qualificando e a
    // cadência inteira viraria enfeite.
    if (CADENCIA_DIAS.includes(stage)) return null;
    const target = stageByKind(product, "qualificacao");
    if (!target || target.stage === stage) return null;
    const movePatch = await applyStageMove(repo, { lead, toStage: target.stage, author, now });
    return repo.update("leads", lead.id, { ...movePatch, stage: target.stage });
  } catch { return null; }
}
