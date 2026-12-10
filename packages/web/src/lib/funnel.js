import { isTrialLead } from "../../../api/src/shared/plan-cycles.js";
import { followupContacts, followupDayOf, firstFollowupDay, dayStartIso, followupDueDay, followupNextContact, localDayStart, FOLLOWUP_STEPS } from "./followup.js";
// Semântica de estágios no SPA — espelho de packages/api/src/crm/stages.js.
// O funil de cada produto é dado (product.funnel[{stage, kind, cadence, ...}]);
// TODA decisão de tela (fase SDR/Closer, terminal, cadência, condicionais do
// drawer) passa por aqui, nunca por nome de estágio hardcoded. Funil sem `kind`
// (pré-migração / SaaS novo) cai na heurística por nome — comportamento idêntico
// ao antigo.

export const KINDS = {
  novo:           { label: "novo lead",      phase: "sdr",     glyph: "◦" },
  contato:        { label: "em contato",     phase: "sdr",     glyph: "◌" },
  qualificacao:   { label: "qualificação",   phase: "sdr",     glyph: "◑" },
  call:           { label: "call",           phase: "closer",  glyph: "◆" },
  proposta:       { label: "proposta",       phase: "closer",  glyph: "▤" },
  followup:       { label: "follow-up",      phase: "closer",  glyph: "↻" },
  integracao:     { label: "integração",     phase: "entrega", glyph: "⚙" },
  posvenda:       { label: "pós-venda (CS)", phase: "entrega", glyph: "❤" },
  ganho:          { label: "ganho",          phase: "fim",     glyph: "✓" },
  perdido:        { label: "perdido",        phase: "fim",     glyph: "✕" },
  desqualificado: { label: "desqualificado", phase: "fim",     glyph: "⊘" },
  outro:          { label: "outro",          phase: "",        glyph: "·" },
};
export const KIND_IDS = Object.keys(KINDS);

export const PHASES = {
  sdr:     { label: "SDR",     tone: "var(--fg-3)" },
  closer:  { label: "CLOSER",  tone: "var(--fg-3)" },
  entrega: { label: "ENTREGA", tone: "var(--fg-4)" },
  fim:     { label: "FIM",     tone: "var(--fg-4)" },
};

// Heurística por nome (funil legado sem kind) — mesma do servidor.
export function guessKind(stageName, index = -1) {
  const n = String(stageName || "").toLowerCase();
  if (/ganho|won|fechad|pago/.test(n)) return "ganho";
  if (/perdid|lost|sem\s*resposta|nutri|churn|descart/.test(n)) return "perdido";
  if (/desqualif|disqualified/.test(n)) return "desqualificado";
  if (/integra/.test(n)) return "integracao";
  if (/acompanhament|p[óo]s.?venda|sucesso|cs\b/.test(n)) return "posvenda";
  if (/follow/.test(n)) return "followup";
  if (/proposta|proposal|negocia/.test(n)) return "proposta";
  if (/call|reuni|demo/.test(n)) return "call";
  if (/qualific/.test(n)) return "qualificacao";
  if (/contato|contact/.test(n)) return "contato";
  if (/novo|inbox|new|entrada/.test(n)) return "novo";
  return index === 0 ? "novo" : "outro";
}

const funnelOf = (s) => (Array.isArray(s?.funnel) ? s.funnel : []);

export function stageKind(saasCfg, stageName) {
  const funnel = funnelOf(saasCfg);
  const i = funnel.findIndex((f) => f && f.stage === stageName);
  if (i >= 0) {
    const k = funnel[i].kind;
    return KINDS[k] ? k : guessKind(stageName, i);
  }
  // fora do funil: nomes legados soltos (ex.: "disqualified" do form)
  if (stageName === "disqualified") return "desqualificado";
  return guessKind(stageName, -1);
}

export const phaseOf = (kind) => KINDS[kind]?.phase || "";
export const isWonKind = (k) => k === "ganho";
export const isLossKind = (k) => k === "perdido" || k === "desqualificado";
export const isTerminalKind = (k) => k === "ganho" || isLossKind(k);

export const isWonStage = (saasCfg, stage) => isWonKind(stageKind(saasCfg, stage));

// Etapa DEPOIS do ganho no funil (entrega, CS): estar nela já é ter vendido,
// mesmo sem customerId (card arrastado direto pra Integração, pulando o Ganho).
// Posicional de propósito: num funil que ainda põe a entrega ANTES do ganho,
// estar lá não significa nada e contar inflaria a receita.
export function isPostSaleStage(saasCfg, stage) {
  const kind = stageKind(saasCfg, stage);
  if (kind !== "integracao" && kind !== "posvenda") return false;
  const funnel = funnelOf(saasCfg);
  const iGanho = funnel.findIndex((f) => stageKind(saasCfg, f?.stage) === "ganho");
  if (iGanho === -1) return false;
  return funnel.findIndex((f) => f?.stage === stage) > iGanho;
}

// A venda como FATO do lead (espelho do isWonLead/wonAtOf da API, stages.js).
// Com o Ganho ANTES da Integração o card segue pra entrega, então medir pela
// POSIÇÃO faria a receita sumir depois de reconhecida. `customerId` é gravado
// por convertWonLead; `wonAt` guarda a data real (o stageSince é recarimbado a
// cada movimento e jogaria a venda pro mês da etapa seguinte). Os dois SÃO
// limpos quando o card é puxado de volta pro funil aberto (revertWonLead na
// API desfaz o fechamento e desconta o ganho). Negócio extra (upsell etc.) nasce
// com o customerId do cliente; ali quem marca a venda é o `wonAt`.
export const isWonLead = (saasCfg, lead) => {
  const extraDeal = lead?.dealType && lead.dealType !== "nova_venda";
  const sold = extraDeal ? !!lead?.wonAt : !!lead?.customerId;
  return sold || isWonStage(saasCfg, lead?.stage) || isPostSaleStage(saasCfg, lead?.stage);
};
// O fechamento (espelho do isClosedLead da API): o ganho menos o teste grátis.
export const isClosedLead = (saasCfg, lead) => isWonLead(saasCfg, lead) && !isTrialLead(lead);
export const wonAtOf = (lead) => lead?.wonAt || lead?.stageSince || "";
// A regra do pagamento (10/12/2026, espelho de needsPayment/isSoldLead/soldAtOf
// da API, stages.js): no produto com `paymentRuleSince`, o ganho de depois do
// corte só é VENDA com o 1º pagamento (`lead.firstPaidAt`, gravado pelo CRM
// novo) e conta no dia dele. Negócio extra (upsell, renovação) fica de fora.
export const needsPayment = (saasCfg, lead) => {
  const since = Date.parse(saasCfg?.paymentRuleSince || "");
  if (!Number.isFinite(since) || !lead) return false;
  if (lead.dealType && lead.dealType !== "nova_venda") return false;
  const won = Date.parse(wonAtOf(lead));
  return Number.isFinite(won) && won >= since;
};
// A venda que conta (espelho do isSoldLead da API).
export const isSoldLead = (saasCfg, lead) => isClosedLead(saasCfg, lead) && (!needsPayment(saasCfg, lead) || !!lead?.firstPaidAt);
// Quando a venda conta: o dia do ganho, ou o do 1º pagamento quando a regra pede.
export const soldAtOf = (saasCfg, lead) => (needsPayment(saasCfg, lead) ? String(lead?.firstPaidAt || "") : wonAtOf(lead));
// O registro de venda que o lead carrega, sem olhar a etapa (espelho do
// hasSaleRecord da API, crm/sale-cancel.js). Card perdido com esse registro
// segue contando como venda até alguém cancelar.
export const hasSaleRecord = (lead) => {
  const extraDeal = lead?.dealType && lead.dealType !== "nova_venda";
  return extraDeal ? !!lead?.wonAt : !!(lead?.customerId || lead?.wonAt);
};

// Lead que conta nas métricas — espelho COMPLETO do isRealLead do metrics-core
// (api): fora os internos (teste) e as saídas laterais do form (ex.: quem ainda
// não vende e vai pra Mentoria, `formExit`) — são contato, mas não são lead
// deste produto. Contagem local de lead SEMPRE por aqui, senão a tela diverge
// do servidor (o tile de Leads mostrava 308 contra 291 do funil por isso).
export const isRealLead = (l) => !l?.internal && !l?.formExit;
export const isTerminalStage = (saasCfg, stage) => isTerminalKind(stageKind(saasCfg, stage));

// Nomes terminais do produto (+ marcador legado "disqualified" que vive fora do
// funil) — substitui o Set hardcoded do overview.
export function terminalSet(saasCfg) {
  const t = new Set(["disqualified"]);
  for (const f of funnelOf(saasCfg)) if (isTerminalKind(stageKind(saasCfg, f.stage))) t.add(f.stage);
  return t;
}

export function firstStage(saasCfg) {
  return funnelOf(saasCfg)[0]?.stage || "";
}

export function wonStage(saasCfg) {
  return funnelOf(saasCfg).find((f) => stageKind(saasCfg, f.stage) === "ganho")?.stage || "Ganho";
}

export function stageByKind(saasCfg, kind) {
  return funnelOf(saasCfg).find((f) => stageKind(saasCfg, f.stage) === kind)?.stage || "";
}

// Etapa de NUTRIÇÃO (cadência de 7 dias). O kind dela é `contato`, o mesmo das
// etapas de cadência (Dia 2…Dia 7) e do No show, então stageByKind("contato")
// devolve a primeira delas (Dia 2) — a identidade da Nutrição vem do NOME,
// igual ao No show (isNoShowStage em lib/scripts.js).
export const isNurtureStage = (stage) => /nutri/i.test(String(stage || ""));
export function nurtureStage(saasCfg) {
  return funnelOf(saasCfg).find((f) => f && isNurtureStage(f.stage))?.stage || "";
}

// Colunas de DIA da cadência de 7 dias (API: cadencia-stages.js): "Dia 2" …
// "Dia 7" entre o Novo lead (Dia 1) e o Qualificando. O relógio move o card
// quando vira o dia e só a RESPOSTA do lead promove pra Qualificando; o toque
// do SDR não promove. Identidade pelo nome, como No show e Nutrição.
export function dayStageNumber(stage) {
  const m = /^dia\s*(\d{1,2})$/i.exec(String(stage || "").trim());
  return m ? Number(m[1]) : 0;
}
export const hasDayStages = (saasCfg) => funnelOf(saasCfg).some((f) => dayStageNumber(f?.stage) > 0);

// Régua de progresso (até o ganho, inclusive) — o que o forecast/funil linear usa.
export function ladderOf(saasCfg) {
  const names = funnelOf(saasCfg).map((f) => f.stage);
  const cut = names.findIndex((st) => stageKind(saasCfg, st) === "ganho");
  return cut === -1 ? names : names.slice(0, cut + 1);
}

// Estágios "abertos" = régua antes do ganho (Integração conta; terminais não) —
// substitui o `stages.slice(0, wonIdx)` por nome do pipeline/overview. Usado
// por forecast/TCV/contagens: só o que é PROGRESSO de venda.
export function openStages(saasCfg) {
  const lad = ladderOf(saasCfg);
  return lad.length && stageKind(saasCfg, lad[lad.length - 1]) === "ganho" ? lad.slice(0, -1) : lad;
}

// Estágios "trabalháveis" = qualquer kind não-terminal, INCLUSIVE filas fora da
// régua (ex.: Nutrição/Mentoria posicionadas depois do Ganho). É o conjunto da
// fila do GPS e do pill de próximo toque — um lead em nutrição tem próximo
// passo, mas não conta como pipeline aberto no forecast.
export function workableStages(saasCfg) {
  return funnelOf(saasCfg)
    .filter((f) => !isTerminalKind(stageKind(saasCfg, f.stage)))
    .map((f) => f.stage);
}

// Cadência do estágio. Fallback legado: o mapa que era hardcoded no pipeline
// (ATTEMPT_SLOTS; só Qualificação tinha trava diária) — some sozinho quando o
// funil ganhar `cadence`.
const LEGACY_SLOTS = {
  "Qualificação": { maxAttempts: 5, retryDays: 1 },
  "Call closer": { maxAttempts: 3 },
  "Negociação": { maxAttempts: 5 },
};
export function cadenceOf(saasCfg, stageName) {
  const row = funnelOf(saasCfg).find((f) => f && f.stage === stageName);
  if (row?.cadence && typeof row.cadence === "object") return row.cadence;
  return LEGACY_SLOTS[stageName] || {};
}

export function lossReasonsOf(saasCfg) {
  return Array.isArray(saasCfg?.lossReasons) && saasCfg.lossReasons.length
    ? saasCfg.lossReasons
    : [
        { id: "preco", label: "Preço" }, { id: "sem_resposta", label: "Sem resposta" },
        { id: "sem_fit", label: "Sem fit" }, { id: "timing", label: "Timing" },
        { id: "concorrente", label: "Concorrente" }, { id: "outro", label: "Outro" },
      ];
}

export function lossReasonLabel(saasCfg, id) {
  if (!id) return "";
  if (id === "nao_informado") return "não informado";
  return lossReasonsOf(saasCfg).find((r) => r.id === id)?.label || id;
}

// Venda de parceiro (26/11/2026) — espelho do isPartnerSaleLead do metrics-core
// (api). `lead.partner` = id de product.partners ([{ id, label }], mesmo
// formato dos motivos de perda), `lead.partnerSeller` = nome do vendedor
// externo. Venda de parceiro não exige closer e fica fora da meta, do placar e
// da remuneração; o cliente e a integração seguem normais.
export const isPartnerSaleLead = (lead) => !!String(lead?.partner || "").trim();
export function partnersOf(saasCfg) {
  return Array.isArray(saasCfg?.partners) ? saasCfg.partners.filter((p) => p && p.id) : [];
}
export function partnerLabel(saasCfg, id) {
  if (!id) return "";
  return partnersOf(saasCfg).find((p) => p.id === id)?.label || id;
}
// "Segunda Venda · Marcos" (o que o card e a ficha mostram); "" sem parceiro.
export function partnerLine(saasCfg, lead) {
  if (!isPartnerSaleLead(lead)) return "";
  return [partnerLabel(saasCfg, lead.partner), String(lead.partnerSeller || "").trim()].filter(Boolean).join(" · ");
}

// ── "Próximos passos" (bloco "Depois da ação" da tela Meu dia) ───────────────
// Pra CADA situação (kind da etapa em que o lead está) há uma lista ORDENADA de
// destinos possíveis. É o default editável em Ajustes → Próximos passos:
// product.nextSteps[sourceKind] sobrescreve a lista abaixo (quais aparecem + a
// ordem). Inclui os pseudo-kinds `retry` (Retomar: registra a tentativa e o
// operador escolhe o dia e a hora de voltar) e `noshow` (cliente
// furou), que NÃO estão em KINDS. destinationsFor (today.jsx) resolve cada kind
// pra etapa real do funil (some se o produto não tiver etapa daquele tipo).
export const NEXT_KINDS = {
  novo:          ["retry", "call", "desqualificado"],
  contato:       ["retry", "call", "desqualificado"],   // Nutrição: reativar
  // Colunas de dia (e o Novo lead quando o funil as tem): o toque registra a
  // tentativa sem promover; "Qualificando" é o botão de "ele respondeu" (por
  // ligação, porque a resposta no WhatsApp promove sozinha no servidor).
  dia:           ["retry", "qualificacao", "call", "nutricao", "desqualificado"],
  qualificacao:  ["retry", "call", "contato", "desqualificado"], // contato = Nutrição
  call:          ["retry", "noshow", "followup", "ganho", "desqualificado"], // noshow = cliente furou
  // Fechar no follow-up pode ir pro Ganho ou DIRETO pra Integração (pedido do
  // Leo, 01/09/2026): os dois cobram o fechamento no gate (produto, plano,
  // valor, pagamento) e registram a venda — são SOLD_KINDS no servidor.
  // Nutrição no follow-up (Leo, 11/09/2026): lead que esfriou sai da cobrança
  // ativa e entra na cadência de 7 dias, em vez de virar perda.
  // Follow-up em 4 contatos (05/10/2026): sem "retry" — o registro do contato
  // do dia (painel da atividade) é o que marca o próximo, pelo prazo.
  followup:      ["ganho", "integracao", "nutricao", "desqualificado"],
  proposta:      ["retry", "followup", "ganho", "desqualificado"],
  ganho:         ["integracao", "posvenda"],
  // Da entrega dá pra voltar pro Ganho (pedido do Leo, 31/08/2026): card que
  // foi de Call direto pra Integração ainda pode parar na coluna Ganho — os
  // dois são SOLD_KINDS no servidor, então a venda não desfaz no movimento.
  // Integração (06/10/2026): a reunião aconteceu e a entrega continua
  // ("retry" = Reunião feita · seguir depois, sai de pendente) ou precisa de
  // outro horário ("remarcar" = novo integrationAt, o card fica na etapa).
  integracao:    ["retry", "remarcar", "posvenda", "ganho"],
  posvenda:      [],
  outro:         ["retry", "desqualificado"],
};

// Paleta completa de destinos (na ordem canônica) que o editor oferece por
// situação, com rótulo amigável. `nutricao` é pseudo-kind (como `noshow`):
// resolve pela etapa NOMEADA Nutrição, porque `contato` cai na 1ª etapa de
// contato do funil (Dia 2 na LeverAds, desde as etapas de cadência).
// `remarcar` também é pseudo-kind e só vale na Integração: novo horário da
// reunião, sem mover o card.
export const NEXT_STEP_KINDS = ["retry", "remarcar", "qualificacao", "call", "noshow", "contato", "nutricao", "followup", "integracao", "posvenda", "ganho", "desqualificado"];
export const NEXT_STEP_LABELS = {
  retry:          "Retomar (escolhe o dia e a hora)",
  remarcar:       "Remarcar a integração (novo horário)",
  qualificacao:   "Qualificando (o lead respondeu)",
  call:           "Agendar call",
  noshow:         "No show (cliente furou)",
  contato:        "Contato (1ª etapa de contato do funil)",
  nutricao:       "Nutrição (cadência de 7 dias)",
  followup:       "Follow-up",
  integracao:     "Integração (entrega)",
  posvenda:       "Pós-venda (CS)",
  ganho:          "Ganho",
  desqualificado: "Desqualificado",
};
// Lista de destinos (kinds) daquele ROTEIRO: o override do produto é por CHAVE de
// roteiro (product.nextSteps[scriptKey] — a mesma chave da aba Scripts, ex.
// qualificacao2/qualificacao3/nutricao1), então cada tentativa/contato pode ter
// um próximo passo diferente. Sem override cai no default do KIND da etapa
// (NEXT_KINDS). Só aceita kinds conhecidos; array vazio é respeitado (zera os botões).
export function nextKindsFor(saasCfg, scriptKey, fallbackKind) {
  const over = saasCfg?.nextSteps?.[scriptKey];
  if (Array.isArray(over)) return over.filter((k) => NEXT_STEP_KINDS.includes(k));
  // Funil com colunas de dia: o Novo lead (Dia 1) e cada Dia N usam a lista da
  // cadência, não a do kind (contato/novo), porque ali o toque não promove.
  if (hasDayStages(saasCfg) && (scriptKey === "novo" || /^dia\d+$/.test(String(scriptKey || "")))) return NEXT_KINDS.dia;
  return NEXT_KINDS[fallbackKind] || NEXT_KINDS[scriptKey] || ["desqualificado"];
}

// O funil trabalha de segunda a sexta: agendamento otimista do GPS que cair em
// sáb/dom rola pra segunda 08:00 (espelho do rollToBusinessDay do servidor; aqui
// no relógio local do navegador — o time opera em BRT).
export function rollToBusinessDay(input) {
  const d = new Date(input);
  const dow = d.getDay();
  if (dow !== 0 && dow !== 6) return d;
  d.setDate(d.getDate() + (dow === 6 ? 2 : 1));
  d.setHours(8, 0, 0, 0);
  return d;
}

// GPS DEPOIS DE MOVER O CARD — espelho do applyStageMove (api/lead-flow.js).
// Toda mudança de etapa RE-AGENDA o próximo toque no servidor: compromisso
// marcado na etapa nova manda (call/follow-up/integração), senão vale a
// cadência dela (firstTouchHours, ou retryDays), e etapa terminal sai da fila.
// O movimento otimista da tela precisa do mesmo cálculo: sem ele o card ficava
// com o `nextActionAt` da etapa ANTIGA (quase sempre vencido) e continuava na
// fila de hoje do Meu dia até o próximo reload do SEED — que é coalescido em
// até 8s e fica represado enquanto alguém digita. A resposta do PATCH é a
// verdade final; isto só antecipa o que ela vai dizer.
export function nextActionAfterMove(saasCfg, lead, patch = {}, now = Date.now()) {
  const toStage = patch.stage || "";
  if (!toStage || toStage === (lead?.stage || "")) return lead?.nextActionAt || "";
  const kind = stageKind(saasCfg, toStage);
  if (isTerminalKind(kind)) return ""; // ganho/perdido/desqualificado saem do GPS
  if (patch.nextActionAt != null) return patch.nextActionAt; // horário escolhido na tela manda
  // Compromisso DA ETAPA nova e ainda no futuro conduz o card.
  const merged = { ...(lead || {}), ...patch };
  // Follow-up é por DIA (followup-contacts.js): o GPS fica em 00:00 do dia do
  // Contato 1 — o que veio da tela, ou hoje + o prazo do Contato 1.
  if (kind === "followup") {
    const day = followupDayOf(merged.followupAt) || firstFollowupDay(followupContacts(), new Date(now));
    return dayStartIso(day);
  }
  const appt = kind === "call" ? merged.callAt
    : (kind === "integracao" || kind === "posvenda") ? merged.integrationAt
      : "";
  const at = appt ? new Date(appt).getTime() : NaN;
  if (Number.isFinite(at) && at > now) return new Date(at).toISOString();
  const cad = cadenceOf(saasCfg, toStage) || {};
  const ms = cad.firstTouchHours ? cad.firstTouchHours * 3600000
    : cad.retryDays ? cad.retryDays * 86400000 : 0;
  return ms ? rollToBusinessDay(new Date(now + ms)).toISOString() : "";
}

// ── Próximo toque (GPS) ─────────────────────────────────────────────────────
// Unifica nextActionAt (toque avulso, ISO UTC) e callAt (reunião, datetime-local
// naive) num só conceito: o compromisso mais próximo do lead.

const parseWhen = (v) => {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
};

// O compromisso (call/integração) só ancora o card NA ETAPA dele: call em etapa
// de call, integração na entrega (integração/pós-venda). Fora disso é histórico
// — a call de VENDA gravada no card não rege um lead que já virou entrega.
// Regra (espelho do Meu dia, today.jsx): um compromisso VIVO da etapa (marcado
// pra hoje em diante) conduz o card e o toque do GPS (nextActionAt) NÃO compete
// — senão um card com call daqui a 2 dias aparece "atrasado" hoje por um toque
// vencido de antes do agendamento. Sem compromisso vivo, vale o GPS; e um
// compromisso vencido sem GPS ainda ancora (o card segue sinalizado).
// Sem kind informado, mantém o clássico (callAt).
export function nextTouch(lead, { kind, now = Date.now() } = {}) {
  // Follow-up é por DIA (sem horário): o próximo passo é o dia do contato da
  // vez (00:00 local), ou o do GPS depois do 4º contato.
  if (kind === "followup") {
    const t = localDayStart(followupDueDay(lead));
    if (!Number.isFinite(t)) return null;
    const n = followupNextContact(lead);
    return { at: t, type: "touch", allDay: true, note: n ? `contato ${n}/${FOLLOWUP_STEPS}` : "escolher o destino" };
  }
  const touch = parseWhen(lead?.nextActionAt);
  const delivery = kind === "integracao" || kind === "posvenda";
  const anchored = kind == null || kind === "call" || delivery; // etapa cujo compromisso rege
  const meeting = anchored
    ? (delivery ? parseWhen(lead?.integrationAt) : parseWhen(lead?.callAt))
    : null;
  const note = delivery ? "integração" : "call";
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  // Compromisso CUMPRIDO para de reger (espelho do Meu dia, today.jsx): passou
  // da hora, houve toque DEPOIS dele e o GPS já aponta pra frente — a call
  // aconteceu e alguém decidiu o próximo passo. Toque ANTERIOR à hora (a
  // confirmação que o SDR manda de manhã) não conta: a call segue regendo.
  const acted = parseWhen(lead?.lastActivityAt);
  const settled = meeting != null && meeting <= now && touch != null && touch > meeting && acted != null && acted > meeting;
  const meetingLive = meeting != null && meeting >= startOfDay.getTime() && !settled;
  if (meetingLive) return { at: meeting, type: "meeting", note };       // compromisso vivo rege
  if (touch != null) return { at: touch, type: "touch", note: lead?.nextActionNote || "" };
  if (meeting != null) return { at: meeting, type: "meeting", note };   // vencido, mas ainda sinaliza
  return null;
}

// Dados do pill de próximo contato (cards do kanban + fila). Generaliza o antigo
// nextContactPill do pipeline: atrasado / hoje / futuro / sem próximo passo.
export function nextTouchPill(lead, { isOpen = true, kind, now = Date.now() } = {}) {
  if (!isOpen) return null;
  const t = nextTouch(lead, { kind, now });
  if (!t) return { key: "none", text: "sem próximo passo", tone: "var(--warn)", type: "none" };
  const glyph = t.type === "meeting" ? "◆" : "●";
  const d = new Date(t.at);
  const sameDay = d.toDateString() === new Date(now).toDateString();
  if (t.allDay) {
    // Dia inteiro (follow-up): atrasado só depois que o dia passou; sem hora.
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    if (t.at < start.getTime()) {
      const days = Math.max(1, Math.round((start.getTime() - t.at) / 86_400_000));
      return { key: "late", text: `${glyph} atrasado ${days}d · ${t.note}`, tone: "var(--neg)", type: t.type, at: t.at };
    }
    if (sameDay) return { key: "today", text: `${glyph} hoje · ${t.note}`, tone: "var(--warn)", type: t.type, at: t.at };
    const days = Math.round((t.at - start.getTime()) / 86_400_000);
    const label = days === 1 ? "amanhã" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    return { key: "future", text: `${glyph} ${label} · ${t.note}`, tone: "var(--fg-3)", type: t.type, at: t.at };
  }
  const hm = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (t.at < now && !sameDay) {
    const days = Math.floor((now - t.at) / 86_400_000);
    return { key: "late", text: `${glyph} atrasado ${days >= 1 ? `${days}d` : ""}`.trim(), tone: "var(--neg)", type: t.type, at: t.at };
  }
  if (sameDay) return { key: "today", text: `${glyph} hoje ${hm}`, tone: t.at < now ? "var(--neg)" : "var(--warn)", type: t.type, at: t.at };
  const days = Math.ceil((t.at - now) / 86_400_000);
  const label = days === 1 ? "amanhã" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  // Hora do evento também no futuro (padrão do "hoje HH:MM"); 00:00 = sem hora.
  return { key: "future", text: `${glyph} ${label}${hm === "00:00" ? "" : ` ${hm}`}`, tone: "var(--fg-3)", type: t.type, at: t.at };
}
