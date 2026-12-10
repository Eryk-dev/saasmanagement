// SDR automatizado · Fase 1 (determinística, sem IA no loop). Três frentes,
// todas em nome do SDR dono do lead mas com autoria interna "sdr-bot" (fora da
// régua de contato humano do metrics-core, que só conta gente):
//
//   1. PRIMEIRO TOQUE (SLA): lead novo do produto recebe a primeira mensagem
//      em minutos, 24/7. Janela de 24h aberta (o lead escreveu) = texto livre
//      já com 2 horários reais da agenda; lead que nunca escreveu = template
//      aprovado da Meta (sdr_primeiro_toque). Se um humano (ou o fluxo de
//      ligação) já falou na conversa, o robô não fala por cima.
//   2. LEMBRETES ANTI NO-SHOW: cadência ancorada no callAt (véspera 24h, 1h e
//      10min antes, com o link do Meet). Executa sozinho o que hoje é tarefa
//      manual do Meu dia: grava nas MESMAS chaves do lead.confirmLog, então a
//      fila manual enxerga o passo como feito (e vice-versa: SDR que já
//      confirmou na mão cala o robô naquele passo).
//   3. RESGATE DE NO-SHOW: card movido pra etapa "No show" recebe na hora a
//      mensagem de reencaixe com os próximos horários livres.
//
// Guardrails: só age com product.sdrBot.enabled; só em lead criado DEPOIS de
// ligar (enabledAt) no primeiro toque; opt-out/número inválido/lead interno e
// saídas laterais ficam de fora; mensagem humana prévia silencia o primeiro
// toque; teto de envios por ciclo. Resposta do lead a um lembrete: confirmação
// marca lead.callConfirmed; pedido de remarcação (ou qualquer outra resposta)
// vira alerta quente pro humano (handleSdrInbound, chamado pelo webhook).
//
// O motor é um poller de 60s no molde do drip-runner (single-flight, no-op sem
// produto ligado), iniciado no index.js.
import { renewVideos } from "./sdr-video.js";
import { findThreadByPhone, listMessages, recordMessage, waMatchKey } from "../whatsapp/wa-store.js";
import { lastRealReply, isOfferMsg, offeredSlotsIn, windowOpenAt, AUTO_REPLY_RX, GREETING_ONLY_RX, collapseSameDay } from "./sdr-signals.js";
import { NO_INTEREST_RX, plainReply, isNonAnswer } from "./sdr-intents.js";
import { callbackPending } from "./sdr-state.js";
import { upsertNotification } from "../tasks/tasks-core.js";
import { digits } from "../whatsapp/whatsapp.js";
import { kindOf, firstStage, isNoShowStage, isWonLead } from "../crm/stages.js";
import { brtToIso, onOutboundMessage, applyStageMove } from "../crm/lead-flow.js";
import { NOMES_DIAS, ETAPA_NUTRICAO } from "../crm/cadencia-stages.js";
import { isBusinessHours, hourOf } from "../platform/business-hours.js";
import { resolveWabaId, getWaHealth } from "../whatsapp/wa-health.js";
import { raiseAlert } from "../whatsapp/wa-call-flow.js";
import { slotLabel, slotLabelFull, wallNow, spreadPair, wholeHourSlots, activeHolds, holdSlots } from "../crm/agenda-slots.js";
import { sdrSlotsForLead } from "./sdr-agenda.js";
import { offerLine, NO_SLOT_TEXT } from "./sdr-offer.js";
import { readFile } from "node:fs/promises";
import { SDR_TEMPLATES } from "./sdr-templates.leverads.js";
import { runAgentTouches, inReactivation, releaseAgentClaims, releasedFireMs, touchPlan, agentHeld } from "./sdr-agent-touch.js";
import { humanOwnerOf } from "../shared/sdr-bot-user.js";
import { teamHoursOf, isTeamTime, isBusinessDay, businessDayIndex, brtDay, teamWindow, teamWindowEnded, teamEngagedSince, teamEngagedBy, teamTouchedSince, personOutMs, fridayReplyMs } from "./sdr-team.js";

export const SDR_AUTHOR = "sdr-bot";
const HOUR = 3_600_000, MIN = 60_000;
// Teto do segundo toque (seção 1b) — também é a linha de corte da campanha de
// backlog, que só pega lead DEPOIS que essa janela expira (nunca dose dupla).
const SECOND_TOUCH_MAX_MS = 96 * HOUR;
// Gente falou na conversa há menos que isso: o robô não manda lembrete por
// cima (a confirmação já foi feita na mão, e as duas assinam o mesmo nome).
const HUMAN_QUIET_MS = 60 * MIN;
// Espalhamento do 2º toque: leads tocados no mesmo lote não voltam juntos.
const SECOND_TOUCH_JITTER_MIN = 90;
const SECOND_TOUCH_PER_TICK = 3;
const DAY = 24 * HOUR;
// Escada de retomada: pingando, nunca em lote. 2 por ciclo de 60s já dá o teto
// diário de 60 numa manhã, e o teto diário é quem manda de verdade.
const LADDER_PER_TICK = 2;
// Quantos candidatos o ciclo abre (carregar mensagens é o custo do passe): sem
// isso, um dia com 400 cards em Qualificando lê 400 conversas por minuto.
const LADDER_SCAN_PER_TICK = 25;
// Corte pra Nutrição: quantos cards por ciclo (o movimento é barato, mas o
// kanban não pode dar um salto de 300 cards de uma vez na cara do time).
const LADDER_DROP_PER_TICK = 5;
// Retomada diária (R-127): poucos por ciclo, espalhados entre 9h e 10h.
const DAILY_RETOMADA_PER_TICK = 10;
// Cobrança da oferta (1e): pingando, como a escada.
const OFFER_NUDGE_PER_TICK = 3;
// Hash estável de string (FNV-1a) — o mesmo lead cai sempre no mesmo atraso e
// no mesmo template, sem guardar sorteio nenhum.
const hashInt = (s) => {
  let h = 2166136261;
  for (let i = 0; i < String(s).length; i++) { h ^= String(s).charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
};
const jitterMs = (id) => (hashInt(id) % SECOND_TOUCH_JITTER_MIN) * MIN;
// ÚLTIMA VEZ QUE A GENTE TOCOU O LEAD, pelo carimbo mais recente que existir.
// O 1º toque é só um dos caminhos: lead que entrou pela campanha de backlog
// tem backlogRescueAt e nenhum firstTouchAt. Devolve 0 pra quem nunca recebeu
// nada nosso (esse fica fora da escada). `lastBot` só é passado no passe que
// já leu a conversa; no passe barato valem os carimbos do próprio lead.
const touchedAt = (lead, lastBot = null, team = false) => Math.max(
  Date.parse(lead?.sdrLog?.firstTouchAt || "") || 0,
  Date.parse(lead?.sdrLog?.secondTouchAt || "") || 0,
  Date.parse(lead?.sdrLog?.backlogRescueAt || "") || 0,
  // A retomada diária dos dias da SDR e a fala dela pelo CRM novo também são
  // "a gente tentou" (R-127): a escada que vem depois parte delas. Os
  // carimbos da ponte só contam com o horário das SDRs ligado (`team`).
  Date.parse(lead?.sdrLog?.dailyRetomada?.lastAt || "") || 0,
  team ? Date.parse(lead?.sdrTeam?.out?.at || "") || 0 : 0,
  team ? Date.parse(lead?.sdrTeam?.talk?.at || "") || 0 : 0,
  lastBot ? (Date.parse(lastBot.at || "") || 0) : 0,
);
// Folga mínima entre a MARCAÇÃO e a véspera: marcou "amanhã no mesmo horário"
// e a véspera cairia minutos depois do combinado.
const VESPERA_MIN_GAP_MS = 3 * HOUR;
const TEMPLATE_BODY = Object.fromEntries(SDR_TEMPLATES.map((t) => [t.name, t.body]));

const firstName = (v) => String(v || "").trim().split(/\s+/)[0] || "";
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const outsideWindow = (err) => err?.code === 131047 || err?.code === 470;

// NOME DE SAUDAÇÃO. O campo `name` vem do que o lead digitou no form (ou do
// perfil do WhatsApp) e chega sujo: em prod 24/08 o robô mandou "Oi PECAS!",
// "Oiii GMS", "Oi Gostariademaisi!", "Perfeito PEDRO" e "Oiii silas". Nada
// denuncia robô mais rápido que cumprimentar alguém pelo nome errado, e
// saudação SEM nome não denuncia nada — então na dúvida devolve "" e o texto
// cai no fallback que já existe ("Oiii, tudo bem?").
const BIZ_WORDS = /^(pecas|peca|auto|autopecas|autopeca|loja|lojas|comercio|distribuidora|imports|import|store|shop|parts|motos|moto|car|cars|ltda|me|mei|eireli|empresa|vendas|atacado|varejo|teste|test|sim|nao|ok|oi|ola|gostaria|quero|preciso|info|contato|whats|whatsapp|cliente|admin|user|usuario)$/;
export function greetName(raw) {
  // Nome GRUDADO do form ("BrenoHenrique", "CarlosEduardo", "JoãoGabriel"):
  // separa na troca de caixa e fica com o primeiro pedaço. Em prod 21-30/09
  // saíram "Entendi BrenoHenrique" e "Oiii, Joãogabriel" — nome errado é o que
  // mais rápido denuncia robô.
  // "HELANOtelris" (28/10): caixa alta grudada em caixa baixa também é dois
  // pedaços ("HELANO telris" → "Helano"), além da troca baixa→alta de sempre.
  const spaced = String(raw || "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}{3,})(\p{Ll}{3,})/gu, "$1 $2");
  const first = firstName(spaced).replace(/[^\p{L}'-]/gu, ""); // pontuação/emoji fora
  if (!first || /\d/.test(firstName(spaced))) return "";
  const flat = norm(first);
  if (flat.length < 3) return "";              // "Jr", "M" — não dá pra saudar
  if (BIZ_WORDS.test(flat)) return "";         // "PECAS", "Loja", "Gostaria"
  // Sigla: caixa alta curta SEM vogal é nome de empresa ("GMS", "RT"), não
  // de gente; "JOSE" gritado é nome (05/11: virou "Oi tudo bem!" no template).
  // Caixa alta LONGA ("PEDRO", "JOSNIEL") é nome gritado — só normaliza.
  if (first === first.toUpperCase() && first.length <= 4 && !/[aeiou]/.test(flat)) return "";
  if (first === first.toUpperCase() && first.length <= 3) return "";
  // Aglutinação do form ("Gostariademaisi", "Alcindotzwicins"): palavra única
  // longa demais pra ser primeiro nome de gente ("Ribeiroafonso" também cai;
  // "Marlininilson" é a vítima conhecida: fica sem nome).
  if (flat.length > 12) return "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

// Nome pra saudar o lead: o que ele DIGITOU no formulário ("me chamo Sousa")
// vale mais que o nome do perfil do WhatsApp ("Central de Pedidos -
// SeuPosto.Com" virou "Bom dia Central!" em 21/10). Sem form, o do card.
const FORM_NAME_RX = /me chamo\s+(.{2,60}?)(?:\s+e\s+quero\b|[.,\n]|$)/i;
export function formNameIn(msgs = []) {
  for (const m of msgs) {
    if (m?.direction !== "in") continue;
    const t = String(m.transcript || m.text || "");
    const hit = t.match(FORM_NAME_RX);
    if (hit) return hit[1].trim();
  }
  return "";
}
export function leadGreetName(lead, msgs = []) {
  return greetName(formNameIn(msgs)) || greetName(lead?.name);
}

// Config normalizada do robô por produto; null = desligado (default de todo
// produto: mensagem automática pro lead é opt-in, igual às regras do inbox).
export function sdrBotConfig(product) {
  const cfg = product?.sdrBot;
  if (!cfg?.enabled) return null;
  const num = (v, fb) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : fb; };
  return {
    enabledAt: cfg.enabledAt || "",
    // AGENTE SDR externo (OpenBot, 26/11/2026): a conversa dos leads criados de
    // `agentSince` em diante (e dos ids em `agentLeads`, pra teste) é do agente,
    // pelas rotas /api/sdr/agent. Liga e desliga por PATCH, sem deploy.
    agentSince: typeof cfg.agentSince === "string" ? cfg.agentSince : "",
    agentLeads: Array.isArray(cfg.agentLeads) ? cfg.agentLeads.map(String) : [],
    // SDR PROATIVO (27/11/2026): o agente externo também toma a iniciativa por
    // horário (sdr-agent-touch.js). Chave própria, desligada de fábrica:
    // `agentTouch` liga pra todos os leads do agente; `agentTouchLeads`, só pros
    // ids listados (teste). Desligada, o motor é exatamente o de antes.
    agentTouch: cfg.agentTouch === true,
    agentTouchLeads: Array.isArray(cfg.agentTouchLeads) ? cfg.agentTouchLeads.map(String) : [],
    firstTouch: cfg.firstTouch !== false,
    reminders: cfg.reminders !== false,
    rescue: cfg.rescue !== false,
    // 2ª tentativa do no-show (24h depois, se o lead não respondeu nada).
    // Acompanha a chave do resgate; `rescue2: false` desliga só ela.
    rescue2: cfg.rescue2 == null ? cfg.rescue !== false : cfg.rescue2 === true,
    // Segundo toque: 1º toque há 24h sem NENHUMA resposta → re-toque único, em
    // horário comercial, com a retomada que a Manuela já manda na mão (Leo, 23/08).
    // Acompanha a chave do 1º toque; `secondTouch: false` desliga só ele.
    secondTouch: cfg.secondTouch == null ? cfg.firstTouch !== false : cfg.secondTouch === true,
    // ESCADA DE RETOMADA ATÉ O CORTE (Leo, 26/08). O que a campanha de 25/08
    // ensinou, medido em 560 leads: a resposta cai com o tempo parado (23,3%
    // com 3 a 5 dias de silêncio, 17,2% com 6 a 10, 15,1% com 11 a 20, 10,9%
    // com 21 a 40) e 66 das 67 respostas chegaram em menos de 24h. Logo:
    // retomada CEDO, e silêncio se declara RÁPIDO. Nasce desligada porque
    // MOVE CARD (é mudança de funil, não só de mensagem).
    ladder: cfg.ladder === true,
    // COBRANÇA DA OFERTA SEM RESPOSTA (Leo, 30/09): o robô ofertou 2 horários
    // e o lead sumiu (33 das 147 conversas mortas de 17 a 30/09 pararam aí).
    // Na manhã do dia útil seguinte, uma cobrança só, conferindo se o horário
    // ainda está livre. Acompanha a conversa com IA (só ela oferta).
    offerNudge: cfg.offerNudge == null ? cfg.conversation === true : cfg.offerNudge === true,
    // FRIO (nunca respondeu nada): o degrau de +24h é a seção 1b; este é o
    // encerramento, no 5º dia depois do 1º toque.
    ladderColdDays: num(cfg.ladderColdDays, 5),
    // MORNO (respondeu alguma vez e sumiu): converteu 18,3% contra 13,9% do
    // frio, então ganha um degrau a mais e mais espaçado. O relógio conta da
    // ÚLTIMA mensagem DELE e zera toda vez que ele volta a falar.
    ladderWarmDays: Array.isArray(cfg.ladderWarmDays) && cfg.ladderWarmDays.length
      ? cfg.ladderWarmDays
      : [3, 8, 13],
    // Silêncio depois do último degrau = sem retorno. 48h é o dobro da margem
    // (97% das respostas vieram em 24h); esperar mais só envelhece o card na
    // etapa errada.
    ladderDropHours: num(cfg.ladderDropHours, 48),
    ladderDrop: cfg.ladderDrop !== false,
    // Teto DIÁRIO da escada. O que a Meta puniu em 25/08 foi rajada (560 num
    // dia, 65 falhas de "healthy ecosystem engagement"), não cadência: o mesmo
    // volume pingado não arma o freio deles.
    ladderPerDay: num(cfg.ladderPerDay, 60),
    // Piso entre duas mensagens do robô pro MESMO lead, em qualquer frente.
    ladderCooldownDays: num(cfg.ladderCooldownDays, 3),
    // Campanha de resgate do backlog (Qualificando + Nutrição): lotes de
    // perBatch a cada meia hora das janelas configuradas, dias úteis, mais
    // novos primeiro. Nasce DESLIGADA: é campanha, não régua permanente.
    backlogRescue: cfg.backlogRescue === true,
    backlogRescuePerBatch: num(cfg.backlogRescuePerBatch, 100),
    // DISJUNTOR (Leo, 24/08 — "medo de ser banido"): a campanha se pausa
    // sozinha quando a Meta começa a recusar entrega. Limiar em % de falhas
    // das mensagens do robô nas últimas 2h, com piso de amostra pra um azar
    // isolado não derrubar a campanha.
    backlogRescueMaxFailPct: num(cfg.backlogRescueMaxFailPct, 15),
    backlogRescueMinSample: num(cfg.backlogRescueMinSample, 20),
    backlogRescueHours: Array.isArray(cfg.backlogRescueHours) && cfg.backlogRescueHours.length
      ? cfg.backlogRescueHours
      : [9, 9.5, 10, 10.5, 11, 11.5, 13, 13.5, 14, 14.5, 15, 15.5, 16],
    // Fase 2 (conversa com IA): chave PRÓPRIA, nasce desligada — só liga
    // depois de passar na bateria de replay (sdr-replay.js).
    conversation: cfg.conversation === true,
    // MODO TESTE (Leo, 22/08): com esta chave, o robô INTEIRO (1º toque,
    // lembretes, resgate e a conversa com IA) atende leads INTERNOS (teste da
    // equipe) — que normalmente ficam fora de tudo. Dá pra sentir a
    // experiência completa no próprio WhatsApp sem tocar nenhum lead real, e
    // sem sujar métrica (lead interno segue fora do isRealLead).
    conversationTest: cfg.conversationTest === true,
    // IA da conversa (aba Robô da Inbox, só admin): provedor + modelo. Vazio =
    // o cliente padrão do servidor (sdr-ai.js).
    ai: { provider: String(cfg.ai?.provider || ""), model: String(cfg.ai?.model || "") },
    // PAUSA DE HUMANO ATIVO (R-080): gente falou há menos disso, a conversa é
    // dela. Com humanMuteOffHours, fora do horário do robô (seg a sex, horas
    // abaixo; padrão o expediente do fluxo de ligação) a pausa não vale (R-085).
    humanMuteHours: num(cfg.humanMuteHours, 4),
    humanMuteOffHours: cfg.humanMuteOffHours === true,
    humanMuteHourStart: hourOf(cfg.humanMuteHourStart, hourOf(product?.waCallFlow?.hourStart, 8)),
    humanMuteHourEnd: hourOf(cfg.humanMuteHourEnd, hourOf(product?.waCallFlow?.hourEnd, 18)),
    // TIME DE SDR (Leo, 07/12/2026; sdr-team.js, R-125 a R-129). No horário das
    // SDRs o robô espera a pessoa (10 min no lead novo, 30 min na conversa da
    // dona) e fica com a noite, o fim de semana e o feriado. `teamHours` liga a
    // regra (true = seg a qui 8h–22h, sex 8h–17h); sem ela, o robô é o de antes.
    teamHours: teamHoursOf(cfg.teamHours),
    teamNewLeadMin: num(cfg.teamNewLeadMin, 10),
    teamReplyMin: num(cfg.teamReplyMin, 30),
    teamWindowDays: num(cfg.teamWindowDays, 7),
    teamFirstTouchMin: num(cfg.teamFirstTouchMin, 3),
    // Retomada diária nos dias úteis da dona do lead, às 9h, pra quem não
    // respondeu (R-127). Chave própria, nasce desligada.
    dailyRetomada: cfg.dailyRetomada === true,
    dailyRetomadaPerDay: num(cfg.dailyRetomadaPerDay, 150),
    // No-show (R-128): o robô remarca; sem resposta nesse prazo, o lead vai
    // pras SDRs (vale com `teamHours`, no lugar da 2ª tentativa da seção 3b).
    noshowHandoffHours: num(cfg.noshowHandoffHours, 24),
    // Reativação de sexta (R-129): a base parada, uma vez por mês por lead.
    fridayReactivation: cfg.fridayReactivation === true,
    fridayReactivationMax: num(cfg.fridayReactivationMax, 300),
    fridayReactivationCooldownDays: num(cfg.fridayReactivationCooldownDays, 30),
    fridayReactivationHours: Array.isArray(cfg.fridayReactivationHours) && cfg.fridayReactivationHours.length
      ? cfg.fridayReactivationHours
      : [9, 9.5, 10, 10.5, 11, 11.5],
    firstTouchDelayMin: num(cfg.firstTouchDelayMin, 3), // "um humano viu" > resposta em 2s
    // Debounce de RAJADA (Leo, 23/08): ao receber mensagem, o cérebro espera
    // esse tempo; chegou outra no meio, só a última responde, compilando a
    // rajada inteira numa resposta só.
    debounceSec: num(cfg.debounceSec, 20),
    // Contrato da IA (15/10): "v2" = a IA escolhe horários por id e o motor
    // escreve a oferta (sdr-prompt.js). Nasce "v1"; vira "v2" por PATCH depois
    // do replay A/B, sem deploy; rollback é o mesmo PATCH.
    offerContract: cfg.offerContract === "v2" ? "v2" : "v1",
    // Validador de saída (sdr-guards.js): "audit" conta e a cadeia legada manda;
    // "enforce" o validador manda (mesma semântica, provada pela sombra). Troca
    // e rollback por PATCH, sem deploy.
    guardsMode: cfg.guardsMode === "enforce" ? "enforce" : "audit",
    // REVISOR da resposta da IA (24/11, sdr-prompt.js): "off" | "audit" (roda e
    // registra, a original sai) | "enforce" (a decisão revisada sai).
    reviewMode: ["audit", "enforce"].includes(cfg.reviewMode) ? cfg.reviewMode : "off",
    // Prompt da IA (15/10): "v2" = núcleo estável + bloco por estado gerado do
    // rulebook (implica o contrato v2). Nasce "v1"; vira "v2" por PATCH depois
    // do replay A/B e do canário nos leads internos.
    promptVersion: cfg.promptVersion === "v2" ? "v2" : "v1",
    freshHours: num(cfg.freshHours, 24),                // lead mais velho que isso é fila humana
    templates: {
      // 1º toque escolhido pela DOR DE ORIGEM; o v2 genérico é o fallback
      // enquanto os específicos não estão aprovados na Meta.
      firstTouchMulti: cfg.templates?.firstTouchMulti || "sdr_primeiro_toque_multi",
      firstTouchOneAccount: cfg.templates?.firstTouchOneAccount || "sdr_primeiro_toque_uma_conta",
      // ROTEIRO LEVER OEM (Leo, 05/10): abordagem nova no v2; o v1 segue de
      // fallback enquanto a Meta não aprova (e pra lead sem nome utilizável).
      firstTouchOem: cfg.templates?.firstTouchOem || "sdr_primeiro_toque_oem_v2",
      firstTouchOemV1: cfg.templates?.firstTouchOemV1 || "sdr_primeiro_toque_oem",
      firstTouchPrice: cfg.templates?.firstTouchPrice || "sdr_primeiro_toque_price",
      firstTouch: cfg.templates?.firstTouch || "sdr_primeiro_toque_v2",
      // "call" nunca chega no lead (Leo, 23/08): templates novos falam
      // "conversa"; os antigos aprovados seguem de fallback até a revisão.
      reminder: cfg.templates?.reminder || "sdr_lembrete_conversa",
      // Lembrete COM o link do Meet no corpo (raio-x 17/09): sai na frente do
      // genérico sempre que a sala já existe. Submeter à Meta pelo sdr-setup.
      reminderLink: cfg.templates?.reminderLink || "sdr_lembrete_link2",
      // Lembretes do roteiro Lever OEM (Leo, 05/10): manhã (8h) sem link, 2h
      // com link e 10 min com link; só pra lead de OEM, fallback nos genéricos.
      reminderManhaOem: cfg.templates?.reminderManhaOem || "sdr_lembrete_manha_oem",
      // A mesma manhã COM A FOTO do documento (cabeçalho de imagem); vai na
      // frente da versão só-texto quando aprovada e a foto subiu pro número.
      reminderManhaOemImg: cfg.templates?.reminderManhaOemImg || "sdr_lembrete_manha_oem_img",
      reminderLinkOem: cfg.templates?.reminderLinkOem || "sdr_lembrete_link_oem",
      reminder10minOem: cfg.templates?.reminder10minOem || "sdr_lembrete_10min_oem",
      reminderManhaPrice: cfg.templates?.reminderManhaPrice || "sdr_lembrete_manha_price",
      rescue: cfg.templates?.rescue || "sdr_resgate_conversa",
      secondTouch: cfg.templates?.secondTouch || "sdr_retomada_conversa",
      // Variações aprovadas da retomada: o lote de 2º toque sorteia entre elas
      // (pelo id do lead) em vez de mandar a MESMA frase pra todo mundo. Só
      // entram as que a Meta já aprovou; com uma só, é o comportamento de antes.
      secondTouchVariants: Array.isArray(cfg.templates?.secondTouchVariants) ? cfg.templates.secondTouchVariants : [],
      backlogRescue: cfg.templates?.backlogRescue || "sdr_retomada_conversa",
      backlogRescueNutri: cfg.templates?.backlogRescueNutri || "sdr_retomada_novidades",
      // Último degrau da escada: encerramento (dá permissão pro não). Sem ele
      // APROVADO na Meta a escada não fecha, e o corte nunca acontece.
      ladderBreakup: cfg.templates?.ladderBreakup || "sdr_encerramento_atendimento",
      rescue2: cfg.templates?.rescue2 || "sdr_remarcar_noshow",
      // Lead indicou outra pessoa (R-043): o motor chama o indicado por aqui.
      referral: cfg.templates?.referral || "sdr_indicacao",
      // Retomada diária (R-127): revezam nesta ordem, só as aprovadas na Meta,
      // nunca a mesma do dia anterior.
      dailyRetomada: Array.isArray(cfg.templates?.dailyRetomada) && cfg.templates.dailyRetomada.length
        ? cfg.templates.dailyRetomada
        : ["sdr_retomada_conversa", "sdr_retomada_horario", "sdr_retomada_demonstracao", "sdr_retomada_rotina", "sdr_retomada_atendimento"],
      fridayReactivation: cfg.templates?.fridayReactivation || "sdr_retomada_novidades",
    },
  };
}

// Dor de ORIGEM do anúncio que trouxe o lead (lead.sourcePain, gravado pelo
// form, lido contra product.painMap). Decisão do Leo (22/08): A a E são dores
// do CLONE (clonagem/sincronização entre contas) e a conversa fala SÓ disso;
// OEM é a criação de anúncio por código OEM e a conversa fala SÓ disso. Sem
// dor registrada, apresentação geral.
export function leadPainFocus(product, lead) {
  const code = String(lead?.sourcePain || "").toUpperCase().trim();
  if (!code) {
    const declared = String(lead?.declaredPain || "").toLowerCase();
    if (declared === "price") return { code: "", label: "", mode: "price", pivotedFrom: "clone" };
    if (declared === "oem" && (!lead?.niche || isAutoPecas(lead.niche))) return { code: "", label: "", mode: "oem", pivotedFrom: "clone" };
    return null;
  }
  // Dor OEM só cabe em autopeças: lead de OUTRO nicho que clicou no anúncio de
  // part number conversa pela clonagem (o pitch OEM dizia "sua autopeça" pra
  // lead de eletrônicos — visto 23/08). Nicho vazio mantém o OEM: o anúncio
  // segmenta autopeças.
  const oemFits = !lead?.niche || isAutoPecas(lead.niche);
  // Dor PRICE (Leo, 07/10): precificação não depende de nicho — preço
  // desatualizado dói igual em autopeças e em moda —, então ela não passa pela
  // cerca do `oemFits`. Desde 08/10 o modo "price" anda no MESMO roteiro fixo
  // do OEM (M1..M4, preço, lembretes), com a copy própria do Lever Price
  // (price*Text aqui e scriptParts no sdr-brain.js).
  const origin = code === "PRICE" ? "price" : code === "OEM" && oemFits ? "oem" : "clone";
  // DOR DECLARADA manda no pitch (R-045, Leo 28/10): o lead de Price que
  // descreve a dor de cadastro em massa (Guilherme) ouve o OEM; o de OEM que
  // pede "integração entre contas" (Danilo) ouve a clonagem. `sourcePain` e o
  // pool do closer não mudam; só o roteiro/pitch.
  const declared = String(lead?.declaredPain || "").toLowerCase();
  const pivot = declared === "price" ? "price" : declared === "oem" && oemFits ? "oem" : declared === "ads" ? "clone" : "";
  const mode = pivot && pivot !== origin ? pivot : origin;
  return { code, label: product?.painMap?.[code] || "", mode, ...(mode !== origin ? { pivotedFrom: origin } : {}) };
}

// A conversa com IA vale pra este lead? Modo normal: chave `conversation` e
// lead REAL. Modo teste: chave `conversationTest` e lead INTERNO — nunca os
// dois cruzados (teste não fala com lead real; produção não fala com teste).
export const conversationActive = (cfg, lead) =>
  !!cfg && (lead?.internal ? cfg.conversationTest : cfg.conversation);

// A CONVERSA deste lead é do agente SDR externo (OpenBot)? O cérebro nativo
// cala nesses leads e quem responde, reserva, marca e desmarca é o agente,
// pelas rotas /api/sdr/agent (sdr-agent.js). O fluxo determinístico (1º toque,
// lembretes, resgate de no-show) segue igual pros dois. Vale pro lead criado
// de `sdrBot.agentSince` em diante, ou listado em `sdrBot.agentLeads`.
// Voltar pro robô nativo: tirar os dois do produto (PATCH, sem deploy).
export const agentOwns = (cfg, lead) => {
  if (!cfg || !lead?.id) return false;
  if (cfg.agentLeads?.includes(String(lead.id))) return true;
  const since = Date.parse(cfg.agentSince || "");
  const created = Date.parse(lead.createdAt || "");
  return Number.isFinite(since) && Number.isFinite(created) && created >= since && !lead.internal;
};

// O agente toma a iniciativa neste lead (toques do relógio, sdr-agent-touch.js)?
// Só em lead que já é dele e com a chave do proativo ligada pra todos ou pra ele.
export const touchOn = (cfg, lead) =>
  agentOwns(cfg, lead) && (cfg.agentTouch === true || (cfg.agentTouchLeads || []).includes(String(lead?.id)));

// "3 a 5 contas · autopeças · 500 a 2 mil anúncios" — o que o lead respondeu no
// diagnóstico, com os RÓTULOS do painel de qualificação do produto
// (product.leadQuestions, sincronizado do form). É o que faz o primeiro toque
// soar como gente que leu, não como blast.
export function leadDigest(product, lead) {
  const qs = Array.isArray(product?.leadQuestions) ? product.leadQuestions : [];
  // Valor sem rótulo no painel ("2-3", "0-500", "outros") não vai cru pro
  // texto (28/10, Roque: "Recebi seu diagnóstico aqui: 2-3 · outros · 0-500
  // anúncios"): faixa vira "2 a 3 contas" / "até 500"; "outros" some.
  const human = (key, v) => {
    const raw = String(v);
    const range = raw.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])];
      if (key === "accounts") return a <= 1 ? `${b} ${b === 1 ? "conta" : "contas"}` : `${a} a ${b} contas`;
      return a === 0 ? `até ${b}` : `${a} a ${b}`;
    }
    const plus = raw.match(/^(\d+)\+$/);
    if (plus) return `mais de ${plus[1]}${key === "accounts" ? " contas" : ""}`;
    if (key === "niche" && /^outr[oa]s?$/i.test(raw)) return "";
    return raw;
  };
  const label = (key) => {
    const v = lead?.[key];
    if (v == null || v === "") return "";
    const q = qs.find((x) => x.key === key);
    const opt = (q?.options || []).find((o) => o.value === v);
    return opt?.label ? String(opt.label) : human(key, v);
  };
  const parts = [];
  const accounts = label("accounts");
  const niche = label("niche");
  const listings = label("listings");
  if (accounts) parts.push(accounts.toLowerCase());
  if (niche) parts.push(niche.toLowerCase());
  if (listings) parts.push(`${listings.toLowerCase()} anúncios`);
  return parts.length ? parts.join(" · ") : "sua operação de marketplace";
}

// Copy calibrada na mineração do histórico real (ago/2026): a persona do
// número abre com "Oiii", não usa emoji digitado, referencia o cadastro e
// fecha com pergunta única. Oferta de 2 horários concretos é o padrão de
// agendamento mais usado do time.
// O 1º toque virou pergunta de DESCOBERTA (decisão do Leo, 23/08): pitch do
// ângulo que trouxe o lead + "isso ajudaria na sua operação?" — sem oferecer
// horário na abertura; a agenda entra na resposta seguinte, pelo cérebro,
// quando o lead engaja.
// Lead de AUTOPEÇAS que veio por dor de gestão (A-E) ouve a clonagem E o OEM
// junto (Leo, 23/08): o OEM entra como segundo benefício, sem virar o assunto.
export const isAutoPecas = (niche) => /auto\s*pe[çc]/i.test(String(niche || ""));

// ROTEIRO LEVER OEM (doc do Leo, 05/10/2026, "FLUXO ROBÔ AGENDAMENTO E
// CONFIRMAÇÃO LEVER OEM"): a abordagem do lead de OEM é fixa, sem nome do SDR
// e sem o resumo do diagnóstico. Mesmo corpo do template
// sdr_primeiro_toque_oem_v2 (janela fechada). As mensagens seguintes do
// roteiro vivem no sdr-brain.js (oem*Parts).
export function firstTouchOemText({ nome }) {
  return `Oiii${nome ? ` ${nome}` : ""}, tudo bem? Recebemos aqui seu interesse, com o Lever OEM você digita o código e recebe o anúncio completo, com fotos, título de 200 caracteres, descrição e compatibilidade, pronto para revisar e publicar no Mercado Livre e Shopee. Isso ajudaria na sua operação?`;
}

// ROTEIRO LEVER PRICE (copy alinhada com o Leo em 08/10/2026, no molde do
// OEM): abordagem fixa, sem nome do SDR e sem o resumo do diagnóstico. Mesmo
// corpo do template sdr_primeiro_toque_price (janela fechada). O pitch é dito
// UMA vez (aqui); M2/M3 só agendam e confirmam, pra não soar repetitivo.
export function firstTouchPriceText({ nome }) {
  return `Oiii${nome ? ` ${nome}` : ""}, tudo bem? Recebemos aqui seu interesse, com o Lever Price você cadastra uma vez só o custo, a margem e o imposto de cada produto e, a partir daí, tudo acontece de forma automática: a plataforma confere seus anúncios no Mercado Livre 24 horas por dia, a cada minuto, mantém seu lucro dentro do esperado e ainda coloca seus produtos nas melhores promoções do ML: relâmpago, campanhas como Black Friday e 10.10, rebate e, quando não tem nenhuma delas, cria a promoção do vendedor pra seu anúncio nunca ficar fora de oferta. Isso ajudaria na sua operação?`;
}

// Lead sem dor de anúncio que marcou 1 conta no formulário (R-133, Ana
// 10/12/2026): o multi-contas não é o caso dele, e a abertura pergunta a dor.
export const isOneAccount = (lead, pain) => !pain && String(lead?.accounts ?? "").trim() === "1";

export function firstTouchText({ nome, sdrName, resumo, pain = null, niche = "", oneAccount = false }) {
  if (pain?.mode === "oem") return firstTouchOemText({ nome });
  if (pain?.mode === "price") return firstTouchPriceText({ nome });
  const oi = nome ? `Oiii, ${nome}.` : "Oiii.";
  const eu = sdrName ? `${sdrName} falando, da LeverAds.` : "Aqui é da LeverAds.";
  if (oneAccount) return `${oi} ${eu} Recebi seu diagnóstico aqui: ${resumo}. Me conta, o que mais pesa hoje na sua operação: preço e margem, criação de anúncio ou outra coisa?`;
  // Lead de PRICE não leva o puxadinho do OEM: ele clicou num criativo de
  // preço, e somar um segundo produto na abertura dilui a única coisa que o
  // trouxe. Sem dor nenhuma o comportamento é o de antes (autopeças ouve o OEM).
  const oemSide = isAutoPecas(niche)
    ? " E pra autopeças, ela ainda cria o anúncio completo só com o código OEM: fotos, título, descrição e compatibilidade."
    : "";
  const pitch = `A LeverAds te ajuda a gerenciar múltiplas contas de Mercado Livre e Shopee de forma automática, com clonagem de anúncios, estoque, atendimento e edição em um lugar só.${oemSide} Isso ajudaria na sua operação hoje?`;
  return `${oi} ${eu} Recebi seu diagnóstico aqui: ${resumo}. ${pitch}`;
}

// Lembretes ancorados no callAt. `grace` = janela de disparo depois do ponto
// (poller de 60s + eventual downtime): passou dela, o passo não sai atrasado —
// lembrete de véspera chegando 3h depois soa robô quebrado.
// RÉGUA DE CONFIRMAÇÃO (Leo, 30/09/2026, ajustada pelo roteiro de 05/10): SEM
// véspera. Às 08:00 do dia da call sai a confirmação da manhã PRA TODO MUNDO
// que tem call no dia (pede a positiva); 2h antes o lembrete com o link; 10min
// antes o link de novo; 1h antes sem positiva vira alerta de ligação (seção
// 2b). Call até 10h30: a manhã cobre e o de 2h é pulado (nunca duas mensagens
// seguidas); o de 10min entrega o link. A chave "24h" some daqui mas continua
// LIDA (askedByBot/2b) pra call marcada antes da troca.
export const MORNING_REMINDER = "08:00";
const REMINDERS = [
  { key: "manha", beforeMs: 0, graceMs: 90 * MIN },
  { key: "2h", beforeMs: 2 * HOUR, graceMs: 30 * MIN },
  { key: "10min", beforeMs: 10 * MIN, graceMs: 8 * MIN },
];

// Véspera pede confirmação; o lembrete de 2h pede a POSITIVA (era 1h antes —
// Leo, 30/08: sai 2h antes pra dar tempo do silêncio virar ligação do SDR
// ainda antes da call; ver o alerta de ligação na seção 2b); o de 10min
// entrega o link. Tudo sem emoji, no tom da persona do número.
// LEMBRETE QUE PEDE AÇÃO (raio-x 17/09, 84 furos lidos): "ok" solto ao lembrete
// virou furo em 11 conversas e 33 nunca responderam; quem entrou disse algo
// concreto ("estou no aguardo do link"). O 2h pergunta por onde a pessoa vai
// entrar e já entrega o link quando ele existe; o 10min sempre leva o link, e
// sem link pede o ok pra mandar (nunca "te espero lá" sem lugar nenhum: ~22
// conversas ficaram sem o link no WhatsApp).
export const DEVICE_TIP = "Se for entrar pelo celular, vale ter um computador por perto: na tela grande você acompanha e entende melhor a demonstração.";
// ROTEIRO LEVER OEM (doc do Leo, 05/10/2026): textos fixos do lead de OEM.
// Manhã sem link (quem entrega é o de 2h); 2h e 10min com o link quando a
// sala existe (sem sala, pede o ok, como nos genéricos).
// A FOTO da confirmação da manhã (o documento traz a tela "É assim que ele
// fica no ar", um anúncio publicado pela ferramenta, entre o "tudo certo?" e o
// "Na reunião…"). Janela aberta: texto · foto · texto; janela fechada: template
// com cabeçalho de imagem (sdr_lembrete_manha_oem_img). O arquivo vive em
// src/assets (vai no container); o media id do número é cacheado em app_config
// por 25 dias (a Meta expira mídia em 30).
export const OEM_MORNING_IMAGE = {
  file: new URL("../assets/sdr/oem-anuncio-no-ar.jpg", import.meta.url),
  mime: "image/jpeg",
  filename: "oem-anuncio-no-ar.jpg",
};
export function oemMorningParts(nome, quando) {
  const bomDia = nome ? `Bom dia ${nome}, tudo bom?` : "Bom dia, tudo bom?";
  return [
    `${bomDia} Temos um horário reservado para ${quando}, tudo certo?`,
    "Na reunião vamos te mostrar na prática o passo a passo para criar anúncios completos em escala, explicar as funcionalidades da plataforma e tirar todas suas dúvidas. Posso contar com sua presença? Caso não consiga comparecer, me sinalize para liberar seu horário, por favor.",
  ];
}
// Manhã do lead de PRICE (08/10): único ponto do roteiro que relembra o que
// vai ser mostrado (podem ter passado dias desde a abordagem). Sem foto: o Leo
// ainda não mandou print do painel; quando mandar, entra como no OEM.
export function priceMorningParts(nome, quando) {
  const bomDia = nome ? `Bom dia ${nome}, tudo bom?` : "Bom dia, tudo bom?";
  return [
    `${bomDia} Temos um horário reservado para ${quando}, tudo certo?`,
    "Na reunião vamos te mostrar na prática como o Lever Price cuida do preço e das promoções dos seus anúncios, além de tirar todas suas dúvidas. Posso contar com sua presença? Caso não consiga comparecer, me sinalize para liberar seu horário, por favor.",
  ];
}
// Lembretes dos roteiros fixos (OEM e PRICE): a manhã é por produto; o de 2h
// e o de 10min só falam de horário e link, então os dois roteiros dividem o
// mesmo texto (e os mesmos templates *_oem na janela fechada).
function reminderTextOem(key, { nome, quando, link, script = "oem" }) {
  const voc = nome ? `${nome}, nossa` : "Nossa";
  if (key === "manha") return (script === "price" ? priceMorningParts(nome, quando) : oemMorningParts(nome, quando)).join(" ");
  if (key === "2h") {
    return link
      ? `${voc} conversa é ${quando}. O link pra entrar é este: ${link}. Qualquer imprevisto por favor me avise.`
      : `${voc} conversa é ${quando}. Me manda um ok por aqui que eu já te passo o link de acesso. Qualquer imprevisto por favor me avise.`;
  }
  if (key === "10min") {
    return link
      ? `${voc} conversa começa em 10 minutos! O link pra entrar é este: ${link}. Te esperamos lá!`
      : `${voc} conversa começa em 10 minutos! Me manda um ok que te passo o link de acesso agora. Te esperamos lá!`;
  }
  return null;
}
export function reminderText(key, { nome, quando, link, oem = false, script = "" }) {
  const mode = oem ? "oem" : script === "price" ? "price" : "";
  if (mode) { const t = reminderTextOem(key, { nome, quando, link, script: mode }); if (t) return t; }
  const oi = nome ? `Oi ${nome}!` : "Oi!";
  if (key === "24h") return `${oi} Confirmando nossa conversa ${quando}, tudo certo? Qualquer imprevisto me fala por aqui que eu remarco sem problema.`;
  // Manhã do dia da call (Leo, 30/09): mesmo pedido de positiva do 2h, com o
  // link quando a sala já existe.
  if (key === "manha") {
    const bomDia = nome ? `Bom dia ${nome}!` : "Bom dia!";
    return link
      ? `${bomDia} Nossa conversa é ${quando}, nosso especialista já separou o horário. O link pra entrar é este: ${link}. ${DEVICE_TIP} Me confirma por aqui que está tudo certo?`
      : `${bomDia} Nossa conversa é ${quando}, nosso especialista já separou o horário. ${DEVICE_TIP} Me manda um ok por aqui que eu já te passo o link de acesso, pode ser?`;
  }
  // O DE 2H É CURTO E DIFERENTE DA MANHÃ (Leo, 05/11): até então era o mesmo
  // corpo com outra saudação, e quem não respondeu de manhã recebia a mesma
  // mensagem de novo 2h antes (Junior, Max, Flavio, Gustavo…). A recomendação
  // do computador já foi na manhã; aqui só horário, link e o pedido de
  // positiva (que é o que alimenta o alerta de ligação, 2b). Lead que já
  // confirmou nem recebe este (seção 2, "confirmado").
  if (key === "2h") {
    const voc = nome ? `${nome}, nossa` : "Nossa";
    return link
      ? `${voc} conversa é ${quando}. O link pra entrar é este: ${link}. Consegue me confirmar por aqui?`
      : `${voc} conversa é ${quando}. Me manda um ok por aqui que eu já te passo o link de acesso, pode ser?`;
  }
  return link
    ? `${nome ? nome + ", nossa" : "Nossa"} conversa começa em 10 minutos! Link pra entrar: ${link}`
    : `${nome ? nome + ", nossa" : "Nossa"} conversa começa em 10 minutos! Me manda um ok que te passo o link de acesso agora.`;
}

// A mensagem de resgate é a que o time já usa e recupera no-show (mineração:
// "passei na nossa call no horário e não te encontrei, acontece!"), com os
// próximos horários reais na sequência.
// SEGUNDO toque do no-show (Leo, 24/08: "quando um cartão for sinalizado como
// no show, vamos entrar em contato para remarcar"): o 1º resgate sai na hora do
// furo; quem não respondeu ganha MAIS UMA tentativa no dia seguinte, agora com
// horário concreto na mão (oferta fechada converte mais que "me diz um
// horário"). Depois desse, o lead fica pro time — insistir mais vira chateação.
function rescue2Text({ nome, slots = [], now }) {
  const oi = nome ? `Oi ${nome},` : "Oi,";
  if (slots.length >= 2) return `${oi} consegui dois horários novos com nosso especialista: ${collapseSameDay(`${slotLabel(slots[0].at, now)} ou ${slotLabel(slots[1].at, now)}`)}. Qual fica melhor pra você?`;
  if (slots.length === 1) return `${oi} consegui um horário novo com nosso especialista, ${slotLabel(slots[0].at, now)}. Fica bom pra você?`;
  return `${oi} ainda dá tempo de remarcar nossa conversa. Me diz o melhor dia e período que eu vejo aqui na agenda.`;
}

// Cobrança da oferta sem resposta, na manhã seguinte (Leo, 30/09). Com os
// horários de ontem ainda livres, cobra por eles com o rótulo recalculado
// ("amanhã" virou "hoje"); se outro lead pegou, diz isso e oferece o par novo.
// 28/10: "Ficou X ou Y pra nossa conversa?" soava como combinado que não
// existiu (Janaina, luiz, Elson) e "já não estão mais livres" saía às 9h07
// sobre as 10h de HOJE, só porque a folga de 2h da oferta nova as escondia
// (Henrique, Ton, Eduardo, Sabrina: 4 de 5 sumiram). Agora: `kept` =
// "Ainda consigo…"; `reason: "past"` (a oferta já passou) = par novo sem
// desculpa; `reason: "busy"` (ocupado de verdade) = diz e oferece outro.
export function offerNudgeText({ nome, pair = [], kept = false, reason = "", now }) {
  const oi = `${now.getUTCHours() < 12 ? "Bom dia" : "Boa tarde"}${nome ? ` ${nome}` : ""}!`;
  const l = pair.map((s) => slotLabel(s.at, now));
  const dupla = l.length >= 2 ? collapseSameDay(`${l[0]} ou ${l[1]}`) : ""; // "hoje às 14h ou às 16h"
  if (kept) return l.length >= 2
    ? `${oi} Ainda consigo ${dupla}, qual fica melhor pra você?`
    : `${oi} Ainda consigo ${l[0]}, fica bom pra você?`;
  if (reason === "past") return l.length >= 2
    ? `${oi} Consigo ${dupla}, qual fica melhor pra você?`
    : `${oi} Consigo ${l[0]}, fica bom pra você?`;
  return l.length >= 2
    ? `${oi} Os horários de ontem já não estão mais livres, mas consigo ${dupla}, qual fica melhor pra você?`
    : `${oi} O horário de ontem já não está mais livre, mas consigo ${l[0]}, fica bom pra você?`;
}

// O robô é a Manuela (R-001), seja de quem for o card. Em 27/10 a campanha
// de backlog saiu "Aqui é a Ana" porque usava o nome do dono do lead, e a
// resposta do lead veio endereçada à Ana.
export function botPersona(users = []) {
  const u = (users || []).find((x) => x.id === "sdr" || x.id === SDR_AUTHOR || (Array.isArray(x.roles) && x.roles.includes("sdr") && !x.roles.includes("closer")));
  return firstName(u?.name) || "Manuela";
}

// Nome com que o robô fala NUM card: o do SDR (dono) do lead. Card que o
// próprio robô agendou tem o "Robô SDR" de dono (07/12/2026,
// shared/sdr-bot-user.js) e fala como a persona do robô: "Robô" nunca chega no
// lead. Sem dono: "" (quem chama decide o que dizer).
export function leadPersona(lead, users = []) {
  const owner = humanOwnerOf(lead);
  if (owner) return firstName((users || []).find((u) => u.id === owner)?.name);
  return lead?.owner ? botPersona(users) : "";
}

function rescueText({ nome, slots = [], now }) {
  const oi = nome ? `Oi ${nome},` : "Oi,";
  const base = `${oi} passei no nosso horário marcado e não te encontrei, acontece! Quer que eu remarque?`;
  if (slots.length >= 2) return `${base} Tenho ${collapseSameDay(`${slotLabel(slots[0].at, now)} ou ${slotLabel(slots[1].at, now)}`)} livres, me diz qual fica bom que eu já reservo.`;
  if (slots.length === 1) return `${base} Consigo te encaixar ${slotLabel(slots[0].at, now)}, fica bom?`;
  return `${base} Me diz um horário que fica bom pra você que eu já reservo.`;
}

// Resposta a um lembrete: o que é confirmação e o que precisa de gente.
// Remarcação/negativa é testada ANTES ("sim, mas preciso remarcar" é humano).
// 28/10 (Roberto): "podemos deixar pra outra semana?" não casava aqui e
// caía no AFFIRM_RX pelo "podemos": virou confirmação, link enviado e os
// lembretes seguiram em cima de quem pediu pra adiar.
// 24/11 (varredura das conversas em que gente assumiu): "Então vou ter que
// desmarcar por hj" (Roseli) casava no "vou" e virou confirmação + link;
// "tive que sair e não sei o horário de voltar, podemos pensar em amanhã à
// tarde" (Suel) casava no "podemos". O lembrete é do DIA da call: "amanhã",
// "mais tarde", "surgiu", "compromisso" na resposta são pedido de mudança.
const RESCHEDULE_RX = /desmarc|tive que sair|nao sei\b|surgiu|compromisso|nao estarei|\bamanha\b|mais tarde|outro horario|remarc|reagend|mudar|trocar|outro hor|outro dia|outra data|outra hora|outro momento|outra semana|proxima semana|semana que vem|semana seguinte|mais pra frente|(?:deixar|deixa|passar|passa|jogar|joga|empurrar) pra|adiar|cancel|imprevisto|viagem|viajando|nao vou|nao consigo|nao conseguirei|nao vai dar|nao poss/;
// Lead avisando que a conversa JÁ está rolando (ou já rolou): o lembrete que
// vem depois disso só faz o robô parecer desligado do que está acontecendo.
const IN_CALL_RX = /\bna sala\b|na (reuniao|chamada)\b|ja (conversamos|conversei|falei|estou|entrei)|estou (conversando|falando com)|entrei na/;
// "Pode", "vou", "tá bom", "no aguardo", "a caminho" entraram no raio-x de
// 30/09: eram respostas positivas de verdade que viravam alerta "não entendi"
// (~40 falsos positivos em 58 alertas), e o carimbo do alerta calava o aviso
// de ligação.
const AFFIRM_RX = /(^|\s)(sim|confirmo|confirmad[oa]|pode ser|pode sim|pode|podemos|combinado|fechado|fechou|show|beleza|blz|ok|okay|claro|com certeza|certo|perfeito|top|bora|estarei|vou estar|vou|isso|ta bom|tudo certo|tudo bem sim|positivo|uhum|aham|aguardo|no aguardo|a caminho|estou indo|entrando|vou entrar|pode deixar|tamo junto|maravilha|otimo|serve)(\s|[!.,)]|$)/;
// Reação com emoji "positivo" confirma; reação que não dá pra ler é só um ack.
const REACTION_YES_RX = /[👍✅❤🙏👌🤝💪🙌]/u;
export function classifyReminderReply(text) {
  const raw = String(text || "");
  const t = norm(raw);
  if (!t.trim()) return "other";
  if (raw.startsWith("[reaction]")) return REACTION_YES_RX.test(raw) ? "confirm" : "ack";
  if (AUTO_REPLY_RX.test(raw)) return "auto";
  if (RESCHEDULE_RX.test(t)) return "reschedule";
  // PERGUNTA NÃO É CONFIRMAÇÃO (19/11, Johnny: "A gente trabalha com
  // rolamentos serve pra vc?" casava no "serve" e recebeu "Perfeito, o link pra
  // entrar é este"). A pergunta de cortesia ("tudo bem?", "e você?") não conta.
  // Fala longa só confirma se a positiva vem logo no começo: positiva perdida
  // no meio de uma explicação é assunto pra gente (alerta), não um ok.
  const semCortesia = t.replace(/\b(?:tudo|td) (?:bem|bom|certo|joia)\s*\?|\be (?:voce|vc|vcs|voces|ai|tu)\s*\?|\bcomo (?:vai|esta|vc esta|voce esta)\s*\?|\b(?:bom dia|boa tarde|boa noite)\s*\?/g, " ");
  if (semCortesia.includes("?")) return "other";
  const words = semCortesia.trim().split(/\s+/).filter(Boolean);
  // "bom dia..ok." (23/11, Fabio): pontuação colada não esconde a positiva.
  const positive = AFFIRM_RX.test(t) || AFFIRM_RX.test(t.replace(/[.,;!]+/g, " ")) || raw.includes("👍") || raw.includes("✅");
  if (positive && words.length > 14 && !AFFIRM_RX.test(words.slice(0, 8).join(" "))) return "other";
  if (positive) return "confirm";
  if (GREETING_ONLY_RX.test(t.trim())) return "greeting";
  return "other";
}

export function makeSdrRunner({ repo, whatsapp: wa, autoCallMeet = null, log = console, now = () => new Date() } = {}) {
  // Templates APROVADOS (só o nome importa aqui) com cache de 5 min — sem a
  // permissão de management no token, segue sem templates (o primeiro toque de
  // quem não escreveu espera a aprovação; o resto do motor funciona igual).
  let tplCache = { at: 0, names: null };
  async function approvedNames() {
    if (tplCache.names && Date.now() - tplCache.at < 5 * 60_000) return tplCache.names;
    let names = new Set();
    try {
      const wabaId = await resolveWabaId(repo, wa);
      if (wabaId) names = new Set((await wa.listTemplates(wabaId)).map((t) => t.name));
    } catch { /* fail-open: sem listagem, sem template */ }
    tplCache = { at: Date.now(), names };
    return names;
  }

  const stampLog = async (lead, patch) =>
    repo.update("leads", lead.id, { sdrLog: { ...(lead.sdrLog || {}), ...patch } });

  // A mensagem é gravada com o RELÓGIO DO RUNNER (`now`), não com o do
  // processo: é ele que o passe barato da escada compara com o lastAt da
  // conversa, e nos testes o relógio é injetado.
  async function sendText({ phone, text, phoneId, saas, leadId }) {
    const { messageId } = await wa.sendText(phone, text, { phoneId });
    await recordMessage(repo, { id: messageId, phone, direction: "out", text, status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas, leadId, at: now().toISOString(), via: "flow" });
    // Mensagem do robô = lead sendo qualificado: novo ganha o toque, contato
    // vai pra qualificação; lembrete de call e resgate de no-show são no-op.
    await onOutboundMessage(repo, leadId, { author: SDR_AUTHOR, text: "1º toque do SDR" });
    return messageId;
  }
  async function sendTemplate({ phone, name, params, phoneId, saas, leadId, moveCard = true, headerImageId = "" }) {
    const components = [];
    // Cabeçalho de IMAGEM (template da manhã do OEM): o media id do número.
    if (headerImageId) components.push({ type: "header", parameters: [{ type: "image", image: { id: headerImageId } }] });
    if (params.length) components.push({ type: "body", parameters: params.map((t) => ({ type: "text", text: String(t || "") })) });
    const { messageId } = await wa.sendTemplate(phone, name, "pt_BR", components, { phoneId });
    const rendered = (TEMPLATE_BODY[name] || name).replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => params[Number(n) - 1] || "");
    await recordMessage(repo, { id: messageId, phone, direction: "out", text: rendered, status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas, leadId, at: now().toISOString(), via: "flow" });
    // moveCard=false: campanha de resgate não mexe no card no ENVIO — o card
    // anda quando o lead RESPONDER (fluxo do inbound), senão a Nutrição
    // esvaziaria na rajada sem nenhum lead ter falado nada.
    if (moveCard) await onOutboundMessage(repo, leadId, { author: SDR_AUTHOR, text: "1º toque do SDR" });
    return messageId;
  }

  // Foto solta na conversa (janela aberta), gravada no inbox como mídia.
  async function sendImage({ phone, mediaId, phoneId, saas, leadId }) {
    const { messageId } = await wa.sendMedia(phone, { kind: "image", mediaId }, { phoneId });
    await recordMessage(repo, { id: messageId, phone, direction: "out", text: "", status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas, leadId, at: now().toISOString(), media: { kind: "image", id: mediaId, mime: OEM_MORNING_IMAGE.mime, filename: OEM_MORNING_IMAGE.filename }, via: "flow" });
    return messageId;
  }
  // Media id da foto da manhã do OEM no número: sobe uma vez e reusa por 25
  // dias (a Meta expira em 30). Chave por produto e número.
  const OEM_MEDIA_TTL_MS = 25 * DAY;
  async function oemMorningMediaId({ phoneId, saas }) {
    if (!wa.uploadMedia || !wa.sendMedia) return "";
    const id = `sdr_oem_media_${saas}_${phoneId || "default"}`;
    const cur = await repo.get("app_config", id).catch(() => null);
    if (cur?.mediaId && now().getTime() - Date.parse(cur.at || "") < OEM_MEDIA_TTL_MS) return cur.mediaId;
    const buffer = await readFile(OEM_MORNING_IMAGE.file);
    const mediaId = await wa.uploadMedia(buffer, { mime: OEM_MORNING_IMAGE.mime, filename: OEM_MORNING_IMAGE.filename, phoneId });
    if (!mediaId) return "";
    const next = { id, saas, mediaId, at: now().toISOString() };
    if (cur) await repo.update("app_config", id, next); else await repo.create("app_config", next);
    return mediaId;
  }

  // Saúde do número pra campanha em massa (resgate do backlog, reativação de
  // sexta): número sinalizado ou com qualidade caída, template vermelho, ou o
  // DISJUNTOR (a Meta recusando entrega acima do limiar nas últimas 2h, o
  // primeiro sinal de excesso; o alerta chama o time uma vez). true = parar.
  async function campaignBlocked({ product, cfg, tpls, nowMs, nowIso, label }) {
    // Sinais DE ENVIO. A violação antiga da CONTA (ligações, removidas em
    // 22/08) não trava a campanha: ela já aparece na régua de saúde do inbox.
    const health = await getWaHealth(repo).catch(() => null);
    const tplQ4 = (n) => String(health?.templates?.[n]?.quality || "").toUpperCase();
    const numQ = String(health?.number?.quality || "").toUpperCase();
    if (String(health?.number?.event || "").toUpperCase() === "FLAGGED"
      || numQ === "RED" || numQ === "YELLOW" || tpls.some((n) => tplQ4(n) === "RED")) {
      log.warn?.({ saas: product.id, numQ }, `sdr: ${label} pausado (número sinalizado/qualidade caída ou template vermelho)`);
      return true;
    }
    const since2h = new Date(nowMs - 2 * HOUR).toISOString();
    const recent = await repo.listWhere("wa_messages", { at: { gte: since2h } }, { fields: ["author", "status", "at"] }).catch(() => []);
    const mine = recent.filter((m) => m.author === SDR_AUTHOR);
    const failed = mine.filter((m) => m.status === "failed").length;
    const failPct = mine.length ? Math.round((100 * failed) / mine.length) : 0;
    if (!(mine.length >= cfg.backlogRescueMinSample && failPct >= cfg.backlogRescueMaxFailPct)) return false;
    log.warn?.({ saas: product.id, failPct, sample: mine.length }, `sdr: DISJUNTOR — ${label} pausado por taxa de falha`);
    if (!(await repo.get("app_config", `sdr_backlog_breaker_${product.id}`).catch(() => null))) {
      await repo.create("app_config", { id: `sdr_backlog_breaker_${product.id}`, at: nowIso, failPct, sample: mine.length }).catch(() => {});
      await raiseAlert(repo, { id: "campanha", phone: "", name: "Campanha de resgate", saas: product.id }, {
        text: `DISJUNTOR: ${label} pausado · ${failPct}% das mensagens do robô falharam nas últimas 2h (${failed}/${mine.length}) · confira a saúde do número antes de religar`,
      }).catch(() => {});
    }
    return true;
  }

  let lastVideoRenewMs = 0;
  async function tick() {
    if (!wa?.configured) return null;
    const at = now();
    const nowMs = at.getTime();
    const nowIso = at.toISOString();
    const wnow = wallNow(at);
    const products = await repo.list("products");
    const active = products
      .map((p) => ({ product: p, cfg: sdrBotConfig(p) }))
      .filter((x) => x.cfg);
    if (!active.length) return null;
    // Vídeos explicativos que o robô envia (sdr-video.js): renova o media id
    // antes de a Meta expirar. Uma checagem a cada 6h basta.
    if (nowMs - lastVideoRenewMs > 6 * HOUR) {
      lastVideoRenewMs = nowMs;
      for (const { product } of active) await renewVideos(repo, wa, { saas: product.id, now: at, log }).catch(() => 0);
    }

    const anyPhone = products.some((p) => p.waPhoneId);
    const [users, allLeads] = await Promise.all([repo.list("users"), repo.list("leads")]);
    const humanIds = new Set(users.map((u) => u.id));
    // Quem pode ser a dona de um lead (sdr-team.js): papel de SDR no produto.
    const isSdr = (id, saas) => users.some((u) => u.id === id && Array.isArray(u.roles) && u.roles.includes("sdr") && (!u.saas || u.saas === saas));
    // Leads que a reativação de sexta (5) tocou neste ciclo: o resgate do
    // backlog (4) roda depois, com a lista do começo do ciclo, e não os vê.
    const fridayNow = new Set();
    const stats = { firstTouch: 0, secondTouch: 0, ladder: 0, nurtured: 0, offerNudge: 0, reminders: 0, ringAlerts: 0, overdue: 0, rescue: 0, rescue2: 0, backlogRescue: 0, skipped: 0 };
    let sends = 0;
    const CAP = 25; // teto por ciclo: rajada nunca vira metralhadora

    for (const { product, cfg } of active) {
      // Mesma resolução de número das rotas: número do produto; multi-número
      // ativo sem número próprio = bloqueia; legado single-tenant = env.
      const phoneId = product.waPhoneId || (anyPhone ? null : undefined);
      if (phoneId === null || !wa.configured(phoneId)) continue;
      const leads = allLeads.filter((l) => l.saas === product.id);
      const enabledMs = cfg.enabledAt ? Date.parse(cfg.enabledAt) : 0;
      const eligible = (l) =>
        (!l.internal || cfg.conversationTest) && !l.formExit && !l.disqualified &&
        !l.whatsappOptOut && !l.whatsappInvalid && !l.sdrOff && digits(l.waPhone || l.phone);
      // Cada frente roda pro lead quando a chave DELA está ligada (produção)
      // OU quando é lead interno com o modo teste ligado — assim o test-drive
      // cobre a jornada inteira mesmo com a produção toda desligada.
      const passOn = (flag, l) => flag || (cfg.conversationTest && l.internal);
      // ÍNDICE DE CONVERSAS pro passe barato (uma leitura por ciclo, ~2k
      // linhas): lastAt/lastDir/lastOutAuthor/lastText bastam pra escada (1c)
      // e pra cobrança da oferta (1e) descartarem quem não está na vez sem
      // abrir a conversa.
      const threads = await repo.listWhere("wa_threads", { saas: product.id }).catch(() => []);
      const threadByLead = new Map(), threadByKey = new Map();
      for (const t of threads) {
        if (t.leadId) threadByLead.set(t.leadId, t);
        const k = waMatchKey(t.phone || t.id);
        if (k) threadByKey.set(k, t);
      }
      const threadOf = (l) => threadByLead.get(l.id) || threadByKey.get(waMatchKey(l.waPhone || l.phone)) || null;

      // ── 0. Toques do agente externo (SDR proativo, sdr-agent-touch.js) ───
      // Roda ANTES das outras frentes: o toque que substitui um lembrete fixo
      // reserva o passo neste mesmo ciclo, antes de a seção 2 olhar pra ele, e
      // a reativação em curso cala o 2º toque, a escada e a cobrança da oferta.
      // Falhou o ciclo dos toques: nada fica reservado e o motor segue como antes.
      let touchRecs = null;
      if (cfg.agentTouch || cfg.agentTouchLeads.length) {
        try {
          const run = await runAgentTouches({
            repo, product, cfg, leads, humanIds, threadOf, listMessages, now: at, approvedNames, log,
            sendTemplate: (args) => sendTemplate({ ...args, phoneId, saas: product.id }),
          });
          touchRecs = run.byLead;
          sends += run.stats.templates;
          stats.agentTouches = run.stats;
        } catch (err) {
          log.warn?.({ saas: product.id, err: err.message }, "sdr: ciclo dos toques do agente falhou");
        }
      }
      // Reativação do agente em curso (ou ainda por sair) pra este lead. "Por
      // sair" é o PLANO dizer que ela vem: lead com oferta do agente que não
      // ganha reativação (já faltou uma vez, saiu da qualificação) segue com o
      // 2º toque, a escada e a cobrança de sempre, senão ficaria sem nenhum.
      const reactHolds = (l) => !!touchRecs && touchOn(cfg, l) && (inReactivation(touchRecs.get(l.id) || [], l, nowMs)
        || (!!l.sdrLog?.agentOfferAt && touchPlan({ lead: l, product, recs: touchRecs.get(l.id) || [], nowMs }).some((t) => t.tipo === "reativacao_1")));

      // ── 1. Primeiro toque ────────────────────────────────────────────────
      if (cfg.firstTouch || cfg.conversationTest) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.firstTouch, lead)) continue;
          const created = Date.parse(lead.createdAt || "");
          if (!Number.isFinite(created)) continue;
          if (enabledMs && created < enabledMs) continue; // backlog é fila humana
          // HORÁRIO DAS SDRs (R-125, Leo 07/12): o robô segura o 1º toque uns
          // minutos (3) pra uma pessoa ligar ou escrever primeiro.
          const teamNow = isTeamTime(cfg, nowMs);
          const touchDelayMin = teamNow ? Math.max(cfg.firstTouchDelayMin, cfg.teamFirstTouchMin) : cfg.firstTouchDelayMin;
          if (nowMs - created < touchDelayMin * MIN) continue;
          if (nowMs - created > cfg.freshHours * HOUR) continue;
          if (kindOf(product, lead.stage || firstStage(product)) !== "novo") continue;
          if (isWonLead(product, lead)) continue;
          if (lead.sdrLog?.firstTouchAt) continue;
          if ((Number(lead.sdrLog?.firstTouchTries) || 0) >= 3) continue;
          // PESSOA PEGOU O LEAD PELO CRM NOVO (R-126): escreveu ou falou com ele
          // por ligação. O 1º contato foi dela; o robô não fala por cima.
          if (cfg.teamHours && teamEngagedSince(lead, created)) {
            await stampLog(lead, { firstTouchAt: nowIso, firstTouchVia: "human" });
            continue;
          }
          // Discou sem atender, ou pegou no Aeroporto: espera os minutos do lead
          // novo (10); ninguém falou com ele até lá, o robô assume (R-125).
          if (cfg.teamHours && teamTouchedSince(lead, created) && nowMs - created < cfg.teamNewLeadMin * MIN) continue;

          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          let hasOut = false, windowOpen = false;
          if (thread) {
            const msgs = await listMessages(repo, thread.id);
            hasOut = msgs.some((m) => m.direction === "out");
            const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
            windowOpen = windowOpenAt(msgs, nowMs);
            // Lead do agente SDR externo que JÁ escreveu: a resposta dele é do
            // agente e sai em ~1 min. O 1º toque espera 10 min pra não chegar
            // junto; se o agente não respondeu até lá, o toque sai como sempre.
            // No horário das SDRs o agente responde no fim da espera do lead
            // novo (R-125): o toque sai antes dela (os 3 min de quem ninguém
            // pegou) ou 10 min depois, nunca junto.
            if (!hasOut && lastIn && agentOwns(cfg, lead)) {
              const inMs = Date.parse(lastIn.at || 0) || 0;
              const agentAt = teamNow ? Math.max(inMs, created + cfg.teamNewLeadMin * MIN) : inMs;
              if (nowMs >= agentAt - MIN && nowMs - agentAt < 10 * MIN) continue;
            }
          }
          if (hasOut) { // gente (ou o fluxo de ligação) já falou: não fala por cima
            await stampLog(lead, { firstTouchAt: nowIso, firstTouchVia: "human" });
            continue;
          }
          const nome = greetName(lead.name);
          const sdrName = botPersona(users);
          const resumo = leadDigest(product, lead);
          const to = thread?.phone || phone;
          const pain = leadPainFocus(product, lead);
          const oneAccount = isOneAccount(lead, pain);
          try {
            let via;
            if (windowOpen) {
              await sendText({ phone: to, text: firstTouchText({ nome, sdrName, resumo, pain, niche: lead.niche, oneAccount }), phoneId, saas: product.id, leadId: lead.id });
              via = "text";
            } else {
              const names = await approvedNames();
              // Template POR DOR (multi × OEM); o v2 genérico cobre enquanto o
              // específico não estiver aprovado. Sem nenhum aprovado, espera.
              // OEM (roteiro de 05/10): o v2 só com nome utilizável (o corpo é
              // "Oiii {{1}}, tudo bem?"); senão o v1, que aceita o fallback.
              // PRICE (roteiro de 08/10): mesma regra do nome; sem nome ou sem
              // aprovação cai nos genéricos (melhor um toque geral que nenhum).
              const prefs = pain?.mode === "oem"
                ? [nome ? cfg.templates.firstTouchOem : "", cfg.templates.firstTouchOemV1, cfg.templates.firstTouch]
                : pain?.mode === "price"
                  ? [nome ? cfg.templates.firstTouchPrice : "", cfg.templates.firstTouchMulti, cfg.templates.firstTouch]
                  : [oneAccount ? cfg.templates.firstTouchOneAccount : "", cfg.templates.firstTouchMulti, cfg.templates.firstTouch];
              const tplName = prefs.filter(Boolean).find((n) => names.has(n)) || null;
              if (!tplName) { stats.skipped++; continue; }
              // Parâmetros pelo corpo do template (o v2 do OEM só leva o nome).
              const nParams = (TEMPLATE_BODY[tplName]?.match(/\{\{\s*\d+\s*\}\}/g) || []).length || 3;
              await sendTemplate({ phone: to, name: tplName, params: [nome || "tudo bem", sdrName || "o time", resumo].slice(0, nParams), phoneId, saas: product.id, leadId: lead.id });
              via = "template";
            }
            sends++; stats.firstTouch++;
            await stampLog(lead, { firstTouchAt: nowIso, firstTouchVia: via });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: primeiro toque falhou");
            await stampLog(lead, { firstTouchTries: (Number(lead.sdrLog?.firstTouchTries) || 0) + 1, firstTouchError: String(err.message || err).slice(0, 200) });
          }
        }
      }

      // ── 1b. Segundo toque: 1º toque há 24h sem NENHUMA resposta ──────────
      // Re-toque ÚNICO a partir de 24h do 1º, com a retomada que a Manuela já
      // manda na mão. Lead que respondeu qualquer coisa fica de fora (a
      // conversa é do cérebro/humano); humano que já falou também trava.
      // Só em HORÁRIO COMERCIAL (Leo, 24/08): o 1º toque é 24/7, então as 24h
      // herdam a hora dele — lead das 23h levaria a retomada às 23h do dia
      // seguinte. Fora do expediente o toque espera a régua do business-hours
      // (a mesma do fluxo de ligação e do plantão); o teto é 96h porque 24h
      // completadas na quinta à noite só viram expediente na segunda de manhã
      // (~86h depois do 1º toque) — com 72h esses leads perderiam a retomada.
      if ((cfg.secondTouch || cfg.conversationTest) && isBusinessHours(product, at)) {
        let secondTouchNow = 0;
        for (const lead of leads) {
          if (sends >= CAP || secondTouchNow >= SECOND_TOUCH_PER_TICK) break;
          if (!eligible(lead) || !passOn(cfg.secondTouch, lead)) continue;
          if (callbackPending(lead, nowMs)) continue; // retorno combinado: espera o dia (R-121)
          if (reactHolds(lead)) continue;             // a reativação do agente cuida deste lead (seção 0)
          const t0 = Date.parse(lead.sdrLog?.firstTouchAt || "");
          if (!Number.isFinite(t0)) continue;
          if (lead.sdrLog?.firstTouchVia === "human") continue; // 1º toque foi gente: fila humana
          if (lead.sdrLog?.secondTouchAt || lead.sdrLog?.backlogRescueAt || lead.sdrLog?.sendFailedAlertAt) continue;
          // Pessoa falou com o lead pelo CRM novo depois do 1º toque, ou é a
          // dona dele agora: a retomada é a diária dos dias dela (R-127).
          if (cfg.teamHours && (teamEngagedSince(lead, t0) || teamWindow(lead, nowMs, cfg))) continue;
          // JITTER + TETO POR CICLO (Leo, 24/08). O 1º toque saiu em lote (o
          // liga-geral tocou 9 leads no mesmo segundo), então as 24h cravadas
          // devolviam o MESMO lote, a mesma frase, no mesmo segundo — e a Meta
          // bloqueou 3 dos 9 na hora por frequência ("healthy ecosystem
          // engagement"). Rajada idêntica e simultânea é assinatura de spam.
          // O atraso é derivado do id do lead: estável entre ciclos (não fica
          // sorteando a cada tick) e diferente por lead.
          if (nowMs - t0 < 24 * HOUR + jitterMs(lead.id) || nowMs - t0 > SECOND_TOUCH_MAX_MS) continue;
          const kind = kindOf(product, lead.stage || firstStage(product));
          // Colunas de dia (Dia 2..7) entram: desde 06/11 a mensagem do lead não
          // tira o card da cadência, então a conversa recente mora nelas.
          if (!["novo", "qualificacao"].includes(kind) && !NOMES_DIAS.includes(lead.stage)) continue;
          if (isWonLead(product, lead) || lead.callAt) continue;
          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          if (thread) {
            const msgs = await listMessages(repo, thread.id);
            // "Nenhuma resposta" = nada do lead DEPOIS do 1º toque (raio-x
            // 17/09): a mensagem pronta do form chega ANTES da nossa e não é
            // resposta; contar ela como hasIn deixava 98 dos 152 leads sem
            // resposta fora do 2º toque.
            if (msgs.some((m) => m.direction === "in" && Date.parse(m.at || 0) > t0)) continue;
            const lastOut = [...msgs].reverse().find((m) => m.direction === "out");
            if (lastOut && lastOut.author && lastOut.author !== SDR_AUTHOR) continue; // humano já falou
          }
          // Lead nunca escreveu = janela fechada por definição: só template.
          // VARIAÇÃO: com mais de um template de retomada aprovado, o lote deixa
          // de ser a mesma frase pra todo mundo (o lead escolhido é sempre o
          // mesmo, pelo id, então re-tentativa não troca o texto no meio).
          const names = await approvedNames();
          const variants = [...new Set([cfg.templates.secondTouch, ...cfg.templates.secondTouchVariants])].filter((n) => names.has(n));
          if (!variants.length) { stats.skipped++; continue; }
          const tplRetomada = variants[hashInt(lead.id) % variants.length];
          const nome = greetName(lead.name);
          try {
            await sendTemplate({ phone: thread?.phone || phone, name: tplRetomada, params: [nome || "de novo"], phoneId, saas: product.id, leadId: lead.id });
            sends++; stats.secondTouch++; secondTouchNow++;
            await stampLog(lead, { secondTouchAt: nowIso });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: segundo toque falhou");
            await stampLog(lead, { secondTouchError: String(err.message || err).slice(0, 200) });
          }
        }
      }

      // ── 1h. Retomada diária nos dias da SDR (Leo, 07/12/2026, R-127) ─────
      // Enquanto uma pessoa é a dona do lead (7 dias úteis desde que escreveu
      // ou falou com ele, sdr-team.js), o robô reabre a conversa PRA ELA uma vez
      // por dia útil, a partir das 9h, quando o lead não respondeu a última
      // mensagem. Sempre por template (a janela de 24h quase sempre fechou),
      // revezando os textos aprovados, nunca o mesmo do dia anterior. Não mexe
      // no card nem no dono: quem responde volta pra SDR, e o robô volta a
      // esperar os 30 min dela (R-125).
      if (cfg.dailyRetomada && cfg.teamHours && isBusinessDay(nowMs)) {
        const hBrt = wnow.getUTCHours() + wnow.getUTCMinutes() / 60;
        const options = hBrt >= 9 && hBrt < 12
          ? cfg.templates.dailyRetomada.filter((n) => (TEMPLATE_BODY[n] || "").includes("{{1}}"))
          : [];
        const approved = options.length ? await approvedNames() : new Set();
        const usable = options.filter((n) => approved.has(n));
        const today = brtDay(nowMs);
        const dayId = `sdr_daily_retomada_${product.id}`;
        let drec = usable.length ? await repo.get("app_config", dayId).catch(() => null) : null;
        if (usable.length && !drec) drec = await repo.create("app_config", { id: dayId, day: today, sent: 0 });
        else if (drec && drec.day !== today) { drec = { ...drec, day: today, sent: 0 }; await repo.update("app_config", dayId, { day: today, sent: 0 }); }
        let quota = drec ? Math.max(0, cfg.dailyRetomadaPerDay - (Number(drec.sent) || 0)) : 0;
        let dailyNow = 0;
        for (const lead of usable.length ? leads : []) {
          if (sends >= CAP || quota <= 0 || dailyNow >= DAILY_RETOMADA_PER_TICK) break;
          if (!eligible(lead) || !passOn(cfg.dailyRetomada, lead)) continue;
          const win = teamWindow(lead, nowMs, cfg);
          if (!win) continue;
          const daily = lead.sdrLog?.dailyRetomada || {};
          if (daily.lastAt && brtDay(Date.parse(daily.lastAt)) === today) continue;
          // O dia em que ela pegou o lead não conta: começa no dia seguinte.
          if (brtDay(win.fromMs) === today) continue;
          // Hora espalhada pelo id (rajada idêntica é assinatura de spam, 1b).
          if (hBrt < 9 + (hashInt(lead.id) % 60) / 60) continue;
          if (callbackPending(lead, nowMs) || reactHolds(lead)) continue;
          if (isWonLead(product, lead)) continue;
          const callMs = lead.callAt ? Date.parse(brtToIso(lead.callAt)) : NaN;
          if (Number.isFinite(callMs) && callMs > nowMs) continue; // call marcada: é a régua da confirmação
          // Só onde ela ainda tenta agendar: cadência, qualificação e o no-show
          // passado a ela. Nutrição e Desqualificado = ela encerrou.
          const kind = kindOf(product, lead.stage || firstStage(product));
          if (!(["novo", "qualificacao"].includes(kind) || NOMES_DIAS.includes(lead.stage) || isNoShowStage(lead.stage))) continue;
          // No-show só depois de passado a ela (3c) ou de uma pessoa assumir o
          // furo: antes disso quem tenta remarcar é o robô (3, R-128).
          if (isNoShowStage(lead.stage)) {
            const nlog = lead.sdrLog || {};
            if (nlog.noshowFor !== lead.stageSince) continue;
            if (nlog.noshowHandoffFor !== lead.stageSince && nlog.noshowVia !== "human") continue;
          }
          const thread = threadOf(lead) || await findThreadByPhone(repo, lead.waPhone || lead.phone);
          const msgs = thread ? await listMessages(repo, thread.id) : [];
          const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
          const lastOutMs = Math.max(
            Date.parse([...msgs].reverse().find((m) => m.direction === "out")?.at || "") || 0,
            personOutMs(lead, [], humanIds),
          );
          // O lead falou por último: a vez é da SDR, não de retomada.
          if (lastIn && Date.parse(lastIn.at || 0) >= lastOutMs) continue;
          // Alguém (pessoa ou robô) já falou com ele hoje.
          if (lastOutMs && brtDay(lastOutMs) === today) continue;
          // Disse que não quer: quem decide o card é ela.
          const lastReal = lastRealReply(msgs);
          if (lastReal && NO_INTEREST_RX.test(plainReply(lastReal.transcript || lastReal.text || ""))) continue;
          // Sem nome pra chamar, só a retomada de sempre ("Oiii de novo, tudo
          // bem?"): os textos novos põem o nome no meio da frase.
          const nome = greetName(lead.name);
          const choices = nome ? usable : usable.filter((name) => name === cfg.templates.secondTouch);
          const n = Number(daily.n) || 0;
          const turn = choices.length ? [...choices.slice(n % choices.length), ...choices.slice(0, n % choices.length)] : [];
          // Nunca o mesmo texto do dia útil anterior: o lead sem nome, que só
          // tem um, leva a retomada dia sim, dia não.
          const lastDailyMs = Date.parse(daily.lastAt || "");
          const tpl = turn.find((name) => name !== daily.template)
            || (choices.length && Number.isFinite(lastDailyMs) && businessDayIndex(lastDailyMs, nowMs) >= 3 ? choices[0] : null);
          if (!tpl) continue;
          try {
            await sendTemplate({ phone: thread?.phone || digits(lead.waPhone || lead.phone), name: tpl, params: [nome || "de novo"], phoneId, saas: product.id, leadId: lead.id, moveCard: false });
            sends++; quota--; dailyNow++; stats.dailyRetomada = (stats.dailyRetomada || 0) + 1;
            drec = { ...drec, sent: (Number(drec.sent) || 0) + 1 };
            await repo.update("app_config", dayId, { day: drec.day, sent: drec.sent });
            await stampLog(lead, { dailyRetomada: { n: n + 1, lastAt: nowIso, template: tpl, window: win.from } });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: retomada diária falhou");
            await stampLog(lead, { dailyRetomada: { ...daily, lastAt: nowIso, error: String(err.message || err).slice(0, 200) } });
          }
        }
      }

      // ── 1c. Escada de retomada até o corte (Leo, 26/08) ──────────────────
      // Dois públicos, porque na campanha de 25/08 quem JÁ tinha respondido
      // alguma vez converteu 18,3% contra 13,9% de quem nunca falou:
      //
      //   FRIO  (nunca respondeu nada): 1º toque · +24h (seção 1b) · +5d
      //         ENCERRAMENTO. Fecha o ciclo de Qualificando em 7 dias.
      //   MORNO (respondeu e sumiu): relógio conta da ÚLTIMA MENSAGEM DELE e
      //         ZERA toda vez que ele volta a falar · +3d · +8d · +13d
      //         ENCERRAMENTO. Um degrau a mais e mais espaçado: ele vale mais
      //         e já teve conversa de verdade, então não se cobra a cada dia.
      //
      // O último degrau é sempre a mensagem de encerramento, não uma quarta
      // cobrança: ela dá permissão pro não e é o que separa quem estava só
      // ocupado de quem morreu. Sem resposta depois dela, a seção 1d manda o
      // card pra Nutrição.
      if ((cfg.ladder || cfg.conversationTest) && isBusinessHours(product, at)) {
        // Teto DIÁRIO em app_config (sobrevive a restart, igual à campanha).
        const ymdL = `${wnow.getUTCFullYear()}-${String(wnow.getUTCMonth() + 1).padStart(2, "0")}-${String(wnow.getUTCDate()).padStart(2, "0")}`;
        const ladderId = `sdr_ladder_${product.id}`;
        let lrec = await repo.get("app_config", ladderId).catch(() => null);
        if (!lrec) lrec = await repo.create("app_config", { id: ladderId, day: ymdL, sent: 0 });
        else if (lrec.day !== ymdL) { lrec = { ...lrec, day: ymdL, sent: 0 }; await repo.update("app_config", ladderId, { day: ymdL, sent: 0 }); }
        let dayQuota = Math.max(0, cfg.ladderPerDay - (Number(lrec.sent) || 0));

        const names = await approvedNames();
        // Degrau → template. O último é sempre o encerramento; antes dele vêm
        // a retomada da Manuela e a de novidades, ambas já aprovadas.
        // Quem JÁ levou o 2º toque (seção 1b, o mesmo "Vamos retomar nossa
        // conversa") não ouve a mesma frase de novo no degrau 0: em 8
        // conversas lidas no raio-x de 30/09 a retomada saiu idêntica duas
        // vezes, com 3 dias de intervalo. Pra esse lead o degrau 0 já é o de
        // novidades, e a escada encurta um degrau (ver `steps`).
        const stepTemplate = (step, steps, lead) => step >= steps.length - 1
          ? cfg.templates.ladderBreakup
          : (step === 0 && !lead?.sdrLog?.secondTouchAt ? cfg.templates.secondTouch : cfg.templates.backlogRescueNutri);

        const minStepMs = Math.min(cfg.ladderColdDays, ...cfg.ladderWarmDays) * DAY;
        const cooldownMs = cfg.ladderCooldownDays * DAY;
        // NÃO PODE ESTAR VENCIDO: carimbo nosso ou mensagem do robô dentro do
        // piso de 3 dias, ou conversa cuja última mensagem (de qualquer lado)
        // é mais nova que o menor degrau — a âncora nunca é mais nova que a
        // última mensagem, então esse lead não tem como estar na vez.
        const cannotBeDue = (l, t) => {
          if (nowMs - touchedAt(l, null, !!cfg.teamHours) < cooldownMs) return true;
          if (!t) return false;
          const lastMs = Date.parse(t.lastAt || "") || 0;
          if (t.lastDir === "out" && t.lastOutAuthor === SDR_AUTHOR && nowMs - lastMs < cooldownMs) return true;
          return nowMs - lastMs < minStepMs;
        };

        // Passe BARATO primeiro (só campos do lead): ler a conversa é o custo
        // do ciclo, e não dá pra abrir 400 threads por minuto. Mais novos
        // primeiro, como na campanha — a curva de resposta cai com a idade.
        const cands = leads
          .filter((l) => eligible(l) && passOn(cfg.ladder, l))
          .filter((l) => !callbackPending(l, nowMs)) // retorno combinado: espera o dia (R-121)
          .filter((l) => !reactHolds(l))             // reativação do agente em curso (seção 0)
          .filter((l) => !isWonLead(product, l) && !l.callAt && !isNoShowStage(l.stage))
          .filter((l) => ["novo", "qualificacao"].includes(kindOf(product, l.stage || firstStage(product))))
          // A ESCADA VALE PRA QUEM A GENTE JÁ TOCOU, não só pra quem levou o 1º
          // toque do robô: em 26/08 só 41 dos 448 cards em Qualificando tinham
          // firstTouchAt (os outros 364 entraram pela campanha de backlog, que
          // carimba backlogRescueAt). Exigir o 1º toque deixaria de fora 9 em
          // cada 10 cards que a escada existe justamente pra drenar. Quem
          // nunca recebeu NADA nosso fica de fora: "não consegui falar com
          // você" pressupõe que a gente tentou.
          .filter((l) => touchedAt(l, null, !!cfg.teamHours))
          // 1º toque foi gente: fila humana. Com o horário das SDRs (R-127),
          // só enquanto a pessoa é a dona: venceram os 7 dias úteis sem call,
          // o lead é do robô e entra na escada.
          .filter((l) => l.sdrLog?.firstTouchVia !== "human" || (cfg.teamHours && teamWindowEnded(l, nowMs, cfg)))
          .filter((l) => !teamWindow(l, nowMs, cfg))           // dona do lead: retomada diária, não a escada
          .filter((l) => !l.sdrLog?.ladder?.done)               // escada terminada: quem age é o corte
          .sort((a, b) => touchedAt(b, null, !!cfg.teamHours) - touchedAt(a, null, !!cfg.teamHours));

        // STARVATION (raio-x 30/09): o passe abria os 25 candidatos mais NOVOS
        // e parava. Como os mais novos foram tocados há menos de 3 dias, nunca
        // estavam vencidos: o ciclo lia os mesmos 25, não mandava nada e
        // parava — 609 cards em Qualificando parados 3+ dias sem degrau, com
        // ~10 envios/dia num teto de 60. Agora só quem passa no descarte
        // barato conta pro teto de leitura; a ordem "mais novos primeiro" vale
        // entre os que podem estar na vez.
        let scanned = 0, ladderNow = 0;
        for (const lead of cands) {
          if (sends >= CAP || ladderNow >= LADDER_PER_TICK || dayQuota <= 0) break;
          if (scanned >= LADDER_SCAN_PER_TICK) break;
          const indexed = threadOf(lead);
          if (cannotBeDue(lead, indexed)) continue;
          scanned++;
          const phone = lead.waPhone || lead.phone;
          const thread = indexed || await findThreadByPhone(repo, phone);
          const msgs = thread ? await listMessages(repo, thread.id) : [];
          // Só resposta DE VERDADE conta (sdr-signals.js): a mensagem pronta do
          // form não faz o lead "morno" — ele nunca falou, é FRIO.
          const lastIn = lastRealReply(msgs);
          const inMs = lastIn ? Date.parse(lastIn.at || 0) : NaN;
          // ÂNCORA DO SILÊNCIO: a última vez que o LEAD falou. Sem isso, a
          // última vez que a GENTE falou (1º toque quando existe; senão a
          // mensagem mais recente do robô ou o carimbo da campanha). É ela que
          // define o público e reinicia a escada sozinha.
          const lastBot = [...msgs].reverse().find((m) => m.direction === "out" && m.author === SDR_AUTHOR);
          const warm = Number.isFinite(inMs);
          let anchor = warm ? inMs : (Date.parse(lead.sdrLog?.firstTouchAt || "") || touchedAt(lead, lastBot, !!cfg.teamHours));
          // Humano falou DEPOIS da última mensagem do lead (raio-x 17/09): antes
          // isso calava o robô pra sempre, e como a Manuela fecha quase toda
          // conversa, 238 leads parados há 3+ dias ficaram sem retomada nenhuma
          // (nem dela, nem do robô). Agora o silêncio conta a partir da fala
          // humana: ela vira a âncora e a escada segue com os mesmos degraus.
          // A fala da pessoa pelo CRM novo conta igual (R-126).
          const humanMs = personOutMs(lead, msgs, humanIds, !!cfg.teamHours) || NaN;
          if (Number.isFinite(humanMs) && humanMs >= anchor) anchor = humanMs;
          // Morno que já levou o 2º toque: degrau 0 vira novidades e o
          // encerramento vem no degrau seguinte (3 mensagens nossas depois do
          // silêncio dele já é o bastante, ver stepTemplate).
          const steps = warm ? (lead.sdrLog?.secondTouchAt ? cfg.ladderWarmDays.slice(0, 2) : cfg.ladderWarmDays) : [cfg.ladderColdDays];
          const st = lead.sdrLog?.ladder || {};
          const anchorIso = new Date(anchor).toISOString();
          const step = st.at === anchorIso ? (Number(st.step) || 0) : 0; // falou de novo = escada do zero
          if (step >= steps.length) continue;
          if (nowMs - anchor < steps[step] * DAY + jitterMs(lead.id)) continue;
          // PISO ENTRE MENSAGENS DO ROBÔ. Template empilhado em cima de
          // mensagem recente é o que a Meta lê como frequência abusiva (65 das
          // 76 falhas de 25/08 foram "healthy ecosystem engagement"). Conta a
          // última saída do robô por QUALQUER frente (1º/2º toque, lembrete,
          // resposta da IA), não só pela escada.
          const lastBotOut = [...msgs].reverse().find((m) => m.direction === "out" && m.author === SDR_AUTHOR);
          if (lastBotOut && nowMs - Date.parse(lastBotOut.at || 0) < cfg.ladderCooldownDays * DAY) continue;

          const wanted = stepTemplate(step, steps, lead);
          if (!names.has(wanted)) { stats.skipped++; continue; } // sem aprovação da Meta, o degrau espera
          const nome = greetName(lead.name);
          const params = wanted === cfg.templates.backlogRescueNutri
            ? [nome || "de novo", leadPersona(lead, users) || "Manuela"]
            : [nome || "de novo"];
          const last = step === steps.length - 1;
          try {
            // moveCard=false: retomada não é "1º contato", e o card só anda
            // quando o lead RESPONDER (mesma semântica da campanha).
            await sendTemplate({ phone: thread?.phone || digits(phone), name: wanted, params, phoneId, saas: product.id, leadId: lead.id, moveCard: false });
            sends++; ladderNow++; dayQuota--; stats.ladder++;
            lrec = { ...lrec, sent: (Number(lrec.sent) || 0) + 1 };
            await repo.update("app_config", ladderId, { day: lrec.day, sent: lrec.sent });
            await stampLog(lead, { ladder: { at: anchorIso, step: step + 1, lastAt: nowIso, warm, done: last } });
          } catch (err) {
            log.warn?.({ lead: lead.id, step, err: err.message }, "sdr: degrau da escada falhou");
            await stampLog(lead, { ladder: { ...st, at: anchorIso, step, error: String(err.message || err).slice(0, 200) } });
          }
        }
      }

      // ── 1d. Corte pra Nutrição (Leo, 26/08) ──────────────────────────────
      // Silêncio depois do encerramento = sem retorno. 48h porque 66 das 67
      // respostas da campanha de 25/08 vieram em menos de 24h e só UMA depois
      // disso: esperar mais não recupera ninguém, só envelhece o card na etapa
      // errada (a mediana em Qualificando era de 9,1 dias, com 448 cards).
      // Qualificando vira fila de trabalho; Nutrição vira o reservatório.
      if (cfg.ladderDrop && (cfg.ladder || cfg.conversationTest)) {
        // Nutrição pelo NOME: o kind `contato` também é do No show e das colunas
        // de dia, e `stageByKind` caía no Dia 2 (529 cards em 30 dias até
        // 06/11/2026). Sem a etapa nomeada, a 1ª `contato` que não é nenhuma
        // das duas; sem nenhuma, não corta.
        const funnelRows = product.funnel || [];
        const target = funnelRows.find((f) => f?.stage === ETAPA_NUTRICAO)
          || funnelRows.find((f) => f?.stage && kindOf(product, f.stage) === "contato" && !isNoShowStage(f.stage) && !NOMES_DIAS.includes(f.stage))
          || null;
        let dropped = 0;
        for (const lead of leads) {
          if (dropped >= LADDER_DROP_PER_TICK) break;
          if (!target || target.stage === lead.stage) continue;
          if (!eligible(lead) || !passOn(cfg.ladder, lead)) continue;
          const st = lead.sdrLog?.ladder || {};
          if (!st.done || lead.sdrLog?.nurtureAt) continue;
          const doneMs = Date.parse(st.lastAt || "");
          if (!Number.isFinite(doneMs) || nowMs - doneMs < cfg.ladderDropHours * HOUR) continue;
          if (isWonLead(product, lead) || lead.callAt || isNoShowStage(lead.stage)) continue;
          if (!["novo", "qualificacao"].includes(kindOf(product, lead.stage || firstStage(product)))) continue;
          // Falou (ou gente falou) depois do encerramento: a escada reinicia
          // sozinha na seção 1c, e o card fica onde está.
          const thread = await findThreadByPhone(repo, lead.waPhone || lead.phone);
          const msgs = thread ? await listMessages(repo, thread.id) : [];
          if (msgs.some((m) => Date.parse(m.at || 0) > doneMs
            && (m.direction === "in" || (m.direction === "out" && humanIds.has(m.author))))) continue;
          if (cfg.teamHours && personOutMs(lead, [], humanIds) > doneMs) continue; // pessoa falou pelo CRM novo (R-126)
          try {
            const moved = await applyStageMove(repo, { lead, toStage: target.stage, author: SDR_AUTHOR, now: at });
            await repo.update("leads", lead.id, {
              ...moved,
              stage: target.stage,
              sdrLog: { ...(lead.sdrLog || {}), nurtureAt: nowIso },
            });
            dropped++; stats.nurtured++;
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: corte pra Nutrição falhou");
            await stampLog(lead, { nurtureError: String(err.message || err).slice(0, 200) });
          }
        }
      }

      // ── 1f. Retorno combinado (R-084, 28/10) ─────────────────────────────
      // "Me chama na terça" / "te chamo amanhã": o cérebro carimbou
      // sdrLog.callbackAt (09:30 do dia). Chegou o dia, em expediente, sem
      // call e sem o lead ter falado depois: a Manuela chama como combinado,
      // com a agenda real. Janela fechada: template de retomada.
      if ((cfg.ladder || cfg.conversationTest) && isBusinessHours(product, at)) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.ladder, lead)) continue;
          const cbMs = Date.parse(lead.sdrLog?.callbackAt || "");
          if (!Number.isFinite(cbMs) || cbMs > nowMs || lead.sdrLog?.callbackDoneAt) continue;
          if (lead.callAt || isWonLead(product, lead) || isNoShowStage(lead.stage)) { await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: "skip" }); continue; }
          if (nowMs - cbMs > 2 * DAY) { await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: "skip:vencido" }); continue; }
          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          if (!thread) { await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: "skip:sem-thread" }); continue; }
          const msgs = await listMessages(repo, thread.id);
          const stampedAt = Date.parse(lead.sdrLog?.callbackSetAt || "") || 0;
          // Lead falou (ou gente falou) depois do combinado: a conversa já andou.
          // "Ok"/"obrigado" em cima do "Combinado" não conta (06/11, Caio: o
          // "Ok" cancelava o retorno de segunda).
          if (msgs.some((m) => Date.parse(m.at || 0) > Math.max(stampedAt, cbMs - 12 * HOUR) && ((m.direction === "in" && !isNonAnswer(m.transcript || m.text)) || humanIds.has(m.author)))) { await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: "skip:conversa-andou" }); continue; }
          const nome = leadGreetName(lead, msgs);
          const to = thread.phone || digits(phone);
          try {
            let via = "text";
            if (windowOpenAt(msgs, nowMs)) {
              const holds = await activeHolds(repo, product.id, { now: at }).catch(() => []);
              const { slots } = await sdrSlotsForLead(repo, { lead, saas: product.id, now: wnow, limit: 0, holds });
              const pair = spreadPair(wholeHourSlots(slots));
              const offer = pair.length ? offerLine(pair, { wnow }) : NO_SLOT_TEXT.periodo;
              await sendText({ phone: to, text: `Oi${nome ? ` ${nome}` : ""}, tudo bem? Como combinado, passando aqui pra gente marcar a demonstração. ${offer}`, phoneId, saas: product.id, leadId: lead.id });
              if (pair.length) await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: pair, now: at }).catch(() => {});
            } else {
              const names = await approvedNames();
              if (!names.has(cfg.templates.secondTouch)) { stats.skipped++; continue; }
              await sendTemplate({ phone: to, name: cfg.templates.secondTouch, params: [nome || "de novo"], phoneId, saas: product.id, leadId: lead.id, moveCard: false });
              via = "template";
            }
            sends++; stats.callback = (stats.callback || 0) + 1;
            await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: via });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: retorno combinado falhou");
            await stampLog(lead, { callbackDoneAt: nowIso, callbackVia: "erro:" + String(err.message || err).slice(0, 120) });
          }
        }
      }

      // ── 1e. Cobrança da oferta sem resposta, na manhã do dia útil seguinte (Leo, 30/09) ──
      // 33 das 147 conversas mortas de 17 a 30/09 pararam exatamente depois dos
      // 2 horários ofertados, e ninguém voltava ("Pode ser amanhã sim" →
      // "prefere o primeiro ou o segundo?" → silêncio pra sempre). Uma cobrança
      // só, entre 9h e 12h do dia útil seguinte, espalhada por lead, e SEMPRE
      // conferindo se o horário ainda está livre: se outro lead pegou, oferece
      // um par novo (decisão do Leo). Exceção explícita ao piso de 3 dias da
      // escada: é a mesma conversa continuando, não uma retomada.
      if (cfg.offerNudge && isBusinessHours(product, at) && wnow.getUTCHours() >= 9 && wnow.getUTCHours() < 12) {
        let nudgeNow = 0;
        const todayYmd = wnow.toISOString().slice(0, 10);
        const minuteOfDay = wnow.getUTCHours() * 60 + wnow.getUTCMinutes();
        for (const lead of leads) {
          if (sends >= CAP || nudgeNow >= OFFER_NUDGE_PER_TICK) break;
          if (!eligible(lead) || !passOn(cfg.offerNudge, lead)) continue;
          if (callbackPending(lead, nowMs)) continue; // retorno combinado: espera o dia (R-121)
          if (reactHolds(lead)) continue;             // a reativação do agente (com case) toma o lugar desta cobrança
          // Cobrança de oferta é a mesma conversa continuando: vale também nas
          // colunas de dia, onde o lead fica enquanto a cadência corre.
          if (!["novo", "qualificacao"].includes(kindOf(product, lead.stage || firstStage(product))) && !NOMES_DIAS.includes(lead.stage)) continue;
          if (isWonLead(product, lead) || lead.callAt || isNoShowStage(lead.stage)) continue;
          const t = threadOf(lead);
          if (!t || t.lastDir !== "out" || t.lastOutAuthor !== SDR_AUTHOR || !isOfferMsg(t.lastText || "")) continue;
          if (lead.sdrLog?.offerNudgeFor === t.lastAt) continue;
          const lastMs = Date.parse(t.lastAt || "") || 0;
          const lastYmd = wallNow(new Date(lastMs)).toISOString().slice(0, 10);
          if (lastYmd >= todayYmd || nowMs - lastMs > 3 * DAY) continue; // oferta de hoje espera amanhã; mais velha é escada
          if (minuteOfDay < 9 * 60 + (hashInt(lead.id) % 40)) continue;   // espalha entre 9h e 9h40
          const msgs = await listMessages(repo, t.id);
          const lastOut = [...msgs].reverse().find((m) => m.direction === "out");
          const lastOutMs = Date.parse(lastOut?.at || "") || 0;
          const answered = msgs.some((m) => m.direction === "in" && Date.parse(m.at || 0) > lastOutMs);
          if (!lastOut || lastOut.author !== SDR_AUTHOR || !isOfferMsg(lastOut.text || "") || answered) {
            await stampLog(lead, { offerNudgeFor: t.lastAt, offerNudgeVia: "skip" });
            continue;
          }
          const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
          const windowOpen = windowOpenAt(msgs, nowMs);
          const nome = leadGreetName(lead, msgs);
          const to = t.phone || digits(lead.waPhone || lead.phone);
          try {
            let via = "text";
            if (windowOpen) {
              // Os horários de ontem ainda estão livres? Agenda REAL de agora,
              // sem o que outro lead está decidindo (reservas).
              const holds = await activeHolds(repo, product.id, { now: at }).catch(() => []);
              // Folga de 30 min (não as 2h da oferta nova): às 9h07 as 10h de
              // hoje ainda estão livres pra quem já as recebeu ontem.
              const { slots } = await sdrSlotsForLead(repo, { lead, saas: product.id, now: wnow, limit: 0, messages: msgs, holds, minNoticeMin: 30 });
              const free = new Set(slots.map((s) => s.at));
              const offered = offeredSlotsIn(msgs);
              const kept = offered.filter((s) => free.has(s.at));
              const nowNaive = wnow.toISOString().slice(0, 16);
              const reason = kept.length ? "kept" : offered.every((s) => s.at <= nowNaive) ? "past" : "busy";
              const rest = spreadPair(wholeHourSlots(slots.filter((s) => !kept.some((k) => k.at === s.at))));
              const pair = (kept.length >= 2 ? kept.slice(0, 2) : kept.length === 1 ? [kept[0], ...rest.slice(0, 1)] : rest).sort((a, b) => a.at.localeCompare(b.at));
              if (!pair.length) { await stampLog(lead, { offerNudgeFor: t.lastAt, offerNudgeVia: "skip:sem-agenda" }); continue; }
              await sendText({ phone: to, text: offerNudgeText({ nome, pair, kept: kept.length > 0, reason, now: wnow }), phoneId, saas: product.id, leadId: lead.id });
              await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: pair, now: at }).catch(() => {});
            } else {
              // Janela fechada (a última fala dele foi antes da oferta, há mais de
              // 24h): só template. A retomada da Manuela; os horários vão quando
              // ele responder, pela conversa.
              const names = await approvedNames();
              if (!names.has(cfg.templates.secondTouch)) { stats.skipped++; continue; }
              await sendTemplate({ phone: to, name: cfg.templates.secondTouch, params: [nome || "de novo"], phoneId, saas: product.id, leadId: lead.id, moveCard: false });
              via = "template";
            }
            sends++; nudgeNow++; stats.offerNudge++;
            await stampLog(lead, { offerNudgeFor: t.lastAt, offerNudgeAt: nowIso, offerNudgeVia: via });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: cobrança da oferta falhou");
            await stampLog(lead, { offerNudgeFor: t.lastAt, offerNudgeVia: "erro:" + String(err.message || err).slice(0, 120) });
          }
        }
      }

      // ── 2. Lembretes da call (manhã do dia · 2h · 10min) ─────────────────
      if (cfg.reminders || cfg.conversationTest) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.reminders, lead)) continue;
          if (kindOf(product, lead.stage) !== "call" || !lead.callAt) continue;
          const callMs = Date.parse(brtToIso(lead.callAt));
          if (!Number.isFinite(callMs) || callMs <= nowMs) continue;
          // confirmLog amarrado ao horário VIGENTE (remarcou = zera), a MESMA
          // semântica da fila do Meu dia (confirmStepDone).
          const log0 = lead.confirmLog && lead.confirmLog.at === lead.callAt ? lead.confirmLog : { at: lead.callAt };
          // Lead pediu pra remarcar em resposta a um lembrete: os lembretes
          // deste horário param até gente resolver (Emilene, 29/09: pediu pra
          // mudar às 20h49 e às 07h00 ainda levou "nossa conversa é hoje às 9h").
          if (log0.rescheduleAskedAt) continue;
          // PASSO RESERVADO PRO AGENTE EXTERNO (SDR proativo, sdr-agent-touch.js):
          // enquanto o prazo dele corre, o passo conta como feito; entregue, já
          // vem carimbado com a hora. Prazo vencido (ou lead fora do proativo):
          // o passo volta pro fluxo e sai daqui em diante, pra nunca ficar sem.
          if (releaseAgentClaims(log0, { on: touchOn(cfg, lead), nowMs })) await repo.update("leads", lead.id, { confirmLog: { ...log0 } });
          const fireAtOf = (r) => releasedFireMs(log0, r.key, r.key === "manha"
            ? Date.parse(brtToIso(`${String(lead.callAt).slice(0, 10)}T${MORNING_REMINDER}`))
            : callMs - r.beforeMs);
          // A MANHÃ PULA (e fica carimbada, pra não sair atrasada) quando: já
          // confirmou; a call é cedo demais (até 8h40: o de 10min cobre); ou
          // marcou hoje mesmo depois das 7h30 (a confirmação da marcação
          // acabou de sair). Fora isso vai pra TODO MUNDO com call no dia
          // (roteiro de 05/10).
          const setAtMs = Date.parse(lead.callSetAt || "");
          const manhaAt = fireAtOf(REMINDERS[0]);
          if (!log0.manha && nowMs >= manhaAt && (
            lead.callConfirmed || log0.confirmed
            || callMs - manhaAt < 40 * MIN
            || (Number.isFinite(setAtMs) && setAtMs > manhaAt - 30 * MIN))) {
            log0.manha = "skip";
            await repo.update("leads", lead.id, { confirmLog: { ...log0 } });
          }
          // O DE 2H PULA quando a manhã SAIU há menos de 30 min dele (call até
          // 10h30, ou manhã atrasada pela tolerância): nunca duas mensagens
          // seguidas. O link vai no de 10min. Manhã pulada = o de 2h sai normal.
          const manhaSentMs = Date.parse(log0.manha || "");
          if (!log0["2h"] && Number.isFinite(manhaSentMs) && callMs - 2 * HOUR < manhaSentMs + 30 * MIN) {
            log0["2h"] = "manha";
            await repo.update("leads", lead.id, { confirmLog: { ...log0 } });
          }
          // 28/10 (Sandra, Pedro, Caio): call das 9h recebia o de 2h às 7h e
          // a manhã às 8h, nessa ordem. O de 2h também pula quando a manhã
          // ainda VAI sair (está agendada, não só já enviada) a menos de 30
          // min dele.
          const manhaWillSkip = lead.callConfirmed || log0.confirmed || callMs - manhaAt < 40 * MIN
            || (Number.isFinite(setAtMs) && setAtMs > manhaAt - 30 * MIN) || log0.manha === "skip";
          // Manhã reservada pro agente externo (ou coberta pela conversa viva)
          // também é manhã que vai sair: reunião às 10h tinha o fixo de 2h às 8h
          // e a confirmação do agente às 8h02, as duas.
          if (!log0["2h"] && !manhaWillSkip && (!log0.manha || agentHeld(log0.manha)) && nowMs >= callMs - 2 * HOUR && callMs - 2 * HOUR < manhaAt + 30 * MIN) {
            log0["2h"] = "manha";
            await repo.update("leads", lead.id, { confirmLog: { ...log0 } });
          }
          // POSITIVA JÁ DADA (Leo, 05/11, Kassio e mais 4 na semana): o lead
          // confirmou (à manhã ou na marcação) e o link já foi na positiva
          // (seção 2c); o de 2h pedindo "me confirma" de novo é o robô
          // esquecendo o que o lead acabou de dizer. Fica carimbado; o de
          // 10min segue (R-112: sempre com o link).
          if (!log0["2h"] && (lead.callConfirmed || log0.confirmed) && nowMs >= callMs - 2 * HOUR) {
            log0["2h"] = "confirmado";
            await repo.update("leads", lead.id, { confirmLog: { ...log0 } });
          }
          const due = REMINDERS.find((r) => {
            const fireAt = fireAtOf(r);
            return nowMs >= fireAt && nowMs <= fireAt + r.graceMs && !log0[r.key];
          });
          if (!due) continue;
          const nome = greetName(lead.name);
          const quando = slotLabel(lead.callAt, wnow);
          const script = leadPainFocus(product, lead)?.mode; // roteiros fixos: Lever OEM (05/10) e Lever Price (08/10)
          const oem = script === "oem";
          const price = script === "price";
          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          const to = thread?.phone || phone;
          // Janela de 24h checada ANTES do envio, como no 1º toque e no resgate:
          // a Meta ACEITA o texto livre com janela fechada (devolve id) e só
          // reprova depois, pelo webhook de status (131047) — o catch síncrono
          // nunca via o erro e o lembrete morria calado como "enviada".
          let windowOpen = false, humanRecent = false;
          if (thread) {
            const msgs = await listMessages(repo, thread.id);
            const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
            windowOpen = windowOpenAt(msgs, nowMs);
            // GENTE ACABOU DE FALAR: o robô não repete o que a pessoa já disse.
            // Em prod 24/08 a Manuela confirmou na mão e minutos depois o robô
            // mandou a MESMA confirmação (as duas assinadas por ela) em 6
            // conversas; no encaixe do Junior ela teve que escrever "pode
            // desconsiderar a mensagem anterior". O resgate de no-show já
            // respeitava humano na conversa; o lembrete não respeitava.
            const lastHumanOut = [...msgs].reverse().find((m) => m.direction === "out" && humanIds.has(m.author));
            humanRecent = !!lastHumanOut && nowMs - Date.parse(lastHumanOut.at || 0) < HUMAN_QUIET_MS;
          }
          if (humanRecent) { // passo carimbado: gente cobriu, e não sai atrasado depois
            await repo.update("leads", lead.id, { confirmLog: { ...log0, [due.key]: "humano" } });
            continue;
          }
          // LINK DO MEET. O lembrete de 10min é quem entrega o link, e sem ele
          // sai um "te espero lá" sem lugar nenhum (prod 24/08: o lead perguntou
          // "vão mandar algum link?" e a SDR correu atrás na mão). Na hora do
          // lembrete de 2h ainda dá tempo de criar a sala: tenta agora.
          let callUrl = lead.callUrl || "";
          // No 2h roda sempre (recria sala nascida na conta do time); na manhã
          // e nos 10 min só quando ainda não há link (raio-x 30/09: 65
          // lembretes do dia da call saíram sem link em 2 semanas).
          if (autoCallMeet && (due.key === "2h" || !callUrl)) {
            // Mesmo COM sala vale rodar: além de criar a que falta, o
            // autoCallMeet recria na conta do closer a sala que nasceu na
            // conta do time (essa não gravaria) — barato quando está tudo
            // certo (compara horário e sai).
            try {
              await autoCallMeet(lead.id);
              callUrl = (await repo.get("leads", lead.id))?.callUrl || "";
            } catch (err) {
              log.warn?.({ lead: lead.id, err: err.message }, "sdr: criação do Meet no lembrete falhou");
            }
          }
          // Chegou nos 10 minutos sem sala: o lembrete ainda sai (silêncio na
          // véspera da hora é pior), mas gente é avisada pra mandar o link.
          if (due.key === "10min" && !callUrl && thread) {
            await raiseAlert(repo, thread, { text: `Conversa em 10 min sem link do Meet · manda o link pro lead (${quando})` }).catch(() => {});
            // O template sem link JÁ saiu no de 2h (janela fechada): mandar o
            // mesmo texto de novo é o que 18 leads receberam em 2 semanas. Fica
            // o alerta; o passo é carimbado pra não sair atrasado.
            const dup = typeof log0["2h"] === "string" && log0["2h"] && !["humano", "manha"].includes(log0["2h"]) && !log0["2h"].startsWith("erro:");
            if (dup && !windowOpen) { await repo.update("leads", lead.id, { confirmLog: { ...log0, "10min": "sem-link" } }); continue; }
          }
          if (due.key === "2h" && !callUrl && thread) {
            const why = lead.sdrLog?.meetError ? ` (${String(lead.sdrLog.meetError).slice(0, 80)})` : "";
            await raiseAlert(repo, thread, { text: `Lembrete de 2h saiu SEM link do Meet${why} · cria a sala e manda o link (${quando})` }).catch(() => {});
          }
          // Janela fechada: template aprovado reabre; sem template, alerta
          // quente — o lembrete é justamente o anti no-show, não pode morrer
          // calado.
          // MANHÃ DO OEM COM A FOTO (doc do Leo, 05/10): o media id da foto no
          // número; sem conseguir subir, a manhã sai só em texto.
          const oemManha = oem && due.key === "manha";
          const oemMediaId = oemManha
            ? await oemMorningMediaId({ phoneId, saas: product.id }).catch((err) => { log.warn?.({ lead: lead.id, err: err.message }, "sdr: foto da manhã do OEM não subiu"); return ""; })
            : "";
          const viaTemplate = async () => {
            const names = await approvedNames();
            // Com link do Meet e o template COM link aprovado, ele vai na
            // frente: janela fechada era exatamente onde o lead ficava sem
            // link (o "te espero lá" do template antigo não tem lugar).
            // Com link: o v2 (sem a pergunta do celular) na frente; o v1 ainda
            // vale enquanto o v2 não é aprovado (link entregue > pergunta a mais).
            // Lead de OEM (roteiro de 05/10): os templates do roteiro vão na
            // frente (manhã sem link; 2h e 10min com link). Só com nome
            // utilizável (os corpos abrem com o nome); sem aprovação ou sem
            // nome, caem nos genéricos.
            // Lead de PRICE: manhã própria; 2h e 10min reaproveitam os do OEM
            // (só horário e link, sem produto).
            const oemTpls = (oem || price) && nome ? [
              due.key === "manha" && oem && oemMediaId ? cfg.templates.reminderManhaOemImg : "",
              due.key === "manha" ? (price ? cfg.templates.reminderManhaPrice : cfg.templates.reminderManhaOem) : "",
              due.key === "2h" && callUrl ? cfg.templates.reminderLinkOem : "",
              due.key === "10min" && callUrl ? cfg.templates.reminder10minOem : "",
            ] : [];
            // 10 MIN DO LEAD GENÉRICO com link: o template de 10 min do
            // roteiro (só horário e link, sem produto) vai na frente do de
            // confirmação — senão manhã, 2h e 10min saíam com o MESMO corpo
            // (Kassio 04/11: "Me confirma por aqui" às 8h01 e às 8h50).
            const tenMin = due.key === "10min" && callUrl ? cfg.templates.reminder10minOem : "";
            const tplLembrete = [...oemTpls, tenMin, callUrl ? cfg.templates.reminderLink : "", callUrl ? "sdr_lembrete_link" : "", cfg.templates.reminder, "sdr_lembrete_call"].filter(Boolean).find((n) => names.has(n));
            if (!tplLembrete) {
              await raiseAlert(repo, thread || { id: digits(phone), phone: digits(phone), name: lead.name || "", leadId: lead.id, saas: product.id }, {
                text: `Lembrete ${due.key} da call não entregue (janela fechada, sem template aprovado) · confirmar na mão`,
              });
              return "alerta";
            }
            // TEMPLATE JÁ ENVIADO PRA ESTE HORÁRIO (Leo, 05/11): o corpo é
            // congelado na Meta, então o mesmo template duas vezes é a mesma
            // mensagem duas vezes (17 leads em 2 semanas). O passo fica
            // carimbado; o silêncio do lead vira o alerta de ligação (2b).
            const sentTpls = Array.isArray(log0.templates) ? log0.templates : [];
            if (sentTpls.includes(tplLembrete)) return "repetido";
            const params = [cfg.templates.reminderManhaOemImg, cfg.templates.reminderManhaOem, cfg.templates.reminderManhaPrice].includes(tplLembrete) ? [nome, quando]
              : tplLembrete === cfg.templates.reminderLinkOem ? [nome, quando, callUrl]
                : tplLembrete === cfg.templates.reminder10minOem ? [nome || "tudo bem", callUrl]
                  : [cfg.templates.reminderLink, "sdr_lembrete_link"].includes(tplLembrete) ? [nome || "tudo bem", quando, callUrl] : [nome || "tudo bem", quando];
            await sendTemplate({ phone: to, name: tplLembrete, params, phoneId, saas: product.id, leadId: lead.id, headerImageId: tplLembrete === cfg.templates.reminderManhaOemImg ? oemMediaId : "" });
            log0.templates = [...sentTpls, tplLembrete];
            return tplLembrete;
          };
          try {
            let via = "texto";
            if (windowOpen) {
              try {
                if (oemManha) {
                  // texto · foto · texto, na ordem do documento
                  const [t1, t2] = oemMorningParts(nome, quando);
                  await sendText({ phone: to, text: t1, phoneId, saas: product.id, leadId: lead.id });
                  if (oemMediaId) {
                    try { await sendImage({ phone: to, mediaId: oemMediaId, phoneId, saas: product.id, leadId: lead.id }); }
                    catch (err) { log.warn?.({ lead: lead.id, err: err.message }, "sdr: foto da manhã do OEM falhou"); }
                  }
                  await sendText({ phone: to, text: t2, phoneId, saas: product.id, leadId: lead.id });
                } else {
                  await sendText({ phone: to, text: reminderText(due.key, { nome, quando, link: callUrl, oem, script }), phoneId, saas: product.id, leadId: lead.id });
                }
              } catch (err) {
                if (!outsideWindow(err)) throw err; // nosso registro dizia aberta, a Meta discorda
                via = await viaTemplate();
              }
            } else {
              via = await viaTemplate();
            }
            if (via === "repetido") {
              await repo.update("leads", lead.id, { confirmLog: { ...log0, [due.key]: "template-repetido" } });
              continue;
            }
            sends++; stats.reminders++;
            await repo.update("leads", lead.id, { confirmLog: { ...log0, [due.key]: nowIso } });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: lembrete falhou");
            await repo.update("leads", lead.id, { confirmLog: { ...log0, [due.key]: "erro:" + String(err.message || err).slice(0, 120) } });
          }
        }
      }

      // ── 2c. Positiva ao lembrete recebe o LINK (raio-x 17/09) ────────────
      // O lembrete de 2h pede "um ok que te passo o link". O ok chegou
      // (callConfirmed pelo handleSdrInbound) e o link ainda não foi: vai agora,
      // pelo mesmo caminho dos lembretes, uma vez por horário. Sem sala ainda,
      // o 10min entrega. Janela de 24h está aberta por definição (o lead acabou
      // de escrever), mas a checagem fica pra o caso de confirmação manual.
      if (cfg.reminders || cfg.conversationTest) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.reminders, lead)) continue;
          if (kindOf(product, lead.stage) !== "call" || !lead.callAt || !lead.callConfirmed || !lead.callUrl) continue;
          // Lead do SDR proativo: quem responde à positiva é o agente (o texto
          // fixo sai de cena, decisão 29); o link vai no toque de 10 minutos.
          if (touchOn(cfg, lead)) continue;
          const log0 = lead.confirmLog && lead.confirmLog.at === lead.callAt ? lead.confirmLog : null;
          if (!log0?.confirmed || log0.linkSentAt || log0["10min"] || log0.rescheduleAskedAt) continue;
          const confirmedMs = Date.parse(log0.confirmed);
          if (!Number.isFinite(confirmedMs) || nowMs - confirmedMs > 3 * HOUR) continue; // positiva velha: o 10min cobre
          const callMs = Date.parse(brtToIso(lead.callAt));
          if (!Number.isFinite(callMs) || callMs <= nowMs) continue;
          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          if (!thread) continue;
          const msgs = await listMessages(repo, thread.id);
          const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
          if (!lastIn || nowMs - Date.parse(lastIn.at || 0) >= 24 * HOUR) continue;
          // Gente já mandou o link ou falou depois da positiva: não repete.
          if (msgs.some((m) => m.direction === "out" && Date.parse(m.at || 0) > confirmedMs && (humanIds.has(m.author) || String(m.text || "").includes(lead.callUrl)))) {
            await repo.update("leads", lead.id, { confirmLog: { ...log0, linkSentAt: "humano" } });
            continue;
          }
          const nome = greetName(lead.name);
          try {
            await sendText({ phone: thread.phone || phone, text: `${nome ? `Perfeito ${nome}` : "Perfeito"}, o link pra entrar é este: ${lead.callUrl}. Te espero ${slotLabel(lead.callAt, wnow)}!`, phoneId, saas: product.id, leadId: lead.id });
            sends++; stats.reminders++;
            await repo.update("leads", lead.id, { confirmLog: { ...log0, linkSentAt: nowIso } });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: link pós-positiva falhou");
            await repo.update("leads", lead.id, { confirmLog: { ...log0, linkSentAt: "erro:" + String(err.message || err).slice(0, 120) } });
          }
        }
      }

      // ── 2b. Silêncio na confirmação vira LIGAÇÃO (Leo, 30/08) ────────────
      // Análise dos no-shows (jun-ago/26): quem respondeu a confirmação fura
      // 21,6%; quem recebeu e ficou em silêncio fura 88% (22 de 25). O sinal
      // existia no confirmLog e ninguém agia. A confirmação agora sai 2h antes
      // e, se até 1h antes da call não veio positiva, o SDR ganha um alerta
      // pra LIGAR — texto em cima de silêncio é mais silêncio; ligação não é.
      // Um alerta por horário; se o lead respondeu algo que o robô não entendeu,
      // o alerta quente do inbound já chamou gente (confirmAlertFor) e este cala.
      if (cfg.reminders || cfg.conversationTest) {
        for (const lead of leads) {
          if (!eligible(lead) || !passOn(cfg.reminders, lead)) continue;
          if (kindOf(product, lead.stage) !== "call" || !lead.callAt || lead.callConfirmed) continue;
          const callMs = Date.parse(brtToIso(lead.callAt));
          if (!Number.isFinite(callMs) || callMs <= nowMs) continue; // hora passou: é fluxo de no-show
          if (nowMs < callMs - 1 * HOUR) continue; // ainda não é a hora de escalar
          const log0 = lead.confirmLog && lead.confirmLog.at === lead.callAt ? lead.confirmLog : null;
          if (!log0 || log0.confirmed) continue;
          // Só escala silêncio REAL: algum pedido de confirmação saiu (véspera
          // ou 2h — inclusive falho: aí ligar vale ainda mais) e o lead não está
          // na sala ("na-conversa" carimba quem já avisou que a call rolou).
          const asked = ["24h", "manha", "2h", "1h"].some((k) => typeof log0[k] === "string" && log0[k] && log0[k] !== "na-conversa");
          if (!asked) continue;
          if (lead.sdrLog?.ringAlertFor === lead.callAt) continue;
          if (lead.sdrLog?.confirmAlertFor === lead.callAt) continue;
          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          try {
            await raiseAlert(repo, thread || { id: digits(phone), phone: digits(phone), name: lead.name || "", leadId: lead.id, saas: product.id }, {
              text: `Call ${slotLabel(lead.callAt, wnow)} sem positiva na confirmação · liga pro lead agora pra garantir`,
            });
            await repo.update("leads", lead.id, { sdrLog: { ...(lead.sdrLog || {}), ringAlertFor: lead.callAt } });
            stats.ringAlerts++;
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: alerta de ligação falhou");
          }
        }
      }

      // ── 2d. Call vencida sem desfecho no card: aviso pro closer (Leo, 30/09: só avisar) ──
      // 41 cards presos em "Call agendada" com horário vencido em 2 semanas (22
      // a call aconteceu e ninguém moveu, 10 furo em silêncio sem resgate). O
      // robô NUNCA move o card (decisão do Leo): 90 min depois do horário, sem
      // resumo de call, sem gente na conversa depois e sem etapa nova, quem
      // cuida do lead recebe o aviso na caixa de entrada, uma vez por dia.
      if (cfg.reminders || cfg.conversationTest) {
        for (const lead of leads) {
          if ((lead.internal && !cfg.conversationTest) || lead.formExit) continue;
          if (kindOf(product, lead.stage) !== "call" || !lead.callAt) continue;
          const callMs = Date.parse(brtToIso(lead.callAt));
          if (!Number.isFinite(callMs) || nowMs - callMs < 90 * MIN || nowMs - callMs > 7 * DAY) continue;
          if (lead.callSummaryFor === lead.callAt) continue; // a call tem resumo: o resumo já cobra a etapa
          if (!isBusinessHours(product, at)) continue;
          const key = `call-overdue:${lead.id}:${lead.callAt}:${wnow.toISOString().slice(0, 10)}`;
          if (lead.sdrLog?.overdueNotifiedKey === key) continue;
          const user = [lead.closer, humanOwnerOf(lead)].find((u) => u && humanIds.has(u));
          if (!user) continue;
          const t = threadOf(lead);
          const msgs = t ? await listMessages(repo, t.id) : [];
          if (msgs.some((m) => m.direction === "out" && humanIds.has(m.author) && Date.parse(m.at || 0) > callMs)) {
            await stampLog(lead, { overdueNotifiedKey: key }); // gente já tratou depois da call
            continue;
          }
          try {
            const dup = await repo.listWhere("notifications", { key }, { fields: [] });
            if (!dup.length) {
              await upsertNotification(repo, {
                user, task: "", taskTitle: "", saas: product.id, by: "api", key, type: "call_overdue",
                text: `Call de ${lead.name || "lead"} (${slotLabelFull(lead.callAt, wnow)}) segue em "${lead.stage}" sem desfecho: aconteceu? Marca Follow-up ou No show`,
                link: t ? { screen: "whatsapp", thread: t.id, lead: lead.id } : { screen: "pipeline", lead: lead.id },
              }, { now: nowIso });
              stats.overdue++;
            }
            await stampLog(lead, { overdueNotifiedKey: key });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: aviso de call vencida falhou");
          }
        }
      }

      // ── 3. Resgate de no-show ────────────────────────────────────────────
      if (cfg.rescue || cfg.conversationTest) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.rescue, lead)) continue;
          if (!isNoShowStage(lead.stage)) continue;
          const sinceMs = Date.parse(lead.stageSince || "");
          if (!Number.isFinite(sinceMs)) continue;
          if (enabledMs && sinceMs < enabledMs) continue;
          if (nowMs - sinceMs > 48 * HOUR) continue; // furo velho é retomada humana
          if (lead.sdrLog?.noshowFor === lead.stageSince) continue;
          // "PASSEI NO HORÁRIO E NÃO TE ENCONTREI" SÓ DEPOIS DO HORÁRIO. O card
          // vai pra No show quando o time já sabe que o lead não vem — às vezes
          // ANTES da hora marcada (prod 24/08: card movido 09h38, call era 10h;
          // e o lead que tinha cancelado às 10h33 levou o resgate às 10h39). O
          // texto ficava mentindo sobre um horário que nem chegou.
          const callMs = lead.callAt ? Date.parse(brtToIso(lead.callAt)) : NaN;
          // 20 min de graça: lead atrasado não é furo (Patrick, 29/09, entrou 13
          // min depois e o time devolveu).
          if (Number.isFinite(callMs) && callMs + 20 * MIN > nowMs) continue;

          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          let humanAfter = false, windowOpen = false, msgs = [];
          if (thread) {
            msgs = await listMessages(repo, thread.id);
            humanAfter = msgs.some((m) => m.direction === "out" && humanIds.has(m.author) && Date.parse(m.at || 0) > sinceMs);
            const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
            windowOpen = windowOpenAt(msgs, nowMs);
          }
          // Pessoa falou com o lead pelo CRM novo depois do furo (R-126).
          if (cfg.teamHours && teamEngagedSince(lead, sinceMs)) humanAfter = true;
          if (humanAfter) { await stampLog(lead, { noshowFor: lead.stageSince, noshowVia: "human" }); continue; }
          // Lead que disse não / sem interesse depois do furo não leva "quer
          // que eu remarque?" (28/10, Sirlene: "Não. Estou. De. Acordo. Não"
          // e 1h10 depois o resgate ofereceu 15h ou 18h). Gente decide.
          {
            const lastInAfter = [...msgs].reverse().find((m) => m.direction === "in" && Date.parse(m.at || 0) > sinceMs - 2 * HOUR);
            const plainLast = plainReply(lastInAfter?.transcript || lastInAfter?.text || "");
            if (lastInAfter && (NO_INTEREST_RX.test(plainLast) || /^\s*nao\b/.test(plainLast))) {
              await stampLog(lead, { noshowFor: lead.stageSince, noshowVia: "skip:recusa" });
              continue;
            }
          }
          // CALL QUE ACONTECEU NÃO LEVA "PASSEI NO HORÁRIO E NÃO TE ENCONTREI"
          // (raio-x 30/09: Douglas, Bernardo, Paulo e Shalom receberam o
          // resgate DIAS depois de terem comparecido; dois viraram handoff "a
          // reunião já foi feita"). Resumo de call gerado pra este horário, ou
          // o lead avisando que entrou, é prova de que a call rolou: card em
          // No show com isso é erro de pipeline, não furo. E card movido pra
          // No show mais de 24h DEPOIS do horário é limpeza de pipeline (lote
          // de 23/09: Eduardo 6 dias, Valdir 5, Shalom 5…), não o furo de
          // agora — "passei no horário" seria mentira.
          const summaryMs = Date.parse(lead.callSummaryAt || "");
          const callHappened = (!!lead.callSummaryFor && lead.callSummaryFor === lead.callAt)
            || (Number.isFinite(summaryMs) && Number.isFinite(callMs) && summaryMs > callMs);
          const inCallAfter = Number.isFinite(callMs) && msgs.some((m) => m.direction === "in" && Date.parse(m.at || 0) > callMs - 15 * MIN
            && IN_CALL_RX.test(norm(m.transcript || m.text || "")) && !/\bnao\b/.test(norm(m.transcript || m.text || "")));
          const lateMove = Number.isFinite(callMs) && sinceMs - callMs > 24 * HOUR;
          // Lead AVISOU antes que não vinha ("podemos marcar outro dia?", "passei
          // mal"): o time já está tratando a remarcação; "não te encontrei" em
          // cima disso é o que Valdir, Ariane, Shalom e Marcio receberam.
          const askedBefore = Number.isFinite(callMs) && msgs.some((m) => m.direction === "in"
            && Date.parse(m.at || 0) > callMs - 3 * HOUR && Date.parse(m.at || 0) < callMs + 30 * MIN
            && RESCHEDULE_RX.test(norm(m.transcript || m.text || "")));
          if (callHappened || inCallAfter || lateMove || askedBefore) {
            const via = callHappened ? "skip:resumo" : inCallAfter ? "skip:na-conversa" : lateMove ? "skip:tarde" : "skip:remarcacao";
            if (thread && (callHappened || inCallAfter)) {
              const why = callHappened ? "a call tem resumo" : "o lead disse que entrou na conversa";
              await raiseAlert(repo, thread, { text: `Card em No show, mas ${why} · confere a etapa (o robô não mandou resgate)` }).catch(() => {});
            }
            await stampLog(lead, { noshowFor: lead.stageSince, noshowVia: via });
            continue;
          }
          const nome = greetName(lead.name);
          const to = thread?.phone || phone;
          try {
            let via = "text";
            if (windowOpen) {
              // Mesma reserva da conversa com IA: o horário oferecido aqui não
              // pode ser oferecido a outro lead enquanto este decide.
              const holds = await activeHolds(repo, product.id, { now: at }).catch(() => []);
              const { slots } = await sdrSlotsForLead(repo, { lead, saas: product.id, now: wnow, limit: 0, holds });
              const pair = spreadPair(wholeHourSlots(slots));
              await sendText({ phone: to, text: rescueText({ nome, slots: pair, now: wnow }), phoneId, saas: product.id, leadId: lead.id });
              await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: pair, now: at }).catch(() => {});
            } else {
              const names = await approvedNames();
              const tplResgate = [cfg.templates.rescue, "sdr_resgate_noshow"].find((n) => names.has(n));
              if (tplResgate) {
                await sendTemplate({ phone: to, name: tplResgate, params: [nome || "tudo bem"], phoneId, saas: product.id, leadId: lead.id });
                via = "template";
              } else {
                await raiseAlert(repo, thread || { id: digits(phone), phone: digits(phone), name: lead.name || "", leadId: lead.id, saas: product.id }, {
                  text: "No-show sem resgate automático (janela fechada, sem template aprovado) · ligar pro lead",
                });
                via = "alert";
              }
            }
            if (via !== "alert") { sends++; stats.rescue++; }
            await stampLog(lead, { noshowFor: lead.stageSince, noshowVia: via, noshowAt: nowIso });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: resgate de no-show falhou");
            await stampLog(lead, { noshowFor: lead.stageSince, noshowVia: "erro:" + String(err.message || err).slice(0, 120) });
          }
        }
      }

      // ── 3b. Segunda tentativa do no-show (24h depois, sem resposta) ──────
      // O 1º resgate sai no calor do furo e muita gente nem vê. Este é o
      // "vamos remarcar mesmo" do dia seguinte, com horário concreto. Lead que
      // respondeu qualquer coisa (ou que o time já atendeu) fica de fora.
      // Com o horário das SDRs, no lugar dela entra a passagem às SDRs (3c).
      if ((cfg.rescue2 || cfg.conversationTest) && !cfg.teamHours) {
        for (const lead of leads) {
          if (sends >= CAP) break;
          if (!eligible(lead) || !passOn(cfg.rescue2, lead)) continue;
          if (!isNoShowStage(lead.stage)) continue;
          if (lead.sdrLog?.noshowFor !== lead.stageSince) continue;      // 1º resgate não saiu pra ESTE furo
          if (!["text", "template"].includes(lead.sdrLog?.noshowVia)) continue; // humano/erro: fila humana
          if (lead.sdrLog?.noshow2For === lead.stageSince) continue;      // já teve a 2ª
          if (lead.callAt && Date.parse(brtToIso(lead.callAt)) > nowMs) continue; // já remarcou
          const firstMs = Date.parse(lead.sdrLog?.noshowAt || lead.stageSince || "");
          if (!Number.isFinite(firstMs)) continue;
          if (nowMs - firstMs < 24 * HOUR || nowMs - firstMs > 72 * HOUR) continue;
          // Só em horário comercial: re-toque de madrugada queima a paciência.
          const h2 = wnow.getUTCHours();
          if (wnow.getUTCDay() === 0 || wnow.getUTCDay() === 6 || h2 < 9 || h2 >= 19) continue;

          const phone = lead.waPhone || lead.phone;
          const thread = await findThreadByPhone(repo, phone);
          let quiet = true, windowOpen = false;
          if (thread) {
            const msgs = await listMessages(repo, thread.id);
            // Respondeu depois do 1º resgate? Ou gente falou? Então não insiste.
            quiet = !msgs.some((m) => Date.parse(m.at || 0) > firstMs
              && (m.direction === "in" || (m.direction === "out" && humanIds.has(m.author))));
            const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
            windowOpen = windowOpenAt(msgs, nowMs);
          }
          if (!quiet) { await stampLog(lead, { noshow2For: lead.stageSince, noshow2Via: "skip" }); continue; }
          const nome = greetName(lead.name);
          const to = thread?.phone || phone;
          try {
            let via = "text";
            // Reserva dos horários ofertados, igual ao 1º resgate e à conversa
            // com IA: o que outro lead está decidindo não entra nesta oferta.
            const holds2 = await activeHolds(repo, product.id, { now: at }).catch(() => []);
            const { slots } = await sdrSlotsForLead(repo, { lead, saas: product.id, now: wnow, limit: 0, holds: holds2 });
            const pair = spreadPair(wholeHourSlots(slots));
            if (windowOpen) {
              await sendText({ phone: to, text: rescue2Text({ nome, slots: pair, now: wnow }), phoneId, saas: product.id, leadId: lead.id });
            } else {
              // Janela fechada (o normal 24h depois): template. Com dois
              // horários reais na agenda, vai o template que os CARREGA no
              // corpo; sem agenda livre, cai na retomada genérica. Repetir o
              // template de resgate de ontem soaria robô travado.
              const names = await approvedNames();
              const withSlots = pair.length >= 2 && names.has(cfg.templates.rescue2);
              const tpl = withSlots ? cfg.templates.rescue2
                : [cfg.templates.secondTouch, cfg.templates.rescue].find((n) => names.has(n));
              if (!tpl) { stats.skipped++; continue; }
              const params = withSlots
                ? [nome || "tudo bem", slotLabel(pair[0].at, wnow), slotLabel(pair[1].at, wnow)]
                : [nome || "tudo bem"];
              await sendTemplate({ phone: to, name: tpl, params, phoneId, saas: product.id, leadId: lead.id, moveCard: false });
              via = "template";
            }
            sends++; stats.rescue2++;
            await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: pair, now: at }).catch(() => {});
            await stampLog(lead, { noshow2For: lead.stageSince, noshow2Via: via, noshow2At: nowIso });
          } catch (err) {
            log.warn?.({ lead: lead.id, err: err.message }, "sdr: 2ª tentativa do no-show falhou");
            await stampLog(lead, { noshow2For: lead.stageSince, noshow2Via: "erro:" + String(err.message || err).slice(0, 120) });
          }
        }
      }

      // ── 3c. No-show passado às SDRs (Leo, 07/12/2026, R-128) ─────────────
      // Com o horário das SDRs, o no-show é do robô só enquanto ele tenta
      // remarcar: o resgate (3) oferece dois horários e ele conversa. Um dia
      // inteiro sem o lead responder, ou uma pessoa que falou com ele pelo CRM
      // novo, e o lead vai pras SDRs: a dona ganha 7 dias úteis a partir daqui
      // (retomada diária, 30 min de espera, sdr-team.js); lead que o próprio
      // robô tinha marcado fica sem dona, na lista de No show do time. Entra no
      // lugar da 2ª tentativa (3b).
      if (cfg.teamHours) {
        for (const lead of leads) {
          if (!isNoShowStage(lead.stage)) continue;
          const nlog = lead.sdrLog || {};
          if (nlog.noshowFor !== lead.stageSince || nlog.noshowHandoffFor === lead.stageSince) continue;
          if (!["text", "template"].includes(nlog.noshowVia)) continue; // o robô não resgatou este furo
          const firstMs = Date.parse(nlog.noshowAt || "");
          // Furo de mais de 72h sem conversa (o de antes de ligar a regra) não
          // ganha dona agora; quem respondeu ao resgate segue contando.
          if (!Number.isFinite(firstMs) || nowMs - Math.max(firstMs, Date.parse(threadOf(lead)?.lastAt || "") || 0) > 72 * HOUR) continue;
          if (lead.callAt && Date.parse(brtToIso(lead.callAt)) > nowMs) continue; // remarcou
          const person = teamEngagedBy(lead, firstMs + 2 * MIN);
          if (!person) {
            // O dia sem resposta conta da última mensagem do lead: quem está
            // conversando com o robô continua com ele.
            let quietMs = firstMs;
            const thread = threadOf(lead);
            if (thread && (Date.parse(thread.lastAt || "") || 0) > firstMs + 2 * MIN) {
              const lastIn = [...await listMessages(repo, thread.id)].reverse().find((m) => m.direction === "in");
              quietMs = Math.max(firstMs, Date.parse(lastIn?.at || "") || 0);
            }
            if (nowMs - quietMs < cfg.noshowHandoffHours * HOUR) continue;
          }
          const owner = [person, humanOwnerOf(lead)].find((id) => id && isSdr(id, product.id)) || "";
          await stampLog(lead, { noshowHandoffFor: lead.stageSince, noshowHandoffAt: nowIso, noshowHandoffVia: person ? "pessoa" : "silencio" });
          // Relido: a ponte pode ter carimbado no meio do ciclo.
          const fresh = owner ? await repo.get("leads", lead.id) : null;
          if (owner) await repo.update("leads", lead.id, { sdrTeam: { ...(fresh?.sdrTeam || lead.sdrTeam || {}), window: { from: nowIso, by: owner, via: "noshow" } } });
          stats.noshowHandoff = (stats.noshowHandoff || 0) + 1;
        }
      }

      // ── 5. Reativação de sexta (Leo, 07/12/2026, R-129) ──────────────────
      // Sexta não tem anúncio no Facebook: nas meias horas configuradas (9h a
      // 11h30) o robô reabre a conversa com até 300 leads parados (Nutrição,
      // Qualificando e No show), primeiro quem já conversou com a gente, cada
      // lead no máximo uma vez por mês. Quem responde no horário das SDRs (até
      // as 17h) volta pro Novo lead e vai pra elas como lead novo (10 min pra
      // uma pessoa pegar, R-125); depois das 17h o robô atende. Mesma saúde do
      // número e mesmo disjuntor da campanha do backlog (4).
      if (cfg.teamHours && wnow.getUTCDay() === 5 && isBusinessDay(nowMs)) {
        const today = brtDay(nowMs);
        // Respostas de hoje: carimba e, no horário delas, manda pro Novo lead.
        for (const lead of leads) {
          const fr = lead.sdrLog?.friday || {};
          const sentMs = Date.parse(fr.lastAt || "");
          if (!Number.isFinite(sentMs) || fr.replyAt || brtDay(sentMs) !== today) continue;
          const thread = threadOf(lead);
          const lastMs = Date.parse(thread?.lastAt || "") || 0;
          if (!(lastMs > sentMs + 2 * MIN || (thread?.lastDir === "in" && lastMs > sentMs))) continue;
          const replyMs = fridayReplyMs(lead, await listMessages(repo, thread.id), nowMs);
          if (!Number.isFinite(replyMs)) continue;
          const toTeam = isTeamTime(cfg, replyMs);
          await stampLog(lead, { friday: { ...fr, replyAt: new Date(replyMs).toISOString(), replyTo: toTeam ? "sdrs" : "robo" } });
          if (toTeam && kindOf(product, lead.stage || firstStage(product)) !== "novo") {
            const fresh = await repo.get("leads", lead.id);
            const toStage = firstStage(product);
            await applyStageMove(repo, { lead: fresh || lead, toStage, author: SDR_AUTHOR, now: at })
              .then((moved) => repo.update("leads", lead.id, { ...moved, stage: toStage }))
              .catch((err) => log.warn?.({ lead: lead.id, err: err.message }, "sdr: resposta da sexta não voltou pro Novo lead"));
          }
        }
        const frac = wnow.getUTCHours() + (wnow.getUTCMinutes() >= 30 ? 0.5 : 0);
        const tpl = cfg.templates.fridayReactivation;
        if ((cfg.fridayReactivation || cfg.conversationTest) && cfg.fridayReactivationHours.includes(frac) && sends < CAP
          && (TEMPLATE_BODY[tpl] || "").includes("{{1}}") && (await approvedNames()).has(tpl)
          && !(await campaignBlocked({ product, cfg, tpls: [tpl], nowMs, nowIso, label: "reativação de sexta" }))) {
          const recId = `sdr_friday_${product.id}`;
          const batchKey = `${today}T${frac}`;
          let rec = await repo.get("app_config", recId).catch(() => null);
          if (!rec) rec = await repo.create("app_config", { id: recId, day: today, sent: 0, batch: batchKey, batchSent: 0 });
          if (rec.day !== today) rec = { ...rec, day: today, sent: 0 };
          if (rec.batch !== batchKey) rec = { ...rec, batch: batchKey, batchSent: 0 };
          const perBatch = Math.ceil(cfg.fridayReactivationMax / cfg.fridayReactivationHours.length);
          let quota = Math.min(cfg.fridayReactivationMax - (Number(rec.sent) || 0), perBatch - (Number(rec.batchSent) || 0));
          const cooldownMs = cfg.fridayReactivationCooldownDays * DAY;
          const pool = quota > 0 ? leads
            .filter((l) => eligible(l) && passOn(cfg.fridayReactivation, l))
            .filter((l) => !isWonLead(product, l) && !callbackPending(l, nowMs) && !reactHolds(l))
            .filter((l) => !(l.callAt && Date.parse(brtToIso(l.callAt)) > nowMs))
            // As colunas Dia 2…Dia 7 também são "contato": são a cadência, não a base parada.
            .filter((l) => { const k = kindOf(product, l.stage || firstStage(product)); return !NOMES_DIAS.includes(l.stage) && (k === "contato" || k === "qualificacao" || isNoShowStage(l.stage)); })
            .filter((l) => !teamWindow(l, nowMs, cfg))   // tem dona: é a retomada diária dela
            .filter((l) => !(nowMs - (Date.parse(l.sdrLog?.friday?.lastAt || "") || 0) < cooldownMs))
            .filter((l) => {
              // Parado = 7 dias sem mensagem nenhuma e sem mudar de etapa; e quem
              // disse que não quer não é chamado de novo.
              const t = threadOf(l);
              const team = Object.values(l.sdrTeam || {}).map((e) => Date.parse(e?.at || e?.from || "") || 0);
              if (Math.max(Date.parse(t?.lastAt || "") || 0, Date.parse(l.stageSince || l.createdAt || "") || 0, ...team) > nowMs - 7 * DAY) return false;
              return !(t?.lastDir === "in" && NO_INTEREST_RX.test(plainReply(t.lastText || "")));
            }) : [];
          if (pool.length) {
            // Primeiro quem já conversou com a gente (responde mais e quase não
            // bloqueia), depois os mais novos.
            const talked = new Set((await repo.listWhere("wa_messages", { direction: "in" }, { fields: ["leadId"] }).catch(() => []))
              .map((m) => m.leadId).filter(Boolean));
            pool.sort((a, b) => (talked.has(a.id) ? 0 : 1) - (talked.has(b.id) ? 0 : 1)
              || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
          }
          for (const l0 of pool) {
            if (quota <= 0 || sends >= CAP) break;
            // Relido: outra seção deste ciclo (a escada, a retomada) pode ter
            // falado com ele, e o carimbo de sexta não pode apagar o dela.
            const l = await repo.get("leads", l0.id);
            if (!l || JSON.stringify(l.sdrLog || {}) !== JSON.stringify(l0.sdrLog || {})) continue;
            const thread = threadOf(l);
            try {
              const params = (TEMPLATE_BODY[tpl] || "").includes("{{2}}") ? [greetName(l.name) || "de novo", botPersona(users)] : [greetName(l.name) || "de novo"];
              await sendTemplate({ phone: thread?.phone || digits(l.waPhone || l.phone), name: tpl, params, phoneId, saas: product.id, leadId: l.id, moveCard: false });
              sends++; quota--; stats.friday = (stats.friday || 0) + 1; fridayNow.add(l.id);
              rec = { ...rec, sent: (Number(rec.sent) || 0) + 1, batchSent: (Number(rec.batchSent) || 0) + 1 };
              await repo.update("app_config", recId, { day: rec.day, sent: rec.sent, batch: rec.batch, batchSent: rec.batchSent });
              await stampLog(l, { friday: { lastAt: nowIso, n: (Number(l.sdrLog?.friday?.n) || 0) + 1, stage: l.stage || "" } });
            } catch (err) {
              log.warn?.({ lead: l.id, err: err.message }, "sdr: reativação de sexta falhou");
              await stampLog(l, { friday: { ...(l.sdrLog?.friday || {}), error: String(err.message || err).slice(0, 200), errorAt: nowIso } });
            }
          }
        }
      }
    }

      // ── 4. Resgate do backlog (Qualificando + Nutrição) ──────────────────
      // Campanha (Leo, 24/08): lotes de perBatch a cada meia hora nas janelas
      // configuradas (default 9h→11h30 e 13h→16h BRT), só dia útil, MAIS NOVOS
      // primeiro e Qualificando na frente da Nutrição. Cada lead recebe UMA vez
      // (sdrLog.backlogRescueAt); conversa com atividade nos últimos dias fica
      // de fora (3d qualificação, 7d nutrição); saúde do número em "danger"
      // pausa sozinha. Progresso do lote em app_config (sobrevive a restart).
      for (const { product, cfg } of active) {
        if (!cfg.backlogRescue || sends >= CAP) continue;
        const phoneId = product.waPhoneId || (anyPhone ? null : undefined);
        if (phoneId === null || !wa.configured(phoneId)) continue;
        const frac = wnow.getUTCHours() + (wnow.getUTCMinutes() >= 30 ? 0.5 : 0);
        const isWeekday = wnow.getUTCDay() >= 1 && wnow.getUTCDay() <= 5;
        if (!isWeekday || !cfg.backlogRescueHours.includes(frac)) continue;
        // Pausa pela saúde do número e DISJUNTOR (campaignBlocked): vale mais
        // um resgate pela metade que um número queimado.
        if (await campaignBlocked({ product, cfg, tpls: [cfg.templates.backlogRescue, cfg.templates.backlogRescueNutri], nowMs, nowIso, label: "resgate do backlog" })) continue;
        const mm = wnow.getUTCMinutes() >= 30 ? "30" : "00";
        const ymd = `${wnow.getUTCFullYear()}-${String(wnow.getUTCMonth() + 1).padStart(2, "0")}-${String(wnow.getUTCDate()).padStart(2, "0")}`;
        const batchKey = `${ymd}T${String(wnow.getUTCHours()).padStart(2, "0")}:${mm}`;
        const recId = `sdr_backlog_rescue_${product.id}`;
        let rec = await repo.get("app_config", recId).catch(() => null);
        if (!rec) rec = await repo.create("app_config", { id: recId, batch: batchKey, sent: 0 });
        else if (rec.batch !== batchKey) { rec = { ...rec, batch: batchKey, sent: 0 }; await repo.update("app_config", recId, { batch: batchKey, sent: 0 }); }
        let quota = Math.max(0, cfg.backlogRescuePerBatch - (Number(rec.sent) || 0));
        if (quota <= 0) continue;
        const names = await approvedNames();
        const tplQ = names.has(cfg.templates.backlogRescue) ? cfg.templates.backlogRescue : null;
        if (!tplQ) { stats.skipped++; continue; }
        const tplN = names.has(cfg.templates.backlogRescueNutri) ? cfg.templates.backlogRescueNutri : tplQ;
        const okLead = (l) =>
          (!l.internal || cfg.conversationTest) && !l.formExit && !l.disqualified &&
          !l.whatsappOptOut && !l.whatsappInvalid && !l.sdrOff && digits(l.waPhone || l.phone);
        const IDLE_DAYS = { qualificacao: 3, contato: 7 };
        let pool = allLeads
          .filter((l) => (l.saas || "") === product.id)
          .filter((l) => okLead(l) && !l.callAt && !isWonLead(product, l) && !isNoShowStage(l.stage))
          .filter((l) => !l.sdrLog?.backlogRescueAt && !l.sdrLog?.secondTouchAt && !l.sdrLog?.sendFailedAlertAt)
          .filter((l) => !teamWindow(l, nowMs, cfg)) // tem dona (R-127): é a retomada diária dela
          // Reativado na sexta (agora ou nos últimos 7 dias): não leva outra campanha.
          .filter((l) => !fridayNow.has(l.id) && !(Date.parse(l.sdrLog?.friday?.lastAt || "") > nowMs - 7 * DAY))
          .filter((l) => { const ft = Date.parse(l.sdrLog?.firstTouchAt || ""); return !(Number.isFinite(ft) && nowMs - ft < SECOND_TOUCH_MAX_MS); })
          .map((l) => ({ l, kind: kindOf(product, l.stage || firstStage(product)) }))
          // Com a ESCADA ligada, Qualificando é dela (seção 1c): a campanha
          // fica só com a Nutrição, senão o mesmo lead levaria a retomada por
          // duas frentes com réguas diferentes.
          .filter((x) => x.kind === "contato" || (x.kind === "qualificacao" && !cfg.ladder));
        // ORDEM POR ENGAJAMENTO (Leo, 24/08): quem JÁ conversou com a gente
        // alguma vez vai primeiro — responde mais e quase nunca bloqueia. Lead
        // que nunca respondeu nada é o de maior risco de bloqueio/denúncia,
        // então fica no fim: se o disjuntor cortar a campanha, o que já saiu é
        // justamente a parte boa da base.
        const engagedThreads = new Set((await repo.listWhere("wa_messages", { direction: "in" }, { fields: ["leadId"] }).catch(() => []))
          .map((m) => m.leadId).filter(Boolean));
        pool.sort((a, b) => {
          const ea = engagedThreads.has(a.l.id) ? 0 : 1, eb = engagedThreads.has(b.l.id) ? 0 : 1;
          if (ea !== eb) return ea - eb;
          if (a.kind !== b.kind) return a.kind === "qualificacao" ? -1 : 1;
          return String(b.l.createdAt || "").localeCompare(String(a.l.createdAt || ""));
        });
        for (const { l, kind } of pool) {
          if (quota <= 0 || sends >= CAP) break;
          const idleMs = IDLE_DAYS[kind] * 24 * HOUR;
          const thread = await findThreadByPhone(repo, l.waPhone || l.phone);
          const lastAt = Date.parse(thread?.lastAt || "") || 0;
          const since = Date.parse(l.stageSince || l.createdAt || "") || 0;
          if (Math.max(since, lastAt) > nowMs - idleMs) continue; // atividade recente: fora
          const nome = greetName(l.name);
          const tpl = kind === "contato" ? tplN : tplQ;
          try {
            const params = tpl === cfg.templates.backlogRescueNutri
              ? [nome || "de novo", botPersona(users)]
              : [nome || "de novo"];
            await sendTemplate({ phone: thread?.phone || digits(l.waPhone || l.phone), name: tpl, params, phoneId, saas: product.id, leadId: l.id, moveCard: false });
            sends++; stats.backlogRescue++; quota--;
            rec = { ...rec, sent: (Number(rec.sent) || 0) + 1 };
            await repo.update("app_config", recId, { batch: rec.batch, sent: rec.sent });
            await stampLog(l, { backlogRescueAt: nowIso });
          } catch (err) {
            log.warn?.({ lead: l.id, err: err.message }, "sdr: resgate do backlog falhou");
            await stampLog(l, { backlogRescueError: String(err.message || err).slice(0, 200) });
          }
        }
      }
    return stats;
  }

  return { tick, approvedNames };
}

// Gancho do webhook pra CADA mensagem recebida (depois de fluxos/regras):
//   1. Resposta a um lembrete de call vira confirmação (callConfirmed) ou
//      alerta quente pra gente assumir (remarcação e qualquer outra resposta).
//      Só age quando um lembrete DESTE horário de call já saiu.
//   2. Resposta ao 1º TOQUE do robô (até 72h) vira alerta quente — o mesmo
//      pop-up que a saudação automática sempre gerou (thread.callFlow); a
//      conversa aberta pelo robô não tem callFlow, então a cobertura vem daqui.
// Conversa normal não passa por nenhum dos dois. Best-effort: nunca derruba a
// entrega do webhook.
const FIRST_TOUCH_HOT_MS = 72 * HOUR;
export async function handleSdrInbound(repo, { message, now = new Date() } = {}) {
  const thread = await findThreadByPhone(repo, message?.from || "");
  if (!thread?.leadId) return null;
  const lead = await repo.get("leads", thread.leadId);
  if (!lead) return null;

  // ── 1. Lembrete pendente deste horário de call ────────────────────────────
  const log0 = lead.confirmLog;
  const callMs = lead.callAt ? Date.parse(brtToIso(lead.callAt)) : NaN;
  const askedByBot = !!log0 && log0.at === lead.callAt
    && [log0["24h"], log0.manha, log0["2h"], log0["1h"], log0["10min"]].some((v) => typeof v === "string" && v.length > 0 && !v.startsWith("erro:") && !agentHeld(v));
  // LEAD JÁ ESTÁ NA CONVERSA (Leo, 24/08): "já estou na sala", "já conversamos",
  // "estou aguardando na reunião" — o lembrete seguinte não pode chamar pra uma
  // conversa que já está acontecendo (prod 24/08: o lead avisou às 17h01 que já
  // estava falando com o especialista e às 17h50 levou "começa em 10 minutos").
  // Carimba os passos restantes DESTE horário como feitos.
  // "não consigo entrar na sala" é o oposto disso: segue pro alerta, que é onde
  // gente aparece pra ajudar.
  const inboundText = norm(message?.text || "");
  if (Number.isFinite(callMs) && lead.callAt && IN_CALL_RX.test(inboundText) && !/\bnao\b/.test(inboundText)) {
    const base = log0 && log0.at === lead.callAt ? log0 : { at: lead.callAt };
    const stamped = { ...base };
    for (const r of REMINDERS) if (!stamped[r.key]) stamped[r.key] = "na-conversa";
    await repo.update("leads", lead.id, { confirmLog: stamped });
    return "in-call";
  }
  if (askedByBot && Number.isFinite(callMs) && callMs > now.getTime()) {
    const verdict = classifyReminderReply(message?.text || "");
    if (verdict === "confirm") {
      if (!lead.callConfirmed) {
        // O link do Meet vai na sequência, pelo poller (seção 2c): o lembrete
        // pediu "um ok que te passo o link", e o ok tem que virar link.
        await repo.update("leads", lead.id, { callConfirmed: true, confirmLog: { ...log0, confirmed: now.toISOString() } });
      }
      return "confirmed";
    }
    // Saudação pura ("bom dia"), reação sem emoji legível e resposta automática
    // da loja do lead: nem confirmação nem gente (raio-x 30/09: eram ~40 dos 58
    // alertas "respondeu o lembrete", e o carimbo calava o aviso de ligação da
    // seção 2b). O cérebro responde a saudação e pede a positiva.
    if (verdict === "greeting" || verdict === "ack" || verdict === "auto") return verdict;
    // Remarcação ou resposta que o robô não entende: gente assume. Um alerta
    // por horário de call (remarcou = pode alertar de novo). Pedido de
    // remarcação também SUSPENDE os lembretes deste horário (seção 2).
    if (lead.sdrLog?.confirmAlertFor === lead.callAt) return null;
    await raiseAlert(repo, thread, {
      text: verdict === "reschedule"
        ? `Quer remarcar a call: "${String(message?.text || "").slice(0, 160)}"`
        : `Respondeu o lembrete da call: "${String(message?.text || "").slice(0, 160)}"`,
    });
    await repo.update("leads", lead.id, {
      sdrLog: { ...(lead.sdrLog || {}), confirmAlertFor: lead.callAt },
      ...(verdict === "reschedule" ? { confirmLog: { ...(log0 || { at: lead.callAt }), rescheduleAskedAt: now.toISOString() } } : {}),
    });
    return "alert";
  }

  // ── 2. Resposta quente ao 1º toque do robô ────────────────────────────────
  // Com a CONVERSA da Fase 2 ligada (real ou modo teste), quem responde é o
  // sdr-brain (que levanta alerta só nos handoffs) — pop-up em toda resposta
  // viraria ruído.
  const product = lead.saas ? await repo.get("products", lead.saas) : null;
  if (conversationActive(sdrBotConfig(product), lead)) return null;
  const ft = lead.sdrLog?.firstTouchAt;
  if (ft && ["text", "template"].includes(lead.sdrLog?.firstTouchVia)
    && now.getTime() - Date.parse(ft) <= FIRST_TOUCH_HOT_MS) {
    await raiseAlert(repo, thread, { text: String(message?.text || "").slice(0, 300) });
    return "hot";
  }
  return null;
}

// Poller de produção: 60s (o lembrete de 10min precisa de granularidade fina),
// single-flight, primeiro passe logo após o boot. No-op sem produto ligado.
export function startSdrFlow(repo, { whatsapp, autoCallMeet = null, intervalMs = 60_000, log = console } = {}) {
  const runner = makeSdrRunner({ repo, whatsapp, autoCallMeet, log });
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await runner.tick(); }
    catch (err) { log.warn?.({ err: err.message }, "poller do SDR automatizado falhou"); }
    finally { running = false; }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  setTimeout(run, 25_000).unref?.();
  return { stop: () => clearInterval(timer), run };
}
