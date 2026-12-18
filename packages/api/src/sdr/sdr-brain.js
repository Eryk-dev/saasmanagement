// SDR conversacional (Fase 2 do SDR automatizado): responde a mensagem do lead
// no WhatsApp e marca a call sozinho. A IA (anthropic.sdrDecide) é SÓ a cabeça:
// devolve uma ação de lista fechada; quem valida e executa é este motor, com
// as travas todas do lado determinístico:
//
//   - horário de agendamento TEM que estar na lista de horários livres reais
//     (agenda-slots.js) — horário inventado vira re-oferta dos 2 primeiros;
//   - movimento de card SÓ pelo caminho canônico (applyStageMove), com o
//     arquivo do callAt antigo (callHistory) igual ao PATCH da API;
//   - cancelamento do lead desmarca DE VERDADE (cancelCall): card volta pra
//     qualificação, lembretes param, convite do Meet morre e a resposta
//     pergunta se quer remarcar; horários só depois do consentimento;
//   - trava de preço: se a resposta da IA citar valor, ela é trocada pelo
//     desvio com autoridade (a IA nunca fala número com lead);
//   - handoff silencia o robô na conversa até um humano falar; mensagem humana
//     recente também silencia; teto de mensagens por conversa/dia;
//   - roda SÓ com product.sdrBot.conversation ligado (chave separada da Fase 1,
//     nasce desligada: só liga depois da bateria de replay — sdr-replay.js).
//
// Chamado pelo webhook DESTACADO (sem await): a resposta da Meta não espera a
// IA. Um pequeno atraso antes do envio faz o ritmo parecer de gente.
import { findThreadByPhone, listMessages, recordMessage, findLeadByPhone, linkThreadToLead, waMatchKey } from "../whatsapp/wa-store.js";
import { digits } from "../whatsapp/whatsapp.js";
import { kindOf, firstStage, stageByKind, isWonLead } from "../crm/stages.js";
import { brtToIso, applyStageMove, onOutboundMessage, autoLeadOwner, logActivity, initialNextActionAt } from "../crm/lead-flow.js";
import { raiseAlert } from "../whatsapp/wa-call-flow.js";
import { gradeRulesOf, leadGrade } from "../metrics/metrics-core.js";
import { slotLabel, slotLabelFull, wallNow, spreadPair, wholeHourSlots, activeHolds, holdSlots, releaseHolds } from "../crm/agenda-slots.js";
import { sdrSlotsForLead, sdrAgendaWindow } from "./sdr-agenda.js";
import { sdrBotConfig, leadDigest, conversationActive, agentOwns, leadPainFocus, greetName, leadGreetName, SDR_AUTHOR, DEVICE_TIP, classifyReminderReply, leadPersona } from "./sdr-flow.js";
import { humanOwnerOf } from "../shared/sdr-bot-user.js";
import { transcriber as defaultTranscriber } from "../whatsapp/transcribe.js";
import { FORM_MSG_RX, SLOTS_RX, OFFER_CUE_RX, isOfferMsg, ACCEPT_RX, offeredSlotsIn, liveOfferedSlots, acceptedSlot, AUTO_REPLY_RX, BARE_HOUR_RX, collapseSameDay, expandSameDay, DEMO_RX, PITCH_RX } from "./sdr-signals.js";
import { transcribeInbound } from "../whatsapp/wa-transcribe.js";
import { AFFILIATE_RX, DAY_WORD_RX, HAS_HOUR_RX, INTEREST_RX, NO_INTEREST_RX, LEAD_MOBILE_RX, DENY_CALL_RX, PERIOD_ASK_RX, PRICE_ASK_RX, WAITING_ROOM_RX, OBJECTION_RX, OEM_NO_RX, bareHour, leadEngaged, lastInboundText, plainReply, requestsCancellation, rescheduleReply, classifyInbound, asksReschedule, burstInboundText, callbackDay, statedPainOf, isNonAnswer, CONFUSED_RX, CLOSING_RX, POSTPONE_RX, SCHEDULE_WORDS_RX, referralIn, DEMO_COST_RX, WEAK_PROFILE_RX, noBusiness, EXPLAIN_HERE_RX, ONBOARDING_RX, COMPLAINT_RX, asksHalfHour } from "./sdr-intents.js";
import { SDR_TEMPLATES } from "./sdr-templates.leverads.js";
import { resolveWabaId } from "../whatsapp/wa-health.js";
import { stateOf, humanMuteHolds, GREETING_GAP_MS, DAILY_CAP, botTalkLast24h, handoffHolds, isReturningByForm, callbackPending } from "./sdr-state.js";
import { teamHold } from "./sdr-team.js";
import { PRICE_RX, PRICE_BASE, leaksPrice, REDIRECT_RX, DRY_REFUSAL_RX, FAKE_OFFER_RX, PROMISE_RX, CALLBACK_PROMISE_RX, SCHEDULE_ASK_Q_RX, DEVICE_ASK_RX, stripDuration, stripDeviceAsk, sameSentence, alreadySaid, isFreshOffer, realOfferOf, discoveryQuestionFor, GREETING_Q_RX, isRealQuestion, nextQuestionFor, DAY_PROPOSAL_RX, makeDraft, validateDraft } from "./sdr-guards.js";
import { reofferText, offerLine, NO_SLOT_TEXT } from "./sdr-offer.js";
import { videoFor, videoKindForScript } from "./sdr-video.js";
import { replyCampaignFor, broadcastReplyDecision } from "./sdr-broadcast-reply.js";
import { campaignTokens, interpolate } from "../shared/campaign-tokens.js";
// Compat: quem importava daqui continua funcionando (replay, testes).
export { bareHour, DEMO_RX, PITCH_RX, PRICE_RX, stripDuration, stripDeviceAsk, sameSentence };
// Sombra do estado (15/10): divergências entre stateOf e a conta do cérebro,
// neste processo (capado em 50). Os testes de cena asseveram que fica vazio.
export const shadowStats = { factsDiff: [], shadowDiff: [] };
import { upsertNotification } from "../tasks/tasks-core.js";

const HOUR = 3_600_000;
const MIN = 60_000;
// Perguntas da RÉGUA DA CALL (lembretes e roteiro): quem responde é
// handleSdrInbound/o roteiro, nunca a "pergunta pendente" da descoberta.
const REMINDER_Q_RX = /me confirma por aqui|consegue me confirmar|posso contar com sua presen|tudo certo\?\s*$|pode ser\?\s*$/i;
const BRAIN_KINDS = new Set(["novo", "contato", "qualificacao", "call"]);
// O pitch (ou o convite de demonstração) já saiu nesta conversa? Então NADA
// disso se repete (Leo, 22-23/08): capacidade já listada não se re-lista, as
// mensagens seguintes referenciam curto e trazem só o novo. O template do 1º
// toque também conta como pitch feito.
// Horário já oferecido não se repete enquanto o lead não escolher (Leo,
// 23/08): a re-oferta a cada resposta soa insistente (e o modelo ainda
// rotulava o dia errado ao re-citar de cabeça).
// (SLOTS_RX, OFFER_CUE_RX e isOfferMsg vivem em sdr-signals.js: a cobrança
// da oferta no sdr-flow usa a mesma régua.)
// VALOR dito por nós. PREÇO É CONVERSA DA CALL (Leo, 18/09): a LeverAds tem
// planos diferentes e o plano certo sai da escuta das dores na call de vendas,
// então nenhum número, faixa, parcela, desconto ou NOME de plano sai do robô
// (nem de gente pelo WhatsApp: ver a escada de preço lá embaixo). O "piso de
// preço" do raio-x de 17/09 (robô dizia "a partir de R$ X") durou um dia:
// saiu por decisão do Leo em 18/09. A régua é única: o replay importa daqui.
// Auto-atendimento do OUTRO lado (visto 23/08: "MAF Imports agradece seu
// contato. Como podemos ajudar? informe os 7 últimos números do chassi"):
// resposta instantânea de loja não é gente — responder vira robô falando com
// robô. Só se aplica à PRIMEIRA resposta da conversa; gente de verdade escrevendo
// depois segue o fluxo normal.
// Lead sinalizou INTERESSE ("sim", "ajudaria", "quero"...): a resposta tem
// que puxar o próximo passo. O prompt já manda, mas prompt não é garantia —
// a trava de beco (motor) emenda a oferta quando a IA esquecer (caso Daniel,
// 23/08: "Opa sim" respondido com afirmação solta matou a conversa).
// Oferta FANTASMA: a IA cita horários "que te passei" sem nunca ter passado
// nenhum (visto 25/08 com o Gabriel, logo depois da retomada — que é template
// SEM horário). Prompt já proíbe; aqui o motor garante, trocando a frase
// mentirosa pela oferta de verdade.
// AFILIADO da Shopee/ML (Leo, 25/08): divulga produto dos outros por comissão,
// não tem conta de vendedor nem anúncio pra clonar — não é cliente. O robô
// marcou call pra uma afiliada e ainda manteve o horário "pro especialista
// avaliar", queimando agenda. Aqui o motor bloqueia: não agenda, desmarca o que
// já estava marcado e chama gente. Sem \b no fim (o \b do JS é ASCII).
// Dia SOLTO sem hora ("retomar amanhã", "que tal na terça?"): o lead não tem o
// que responder e a conversa gasta mais uma rodada. Se a resposta propõe dia e
// não escreve NENHUMA hora, o motor emenda o par real (visto 25/08, Gabriel).
// Sem \b no fim de propósito: o \b do JavaScript é ASCII, então "amanhã," não
// fecha fronteira e a palavra escapava da checagem.
// Recusa SECA de horário ("esse horário não consigo"): quando o horário caiu
// depois de a gente oferecer, a resposta tem que pedir desculpa e dizer que
// outro cliente pegou. Sem \b no fim (o \b do JS é ASCII).
// ── Ajustes do Leo, 08/10 ───────────────────────────────────────────────────
// NÚMERO SOLTO depois da oferta é HORA. O lead respondeu "18" a "terça às 17h
// ou quarta às 17h" e o robô devolveu "consigo segunda às 9h ou segunda às
// 13h" + "qual dia você prefere?". Hora entre 6 e 21; fora disso não é hora.
// LEAD SEM INTERESSE / PEDIU PAUSA ("não tenho mais interesse, vamos pausar
// por enquanto"): o robô respondeu com a explicação de preço (a escada contava
// pedidos de preço antigos). Aqui a conversa fecha com acolhimento, sem venda,
// e o time decide o destino do card. Texto já normalizado (sem acento).
// PROMESSA DE VOLTAR DEPOIS ("consigo ver um horário na quarta que vem e te
// confirmo em minutos"): ninguém volta, o lead morre esperando (Tiago, 21/09).
// A lista de horários É a agenda: a resposta sai com ela, agora.
// Pergunta solta de dia/horário ao lado de uma oferta concreta ("qual dia você
// prefere?" depois de "consigo X ou Y"): duas perguntas, nenhuma resposta.
// ── Ajustes do Leo, 17/09 ───────────────────────────────────────────────────
// OFERTA DE VERDADE ≠ qualquer menção de horário. "Consigo hoje às 14h ou
// amanhã às 9h, qual fica melhor?" é oferta; "agendado então pra amanhã
// (17/09) às 13h", "nossa conversa é hoje às 13h" (lembrete) e "confirmando
// nossa conversa amanhã às 13h" NÃO são. O robô do Renan (16/09) leu o próprio
// lembrete como "horários que te passei" e insistiu numa oferta que nunca fez.
// DURAÇÃO INVENTADA: "é uma conversa de 20 minutos" saiu em 9 conversas no
// dia 17/09; a duração é de acordo com a necessidade do lead, então o motor
// tira o número da frase. "Em menos de 5 minutos" (pitch OEM) não é duração
// de conversa e fica de fora pelo lookbehind.
// CELULAR × COMPUTADOR: nunca perguntar por onde o lead entra; quando ele
// fala em celular, "pode sim" + a recomendação do computador por perto.
// LEAD NEGA A CONVERSA MARCADA ("não tenho call às 13h", "não marquei nada"):
// o card pode estar errado (foi o caso do Renan, 16/09) e quem confere é gente.
// DESCOBERTA ANTES DO HORÁRIO: só oferece horário depois que o lead disse que
// a ferramenta ajudaria ou pediu pra agendar. A mensagem automática do form
// ("quero saber mais sobre a LeverAds. Minha operação: ...") não conta: tem
// "quero" mas é o clique do botão, não a pessoa respondendo (Eduardo, 15/09).
// Pedido de dia/período do lead: aí a oferta pode pular a vaga de hoje.
// Só frases que SÓ robô de atendimento escreve. Nada de "esse número é do…" ou
// "clique no link", que gente de verdade também manda ("esse número é do meu
// sócio") — o preço do falso positivo aqui é o robô emudecer com uma pessoa
// falando, e a saída errada já tem a trava de redirecionamento embaixo.
// (AUTO_REPLY_RX vive em sdr-signals.js: o webhook usa a mesma régua pra não
// tratar resposta automática de loja como resposta ao lembrete.)

// REDIRECIONAMENTO PRA OUTRO CANAL. O robô É o canal: mandar o lead pra outro
// número/link de WhatsApp nunca é resposta certa. Em prod 24/08 (Alexandre) a
// resposta automática do LEAD dizia "aqui é o pós-vendas, para VENDAS clique em
// wa.me/…" e a IA leu aquilo como instrução PRA ELA, devolvendo o lead pro
// número da própria empresa dele. Texto que veio do outro lado é dado, nunca
// ordem — e esta trava é o que garante isso na saída, inclusive quando a IA
// escreve o telefone em vez do link. (Link de reunião não cai aqui: quem manda
// o Meet é o lembrete do sdr-flow, e ele não tem dígito em forma de telefone.)

// O LEAD pedindo preço (≠ PRICE_RX, que pega VALOR dito por nós).


// Cancelamento inequívoco continua valendo se a IA tentar oferecer outra call.
// Problema para acessar o link e negação do cancelamento não são ausência.


// Ponte pro humano quando o lead insiste no preço pela TERCEIRA vez: promete
// gente, nunca número nem "te passo o valor por aqui" (o preço só aparece na
// call, e o alerta que sai junto diz isso pra quem assume).
function priceBridgeText(nome) {
  return `Entendo${nome ? ` ${nome}` : ""}, vou pedir pra alguém do time falar contigo por aqui`;
}
// Desvio de preço colado na CONFIRMAÇÃO do horário (aceite + "qual o valor?"
// na mesma mensagem): sem número, sem plano, e sem repetir a pergunta de
// agenda que acabou de ser respondida.
function priceAfterBookingText(nome, { script = "" } = {}) {
  if (SCRIPT_PRICE_TEXT[script]) return SCRIPT_PRICE_TEXT[script];
  return `Sobre o valor${nome ? ` ${nome}` : ""}: os planos são variáveis, ${PRICE_BASE}. O ideal pra sua operação o especialista te mostra nessa conversa`;
}
// Lead na sala do Meet esperando (texto já normalizado, sem acento).
// Objeção/desistência (texto normalizado) depois da call marcada.

// SEGUNDA vez que o lead pede preço (Leo, 18/09). Nem repetir a parede (foi o
// que fez a lead da RT Eleven encerrar em 24/08), nem gente mandar o valor
// pelo WhatsApp (o remendo depois daquele dia), nem o piso do catálogo (o
// raio-x de 17/09): o robô explica o PORQUÊ com honestidade e puxa pra call,
// que é onde o preço existe. São planos diferentes, e o certo pra cada
// operação sai da escuta das dores.
function priceExplainText(nome, { callAt, slots, slotsOffered, offered = [], wnow, script = "" }) {
  const oi = nome ? `Te explico o porquê ${nome}:` : "Te explico o porquê:";
  const motivo = `${oi} a gente tem planos diferentes${SCRIPT_PRICE_TEXT[script] ? "" : ", a partir de R$500 mensais"}, e qual faz sentido pra você depende da sua operação. Por isso o valor exato a gente só fecha na conversa com o especialista, depois de ouvir o seu cenário, senão eu te passo um número que não é o seu.`;
  // "call" nunca chega ao lead (R-006) e "horários que te passei" é a frase
  // proibida (R-025): a repescagem escreve os horários ofertados (15/10).
  if (callAt) return `${motivo} Na nossa conversa de ${slotLabelFull(callAt, wnow)} o especialista já te mostra o plano certo e o valor.`;
  if (slotsOffered && offered.length) return `${motivo} ${offerLine(offered, { style: "fica-melhor", wnow })}`;
  return `${motivo} ${offerLine(slots, { wnow, empty: "periodo" })}`;
}

// A resposta é requentada? Compara com o que o robô JÁ mandou nesta conversa,
// sem pontuação/acento: 75% das palavras de conteúdo repetidas é a MESMA frase
// pro lead ("primeiro entendemos o cenário" × "primeiro a gente entende o
// cenário" foi o par que perdeu a lead da RT Eleven em 24/08). O limiar deixa
// passar oferta de horário nova, que compartilha o esqueleto mas troca os dados
// ("consigo amanhã às 10h ou às 14h" × "consigo hoje às 17h ou às 19h").
// Confirmação curta ("Perfeito", "Combinado", "Isso") PODE repetir: é assim que
// gente fala. A trava é pra frase de conteúdo — pitch, deflexão, convite.

// "sexta, 22/08, 10h32 (hora de Brasília)" — o relógio que a IA enxerga.
const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
function nowLabelOf(wnow) {
  const p2 = (n) => String(n).padStart(2, "0");
  return `${WEEKDAYS[wnow.getUTCDay()]}, ${p2(wnow.getUTCDate())}/${p2(wnow.getUTCMonth() + 1)}, ${wnow.getUTCHours()}h${p2(wnow.getUTCMinutes())} (hora de Brasília)`;
}

// ── ROTEIRO LEVER OEM (doc do Leo, 05/10/2026: "FLUXO ROBÔ AGENDAMENTO E
// CONFIRMAÇÃO LEVER OEM") ──────────────────────────────────────────────────
// Lead que veio pelo OEM anda num roteiro FIXO, mensagem por mensagem; a IA
// só entra no que o roteiro não cobre (dúvida técnica, objeção, remarcação,
// pedido de outro dia). Copy do documento, só com o nome e o horário vivos.
//   M1 abordagem           = 1º toque (sdr-flow.js, firstTouchOemText)
//   M2 agendamento         = "sim" à abordagem → convite + par de horários
//   M3 confirmação 1       = horário escolhido → reserva + "posso contar com sua presença?"
//   M4 confirmação 2       = "sim" → computador, quem decide junto, acesso e lembrete
//   preço após a abordagem = resposta oficial + o mesmo par de horários
// Os lembretes do dia (8h · 2h · 10min) vivem no sdr-flow.js (reminderTextOem).
//
// ROTEIRO LEVER PRICE (copy alinhada com o Leo, 08/10/2026): o lead de PRICE
// anda no MESMO esqueleto (M1..M4 + preço), com a copy própria. Pra não soar
// repetitivo (feedback do Leo no rascunho), o pitch é dito uma vez só na M1;
// a M2 só acrescenta o DRE e os horários, a M3 só reserva. M4 é a mesma do
// OEM (não fala de produto). O preço do Price depende do VOLUME de anúncios
// (é o que define o pacote), e a resposta diz isso sem número nem plano.
// 24/11 (Leo): a resposta de preço ganha a base ("a partir de R$500 mensais" +
// garantia), nos dois roteiros e na resposta geral.
// 03/12 (Eryk, depois de a Ana apontar "oem a partir de 299" e "price a partir
// de 500" como erro): a base fica só na resposta geral (LeverAds). Lead de OEM
// e de Price volta a ouvir a copy do roteiro sem número, como era antes.
const PRICE_BASE_SENTENCE = `Pra você ter uma base, ${PRICE_BASE}.`;
const OEM_PRICE_TEXT = `O investimento depende da sua operação e das suas necessidades. Na demonstração, nosso especialista entende melhor o seu cenário e apresenta os planos e valores mais adequados para o momento da sua empresa.`;
const PRICE_PRICE_TEXT = `O investimento depende do volume de anúncios da sua operação. Na demonstração, nosso especialista entende melhor o seu cenário e apresenta o plano mais adequado para o momento da sua empresa.`;
const SCRIPT_PRICE_TEXT = { oem: OEM_PRICE_TEXT, price: PRICE_PRICE_TEXT };
// Resposta curta e positiva do lead ("sim", "pode ser", "ajudaria", "ok") que
// move o roteiro; negativa, ressalva ou pedido de mudança fica com a IA.
const oemVoc = (nome, word) => (nome ? `${word} ${nome}.` : `${word}.`);
const oemOfferLine = (pair, wnow) => offerLine(pair, { style: "tenho-agenda", wnow });
function oemScheduleParts(nome, pair, wnow) {
  return [
    `${oemVoc(nome, "Maravilha")} Pelo que você me passou no formulário, faz sentido te mostrar a plataforma. A demonstração é focada na operação de autopeças e principalmente em ganhar escala na criação dos anúncios com compatibilidade através do OEM.`,
    oemOfferLine(pair, wnow),
  ];
}
function priceScheduleParts(nome, pair, wnow) {
  return [
    `${oemVoc(nome, "Maravilha")} Pelo que você me passou no formulário, faz sentido te mostrar isso rodando na prática, inclusive o DRE que a plataforma gera a partir das suas vendas.`,
    oemOfferLine(pair, wnow),
  ];
}
const scriptScheduleParts = (script, nome, pair, wnow) =>
  (script === "price" ? priceScheduleParts : oemScheduleParts)(nome, pair, wnow);
function oemBookingParts(nome, quando) {
  return [
    `Perfeito${nome ? `, ${nome}` : ""}. Ficou então para ${quando}.`,
    "É uma conversa rápida, em torno de 30/40 minutos e o especialista vai te mostrar na prática como a Lever pode ajudar a escalar suas vendas através de anúncios feitos com agilidade e estratégia.",
    "Vou deixar esse horário reservado para você. Posso contar com sua presença?",
  ];
}
function priceBookingParts(nome, quando) {
  return [
    `Perfeito${nome ? `, ${nome}` : ""}. Ficou então para ${quando}. É uma conversa rápida, em torno de 30/40 minutos, direto na plataforma.`,
    "Vou deixar esse horário reservado para você. Posso contar com sua presença?",
  ];
}
const scriptBookingParts = (script, nome, quando) =>
  (script === "price" ? priceBookingParts : oemBookingParts)(nome, quando);
function oemCommitParts(nome) {
  return [
    `${oemVoc(nome, "Combinado então")} Se possível, acesse pelo computador ou notebook para conseguir visualizar melhor todos os detalhes, ok?`,
    "E, se tiver mais alguém envolvido na decisão, pode convidar para participar também. Assim conseguimos tirar todas as dúvidas de uma vez.",
    "Te envio o acesso e um lembrete antes da reunião. Até lá!",
  ];
}

// Resposta OFICIAL de preço (copy do Leo, 23/08) — o texto que entra no lugar
// de QUALQUER resposta da IA que tenha citado valor. Sem horário junto: a
// re-oferta de agenda colada no preço soava insistente. Lead de OEM ouve a
// copy do roteiro de 05/10.
function priceDeferral(nome, { script = "" } = {}) {
  if (SCRIPT_PRICE_TEXT[script]) return SCRIPT_PRICE_TEXT[script];
  const oi = nome ? `${nome}, os` : "Os";
  return `${oi} planos são variáveis: é na conversa que o especialista orienta o valor ideal de investimento, de acordo com as necessidades da sua operação. ${PRICE_BASE_SENTENCE}`;
}

// Confirmação de agendamento ENXUTA (Leo, 23/08), na letra da Manuela
// (minerado ago/2026: "Certinho, agendado então para amanhã 15:30h", vocativo
// sem vírgula, "te chamo aqui"): combinado por escrito + aviso do convite por
// e-mail (SÓ quando o card tem e-mail, senão vira promessa falsa e o link
// chega pelo lembrete de 10min) + sócio/decisor + aviso de lembrete. Sem
// re-descrever a demonstração e sem pedir e-mail.
function bookingConfirmText(nome, quando, hasEmail) {
  const convite = hasEmail ? ", o convite vai chegar no seu e-mail" : "";
  return `Perfeito${nome ? ` ${nome}` : ""}, agendado então pra ${quando}${convite}. Se tiver sócio ou alguém que decida junto, chama junto que rende mais. Te chamo aqui um pouco antes com o lembrete!`;
}

// Remarcação: confirmação CURTA (a íntegra com sócio+lembrete já foi dita na
// marcação; repetir palavra por palavra soa robô — Gilberto, 23/08). "Convite
// atualizado" só quando o convite existe de verdade (o moveCallMeet PATCHa o
// evento e o Google manda o e-mail de atualização).
function rebookConfirmText(nome, quando, conviteAtualizado) {
  return `Perfeito${nome ? ` ${nome}` : ""}, remarcado então pra ${quando}${conviteAtualizado ? ", o convite atualizado vai chegar no seu e-mail" : ""}!`;
}

// Primeiro consente e pergunta; a escolha de horário é outra etapa (21/09).
function cancelConfirmText(nome) {
  const oi = `Tranquilo${nome ? ` ${nome}` : ""}, sem problemas, já desmarquei aqui`;
  return [oi, "Você gostaria de remarcar?"];
}

// Horário que a gente OFERECEU e o lead escolheu, mas foi preenchido no meio do
// caminho (Leo, 25/08): a culpa é da nossa agenda, não dele. Então pede
// desculpa e diz o que houve de verdade — "não consigo" seco depois de ter
// oferecido soa descaso.

// Marca (ou remarca) a call pelo MESMO caminho do PATCH da API: applyStageMove
// no movimento de etapa, callHistory quando o horário antigo já passou, GPS no
// compromisso e callConfirmed zerado (a confirmação é do horário novo).
export async function bookCall(repo, { lead, product, at, closer, author = SDR_AUTHOR, now = new Date() }) {
  const target = stageByKind(product, "call");
  if (!target) throw new Error("funil sem etapa de call");
  // QUANDO a marcação foi feita. É o que deixa o lembrete de véspera saber que
  // o combinado é fresco: marcou "amanhã às 14h" agora às 13h55 e a véspera
  // (24h antes) cairia 5 minutos depois — confirmação de algo que acabou de ser
  // combinado (sdr-flow.js, VESPERA_MIN_GAP_MS).
  const patchExtra = { callConfirmed: false, callSetAt: new Date(now).toISOString() };
  const oldAt = String(lead.callAt || "");
  if (oldAt && oldAt !== at) {
    const oldT = Date.parse(brtToIso(oldAt));
    const hist = Array.isArray(lead.callHistory) ? lead.callHistory : [];
    if (Number.isFinite(oldT) && oldT < now.getTime() && !hist.some((h) => String(h?.at || "") === oldAt)) {
      patchExtra.callHistory = [...hist, { at: oldAt, closer: lead.closer || "" }].slice(-60);
    }
  }
  let moved = {};
  if (lead.stage !== target.stage) {
    moved = await applyStageMove(repo, { lead, toStage: target.stage, patch: { callAt: at, closer }, author, now });
    moved.stage = target.stage;
  } else {
    moved.nextActionAt = brtToIso(at); // remarcação na mesma etapa: GPS segue o compromisso
  }
  return repo.update("leads", lead.id, { ...patchExtra, ...moved, callAt: at, closer });
}

// DESMARCA a call sem horário novo pelo caminho canônico: o card volta pra
// qualificação (etapa de call sem callAt é card fantasma — Agenda, slot do
// closer e lembretes do sdr-flow leem callAt), a confirmação zera e horário
// antigo que JÁ passou vira histórico, igual ao PATCH da API.
export async function cancelCall(repo, { lead, product, author = SDR_AUTHOR, now = new Date() }) {
  const patchExtra = { callAt: "", callConfirmed: false };
  const oldAt = String(lead.callAt || "");
  if (oldAt) {
    const oldT = Date.parse(brtToIso(oldAt));
    const hist = Array.isArray(lead.callHistory) ? lead.callHistory : [];
    if (Number.isFinite(oldT) && oldT < now.getTime() && !hist.some((h) => String(h?.at || "") === oldAt)) {
      patchExtra.callHistory = [...hist, { at: oldAt, closer: lead.closer || "" }].slice(-60);
    }
  }
  const target = stageByKind(product, "qualificacao") || stageByKind(product, "contato") || { stage: firstStage(product) };
  let moved = {};
  if (target.stage && lead.stage !== target.stage) {
    moved = await applyStageMove(repo, { lead, toStage: target.stage, patch: patchExtra, author, now });
    moved.stage = target.stage;
  }
  return repo.update("leads", lead.id, { ...patchExtra, ...moved });
}

export function makeSdrBrain({ repo, whatsapp: wa, anthropic, aiFor = () => anthropic, autoCallMeet = null, cancelCallMeet = null, transcriber = defaultTranscriber, log = console, now = () => new Date(), replyDelayMs = 6000, partDelayMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  // ÁUDIO do lead: 13% das mensagens recebidas (mineração) — sem isso, todo
  // áudio viraria handoff. Transcreve a nota de voz (cache wa_media primeiro,
  // Graph depois) e grava o texto NA mensagem (campo transcript), então a
  // conversa inteira fica legível pra IA nas próximas decisões também.
  // Falhou/não configurado: segue como "🎤 áudio" e o prompt manda pra humano.
  // Transcrição num lugar só (wa-transcribe.js): o webhook transcreve a
  // resposta ao lembrete antes de classificar, e o texto fica na mensagem.
  async function transcriptOf(m, lead) {
    return transcribeInbound(repo, { wa, transcriber, message: m, lead, log });
  }

  async function sendBot({ phone, text, phoneId, saas, leadId }) {
    const { messageId } = await wa.sendText(phone, text, { phoneId });
    await recordMessage(repo, { id: messageId, phone, direction: "out", text, status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas, leadId });
    // Resposta do robô na conversa = lead sendo qualificado (novo/contato →
    // qualificação; estágios de closer, No show e ganho ficam onde estão).
    await onOutboundMessage(repo, leadId, { author: SDR_AUTHOR, text: "conversa com o SDR" });
    return messageId;
  }

  // Merge em cima do sdrLog FRESCO do banco (17/09): dois carimbos na mesma
  // decisão (handoffAt e depois firstTouchAt na 1ª resposta) sobrescreviam um
  // ao outro quando partiam do objeto local, já velho.
  const stamp = async (lead, patch) => {
    const cur = (await repo.get("leads", lead.id).catch(() => null))?.sdrLog || lead.sdrLog || {};
    const sdrLog = { ...cur, ...patch };
    lead.sdrLog = sdrLog;
    return repo.update("leads", lead.id, { sdrLog });
  };
  // Aviso na caixa de entrada de QUEM cuida do lead (closer, senão dono), com
  // chave: o mesmo fato avisa uma vez. Best-effort, nunca derruba a resposta.
  async function notifyPerson(lead, { type, key, text, thread }) {
    try {
      const users = await repo.list("users");
      const known = new Set(users.map((u) => u.id));
      const user = [lead.closer, humanOwnerOf(lead)].find((u) => u && known.has(u));
      if (!user) return null;
      const dup = await repo.listWhere("notifications", { key }, { fields: [] });
      if (dup.length) return null;
      return await upsertNotification(repo, {
        user, task: "", taskTitle: "", saas: lead.saas || "", by: "api", key, type, text,
        link: { screen: "whatsapp", thread: thread?.id || "", lead: lead.id },
      }, { now: now().toISOString() });
    } catch { return null; }
  }

  // ── Walk-in: conversa SEM lead ──────────────────────────────────────────
  // Contato que chegou direto no número (sem passar pelo form) não tinha card,
  // então o robô ficava mudo (caso José Larino, 23/08). Agora o robô ADOTA:
  // cria o lead, vincula a conversa e atende normal. A mensagem pronta do form
  // ("me chamo X ... segmento - Y, contas - Z, anúncios - W") vira cadastro
  // preenchido; os RÓTULOS viram os values do painel via product.leadQuestions.
  function parseFormPrefill(text, product) {
    const t = String(text || "");
    const out = {};
    const nome = t.match(/me chamo\s+(.{2,60}?)(?:\s+e\s+quero\b|[.,\n]|$)/i);
    if (nome) out.name = nome[1].trim();
    const byLabel = (key, raw) => {
      const q = (product?.leadQuestions || []).find((x) => x.key === key);
      const hit = (q?.options || []).find((o) => String(o.label || "").toLowerCase() === String(raw || "").trim().toLowerCase());
      return hit ? hit.value : "";
    };
    const seg = t.match(/segmento\s*[-:]\s*([^,\n]+)/i);
    if (seg) out.niche = byLabel("niche", seg[1]) || seg[1].trim().toLowerCase();
    const contas = t.match(/contas no ML\/Shopee\s*[-:]\s*([^,\n]+)/i);
    if (contas) out.accounts = byLabel("accounts", contas[1]);
    const an = t.match(/an[úu]ncios na maior conta\s*[-:]\s*([^,.\n]+)/i);
    if (an) out.listings = byLabel("listings", an[1]);
    if (seg || contas) out.vende_marketplace = "sim"; // veio do fluxo do form
    return out;
  }

  async function adoptWalkIn({ thread, product, message }) {
    const phone = digits(thread.phone || thread.id);
    if (!phone) return null;
    // Cliente da casa escrevendo no comercial não é lead novo: fica pro time.
    const customers = await repo.list("customers").catch(() => []);
    if (customers.some((c) => c.phone && waMatchKey(c.phone) === waMatchKey(phone))) return null;
    // Corrida/duplicata: se um lead com esse número já existe, só vincula.
    const existing = await findLeadByPhone(repo, phone);
    if (existing) { await linkThreadToLead(repo, thread.id, existing); return existing; }
    const parsed = parseFormPrefill(message?.text || thread.lastText || "", product);
    const stage = firstStage(product);
    const nowIso = new Date().toISOString();
    const lead = await repo.create("leads", {
      saas: product.id,
      owner: (await autoLeadOwner(repo, product.id)) || "",
      name: parsed.name || thread.name || "",
      nome: parsed.name || thread.name || "",
      phone, whatsapp: phone,
      stage, stageSince: nowIso, createdAt: nowIso,
      priority: "P2", source: "WhatsApp · chegou direto",
      nextActionAt: initialNextActionAt(product, stage) || "",
      ...(parsed.niche ? { niche: parsed.niche } : {}),
      ...(parsed.accounts ? { accounts: parsed.accounts } : {}),
      ...(parsed.listings ? { listings: parsed.listings } : {}),
      ...(parsed.vende_marketplace ? { vende_marketplace: parsed.vende_marketplace } : {}),
    });
    await linkThreadToLead(repo, thread.id, lead);
    await logActivity(repo, { saas: product.id, lead: lead.id, type: "system", text: "Lead criado pelo SDR automático (conversa sem cadastro no WhatsApp)" }).catch(() => {});
    log.info?.({ lead: lead.id, phone }, "sdr-brain: walk-in adotado");
    return lead;
  }

  // Uma mensagem recebida → uma decisão aplicada. Devolve a ação executada (ou
  // null quando o gate segurou). NUNCA lança: falha vira log + alerta espaçado.
  //
  // CARIMBO DA DECISÃO (16/09): toda mensagem tratada deixa em thread.brain o
  // id dela e a ação tomada (inclusive silêncio e gate). É o que permite à
  // varredura (resumeStalled) saber que uma mensagem recebida ficou SEM
  // decisão — o caso do processo reiniciando no meio do debounce/IA/atraso, em
  // que a resposta morria com ele sem alerta nenhum (Vinicius, 16/09 22:06).
  // `resumed` = disparo da varredura: sem debounce (o lead já esperou).
  // Mensagem em tratamento neste processo (IA lenta passando dos 90s da
  // varredura): o segundo disparo pra ela é ignorado, senão sairiam duas
  // respostas. Reinício zera o conjunto — aí a varredura é quem entra.
  const inflight = new Set();
  // USO DA IA POR DIA (17/09): até aqui o robô recebia model/usage de cada
  // decisão e jogava fora, então ninguém sabia quanto custava nem qual modelo
  // respondeu. Um doc por produto e dia em app_config (sdr_ai_usage_<saas>_<dia>)
  // soma chamadas, tokens e latência por modelo. Best-effort: contagem nunca
  // derruba a resposta.
  async function bumpAiUsage(saas, meta) {
    if (!saas || !meta?.model) return;
    const day = now().toISOString().slice(0, 10);
    const id = `sdr_ai_usage_${saas}_${day}`;
    const u = meta.usage || {};
    const add = (a = {}) => ({
      calls: (a.calls || 0) + 1, in: (a.in || 0) + (u.in || 0), out: (a.out || 0) + (u.out || 0),
      cacheRead: (a.cacheRead || 0) + (u.cacheRead || 0), cacheWrite: (a.cacheWrite || 0) + (u.cacheWrite || 0),
      ms: (a.ms || 0) + (meta.ms || 0),
    });
    const cur = await repo.get("app_config", id).catch(() => null);
    const next = { ...(cur || { id, saas, day }), ...add(cur || {}), byModel: { ...(cur?.byModel || {}), [meta.model]: add(cur?.byModel?.[meta.model] || {}) } };
    if (cur) await repo.update("app_config", id, next); else await repo.create("app_config", next);
  }

  // AUDITORIA DO DIA (15/10): violações por regra e por caminho, divergências da
  // sombra e amostras, em app_config sdr_audit_<saas>_<dia> (molde do uso de IA;
  // thread.brain guarda só a última decisão). GET /api/sdr/audit agrega.
  async function bumpAudit(saas, { meta, thread, action, msgId }) {
    if (!saas || !meta?.audit) return;
    const day = now().toISOString().slice(0, 10);
    const id = `sdr_audit_${saas}_${day}`;
    const existing = await repo.get("app_config", id).catch(() => null);
    const cur = existing || { id, saas, day, decisions: 0, byRule: {}, exemptByRule: {}, byPath: {}, byPathRule: {}, shadowDiff: 0, shadowSame: 0, samples: [] };
    const vio = meta.audit.violations || [];
    const path = meta.audit.path || "?";
    const next = { ...cur, decisions: (cur.decisions || 0) + 1, byRule: { ...cur.byRule }, exemptByRule: { ...cur.exemptByRule }, byPath: { ...cur.byPath, [path]: (cur.byPath?.[path] || 0) + 1 }, byPathRule: { ...cur.byPathRule }, samples: [...(cur.samples || [])] };
    for (const v of vio) {
      if (v.exempt) { next.exemptByRule[v.rule] = (next.exemptByRule[v.rule] || 0) + 1; continue; }
      next.byRule[v.rule] = (next.byRule[v.rule] || 0) + 1;
      next.byPathRule[path] = { ...(next.byPathRule[path] || {}), [v.rule]: ((next.byPathRule[path] || {})[v.rule] || 0) + 1 };
    }
    if (meta.shadow) { if (meta.shadow.same) next.shadowSame = (cur.shadowSame || 0) + 1; else next.shadowDiff = (cur.shadowDiff || 0) + 1; }
    const worth = vio.some((v) => !v.exempt) || (meta.shadow && !meta.shadow.same);
    if (worth && next.samples.length < 200) {
      next.samples.push({ at: now().toISOString(), thread: thread?.id || "", msgId, action, path, kind: meta.audit.kind, state: meta.state || "", intent: meta.intent || "", violations: vio.filter((v) => !v.exempt).map((v) => v.rule), ...(meta.shadow && !meta.shadow.same ? { shadow: meta.shadow } : {}) });
    }
    if (existing) await repo.update("app_config", id, next); else await repo.create("app_config", next);
  }

  // REVISÕES DO DIA (24/11): o que o revisor aprovou, corrigiu e por quê, em
  // app_config sdr_review_<saas>_<dia> (thread.brain guarda só a última). É o
  // que se lê pra decidir passar de "audit" pra "enforce" e pra achar regra
  // que falta no prompt: correção que se repete vira regra ou trava de código.
  async function bumpReview(saas, { review, thread, state, leadMsg }) {
    if (!saas || !review) return;
    const day = now().toISOString().slice(0, 10);
    const id = `sdr_review_${saas}_${day}`;
    const existing = await repo.get("app_config", id).catch(() => null);
    const cur = existing || { id, saas, day, total: 0, approved: 0, changed: 0, applied: 0, discarded: 0, errors: 0, byReason: {}, samples: [] };
    const changed = !review.approved;
    const next = { ...cur, total: (cur.total || 0) + 1, approved: (cur.approved || 0) + (changed ? 0 : 1), changed: (cur.changed || 0) + (changed ? 1 : 0), applied: (cur.applied || 0) + (review.applied ? 1 : 0), discarded: (cur.discarded || 0) + (review.discarded ? 1 : 0), errors: (cur.errors || 0) + (review.error ? 1 : 0), byReason: { ...(cur.byReason || {}) }, samples: [...(cur.samples || [])] };
    if (changed && review.reason) next.byReason[review.reason] = (next.byReason[review.reason] || 0) + 1;
    if ((changed || review.error || review.discarded) && next.samples.length < 200) {
      next.samples.push({ at: now().toISOString(), thread: thread?.id || "", state: state || "", mode: review.mode, applied: !!review.applied, reason: review.reason || "", ...(review.discarded ? { discarded: review.discarded } : {}), leadMsg: String(leadMsg || "").slice(0, 240), problem: review.problem || "", original: review.original || null, fixed: review.fixed || null, ...(review.error ? { error: review.error } : {}) });
    }
    if (existing) await repo.update("app_config", id, next); else await repo.create("app_config", next);
  }

  async function handleInbound({ message, resumed = false } = {}) {
    if (message?.id && inflight.has(message.id)) return "inflight";
    if (message?.id) inflight.add(message.id);
    let action;
    const meta = {}; // model/usage/ms da decisão, preenchido pelo decide
    try {
      action = await decide({ message, resumed, meta });
    } catch (err) {
      log.warn?.({ err: err.message }, "sdr-brain falhou");
      // O ERRO VAI NO CARIMBO (raio-x 30/09): cinco decisões terminaram em
      // "error" sem texto nenhum, e quatro eram leads quentes que ficaram 10 a
      // 22h sem resposta. Sem o motivo gravado não dá pra saber se foi a IA, a
      // Meta ou o Meet.
      meta.error = String(err?.message || err).slice(0, 200);
      try {
        const thread = await findThreadByPhone(repo, message?.from || "");
        const lead = thread?.leadId ? await repo.get("leads", thread.leadId) : null;
        if (thread && lead && !(lead.sdrLog?.brainErrorAlertAt && Date.now() - Date.parse(lead.sdrLog.brainErrorAlertAt) < 6 * HOUR)) {
          await raiseAlert(repo, thread, { text: `IA do SDR falhou nesta conversa · responde na mão (${meta.error.slice(0, 90)})` });
          await stamp(lead, { brainErrorAlertAt: new Date().toISOString(), brainError: meta.error });
        }
      } catch { /* alerta é best-effort */ }
      action = "error";
    }
    // "superseded" não carimba: a decisão desta mensagem é do disparo mais
    // novo, e é ELE quem carimba (se morrer no caminho, a varredura o retoma).
    // "team-hold" também não: a varredura volta nela quando a vez da SDR acaba.
    if (message?.id && action !== "superseded" && action !== "team-hold") {
      try {
        const thread = await findThreadByPhone(repo, message.from || "");
        // `retried`: esta mensagem já teve uma decisão que morreu em erro e a
        // varredura tentou de novo — uma vez só, nunca em loop.
        const prev = thread?.brain;
        const retried = !!(prev && prev.msgId === message.id && (prev.retried || prev.action === "error"));
        if (thread) await repo.update("wa_threads", thread.id, { brain: { msgId: message.id, action: action || "gate", at: now().toISOString(), ...(meta.model ? { model: meta.model, usage: meta.usage || null, ms: meta.ms || 0, promptVersion: meta.promptVersion || "v1", contract: meta.contract || "v1" } : {}), ...(meta.review ? { review: meta.review } : {}), ...(meta.slots ? { slots: meta.slots, pair: meta.pair } : {}), ...(meta.state ? { state: meta.state, intent: meta.intent, facts: meta.facts, ...(meta.factsDiff ? { factsDiff: meta.factsDiff } : {}) } : {}), ...(meta.audit ? { audit: meta.audit } : {}), ...(meta.shadow ? { shadow: meta.shadow } : {}), ...(meta.error ? { error: meta.error } : {}), ...(retried ? { retried: true } : {}) } });
        if (meta.model) await bumpAiUsage(thread?.saas || meta.saas || "", meta);
        if (meta.audit) await bumpAudit(thread?.saas || meta.saas || "", { meta, thread, action, msgId: message.id });
      } catch { /* carimbo é best-effort: sem ele a varredura só tenta de novo */ }
    }
    if (message?.id) inflight.delete(message.id);
    return action;
  }

  // VARREDURA DE MENSAGEM SEM DECISÃO. Conversa cuja última mensagem é do lead
  // (lastDir=in), recebida há mais que o tempo normal de resposta e há menos
  // que `maxAgeMs`, e cujo carimbo (thread.brain.msgId) NÃO é essa mensagem:
  // o disparo do webhook morreu no meio (deploy/crash) e ninguém respondeu.
  // Chama o mesmo handleInbound, sem debounce; todos os gates valem igual
  // (humano ativo, handoff, teto, elegibilidade), então retomar nunca fala por
  // cima de gente. Poucas por ciclo: retomada é conserto, não rajada.
  async function resumeStalled({ minAgeMs = 90_000, maxAgeMs = 2 * HOUR, limit = 5 } = {}) {
    const nowMs = now().getTime();
    const threads = await repo.listWhere("wa_threads", { lastDir: "in", lastAt: { gte: new Date(nowMs - maxAgeMs).toISOString() } });
    const stalled = threads.filter((t) => {
      const age = nowMs - (Date.parse(t.lastAt || "") || 0);
      if (!(age >= minAgeMs && age <= maxAgeMs)) return false;
      if (!t.lastInId) return false; // thread antiga sem o id: fica pro webhook
      if (t.brain?.msgId !== t.lastInId) return true;
      // Decisão que MORREU NA EXECUÇÃO (action=error) ganha UMA retentativa:
      // em 28-29/09 quatro leads quentes ("muito", "sim", pergunta de preço)
      // ficaram 10 a 22h sem resposta porque o carimbo de erro contava como
      // "tratada" pra esta varredura. `retried` fecha a porta na segunda.
      return t.brain.action === "error" && !t.brain.retried;
    }).sort((a, b) => String(a.lastAt || "").localeCompare(String(b.lastAt || ""))).slice(0, limit);
    const done = [];
    for (const t of stalled) {
      const action = await handleInbound({ message: { from: t.phone || t.id, text: t.lastText || "", id: t.lastInId }, resumed: true });
      log.info?.({ thread: t.id, msg: t.lastInId, action }, "sdr-brain: mensagem sem decisão retomada");
      done.push({ thread: t.id, action });
    }
    return done;
  }

  async function decide({ message, resumed = false, meta = {} }) {
    const at = now();
    const thread = await findThreadByPhone(repo, message?.from || "");
    if (!thread) return null;
    // Sem lead ainda? Walk-in: segue até depois do debounce/auto-reply e adota.
    let lead = thread.leadId ? await repo.get("leads", thread.leadId) : null;
    if (thread.leadId && !lead) return null;
    const saas = lead?.saas || thread.saas || "";
    const product = saas ? await repo.get("products", saas) : null;
    const cfg = sdrBotConfig(product);
    // Modo normal: chave conversation + lead real. Modo teste: chave
    // conversationTest + lead INTERNO (a experiência completa no WhatsApp do
    // time, sem tocar lead de verdade).
    if (!conversationActive(cfg, lead)) return null;
    // IA escolhida na aba Robô (sdr-ai.js); sem escolha, o cliente padrão.
    const ai = aiFor(cfg.ai) || anthropic;
    if (!ai?.configured?.()) return null;

    // Elegibilidade — as mesmas cercas da Fase 1 + região do funil. Walk-in
    // (sem lead) pula as cercas: o card nasce limpo logo adiante.
    let broadcastHit = null, broadcastOnly = false;
    if (lead) {
      if (lead.whatsappOptOut || lead.whatsappInvalid) return null;
      // Botão "parar robô" do inbox (lead.sdrOff): a conversa é 100% humana.
      if (lead.sdrOff) return null;
      // Lead do agente SDR externo (sdr-agent.js): quem conversa é o agente.
      if (agentOwns(cfg, lead)) return null;
      if (isWonLead(product, lead)) return null;
      const kind = kindOf(product, lead.stage || firstStage(product));
      // FORMULÁRIO NOVO DE LEAD PARADO (R-090, 28/10, Margarete: card
      // Desqualificado de julho, preencheu o form de novo em 26/10 e ninguém
      // respondeu, nem robô nem gente). Lead que volta pelo form é lead novo:
      // o card reabre em Novo lead, o time é avisado e o robô atende.
      const voltouPeloForm = FORM_MSG_RX.test(message?.text || "") && (lead.disqualified || !BRAIN_KINDS.has(kind)) && kind !== "call";
      if (voltouPeloForm) {
        const stage = firstStage(product);
        // cadenciaDesde: a cadência de 7 dias recomeça agora, senão o relógio
        // (que conta do cadastro antigo) tiraria o card do Novo lead na hora.
        await repo.update("leads", lead.id, { stage, stageSince: now().toISOString(), cadenciaDesde: now().toISOString(), disqualified: false, lostReason: "", lostNote: "", sdrLog: { ...(lead.sdrLog || {}), reopenedAt: now().toISOString(), reopenedFrom: lead.stage || "" } });
        lead = (await repo.get("leads", lead.id)) || { ...lead, stage, disqualified: false };
        await raiseAlert(repo, thread, { text: `Lead antigo voltou pelo formulário (estava em ${lead.sdrLog?.reopenedFrom || "?"}) · card reaberto em ${stage}, robô atendendo` });
      } else if (lead.formExit || lead.disqualified || !BRAIN_KINDS.has(kind)) {
        // Fora da região do cérebro (desqualificado, saída lateral, etapa de
        // closer…): só a RESPOSTA A DISPARO com retorno automático (R-122)
        // ainda é tratada; o resto segue fora, como antes.
        broadcastHit = await replyCampaignFor(repo, lead, { nowMs: at.getTime() });
        if (!broadcastHit && !lead.sdrLog?.broadcastReply?.linkAt) return null;
        broadcastOnly = true;
      }
    }

    // DEBOUNCE DE RAJADA (Leo, 23/08): espera o lead terminar de digitar. Ao
    // acordar, se chegou mensagem MAIS NOVA que a que disparou esta decisão,
    // aborta — o disparo da última mensagem é quem responde, lendo a rajada
    // inteira e compilando um retorno só.
    if (cfg.debounceSec > 0 && !resumed) await sleep(cfg.debounceSec * 1000);
    const msgs = await listMessages(repo, thread.id);
    if (message?.id) {
      const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
      if (lastIn && lastIn.id !== message.id) return "superseded";
    }
    // Resposta automática de estabelecimento (menu, "você contatou o pós-vendas",
    // "deixe sua mensagem") não é a pessoa falando: responder vira robô
    // conversando com robô. Vale em QUALQUER posição da conversa (Leo, 24/08 —
    // antes só a 1ª mensagem era filtrada, e a de mercado/pós-venda que chega no
    // meio passava direto). O alerta de lead quente do inbox continua valendo.
    {
      const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
      if (lastIn && AUTO_REPLY_RX.test(lastIn.text || "")) return "auto-reply";
    }
    // Walk-in: adota AGORA (depois do debounce, do supersede e do filtro de
    // auto-reply — rajada não duplica card e robô de loja não vira lead).
    if (!lead) {
      const t2 = await findThreadByPhone(repo, message?.from || "");
      lead = t2?.leadId ? await repo.get("leads", t2.leadId) : null;
      if (!lead) lead = await adoptWalkIn({ thread, product, message });
      if (!lead) return null;
    }
    // O lead pode ter chegado agora (walk-in/vínculo pelo telefone): o botão
    // "parar robô" vale pra ele também.
    if (lead.sdrOff) return "off";
    // Walk-in que acabou de ganhar card já nasce do agente SDR externo.
    if (agentOwns(cfg, lead)) return "agent";
    // ── RESPOSTA A DISPARO COM RETORNO AUTOMÁTICO (R-122, Leo 13/11) ──────
    // Lead que recebeu um broadcast com `reply` (webinário) e respondeu a ELE:
    // disse sim → o robô manda o retorno (link do grupo) uma vez e carimba;
    // qualquer mensagem depois desse retorno → robô PARADO na conversa
    // (sdrOff) + alerta; sem confirmar ou dizendo não → calado + alerta.
    {
      const nowIso = new Date(at.getTime()).toISOString();
      if (!broadcastHit && !broadcastOnly) broadcastHit = await replyCampaignFor(repo, lead, { nowMs: at.getTime() });
      const br = broadcastReplyDecision({ lead, msgs, hit: broadcastHit, nowMs: at.getTime() });
      const said = `"${String(burstInboundText(msgs) || message?.text || "").slice(0, 140)}"`;
      const campName = (c) => `"${String(c?.name || "disparo").slice(0, 60)}"`;
      if (br?.kind === "off") {
        await repo.update("leads", lead.id, { sdrOff: true });
        await stamp(lead, { broadcastReply: { ...(lead.sdrLog?.broadcastReply || {}), offAt: nowIso } });
        await raiseAlert(repo, thread, { text: `Lead respondeu DEPOIS do retorno do disparo (link do grupo) · robô parado nesta conversa, responde na mão: ${said}` });
        return "broadcast-off";
      }
      if (br?.kind === "link") {
        const camp = broadcastHit.campaign;
        const text = interpolate(br.text, campaignTokens(lead, product)).trim().slice(0, 900);
        const phoneId = thread.waPhoneId || product?.waPhoneId || undefined;
        const to = thread.phone || digits(lead.waPhone || lead.phone);
        if (message?.id && wa.sendTyping) wa.sendTyping(message.id, { phoneId }).catch(() => {});
        await sleep(replyDelayMs);
        const { messageId } = await wa.sendText(to, text, { phoneId });
        await recordMessage(repo, { id: messageId, phone: to, direction: "out", text, status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas: product?.id || lead.saas || "", leadId: lead.id, at: nowIso });
        await logActivity(repo, { saas: product?.id || lead.saas || "", lead: lead.id, type: "whatsapp", text: `Robô mandou o retorno do disparo ${campName(camp)} (lead disse que quer participar)`, meta: { campaign: camp.id, broadcastReply: true }, author: SDR_AUTHOR, at: nowIso }).catch(() => null);
        await stamp(lead, { broadcastReply: { campaign: camp.id, linkAt: nowIso, messageId } });
        return "broadcast-link";
      }
      if (br?.kind === "no" || br?.kind === "other") {
        const camp = broadcastHit.campaign;
        await raiseAlert(repo, thread, { text: br.kind === "no"
          ? `Respondeu ao disparo ${campName(camp)} dizendo que NÃO quer · robô calado, decide (nutrição/opt-out): ${said}`
          : `Respondeu ao disparo ${campName(camp)} sem confirmar se quer participar · robô calado, responde na mão: ${said}` });
        return "broadcast-" + br.kind;
      }
      if (broadcastOnly) return null;
    }
    const humanIds = new Set((await repo.list("users")).map((u) => u.id));
    const nowMs = at.getTime();
    const lastHumanOut = [...msgs].reverse().find((m) => m.direction === "out" && humanIds.has(m.author));
    // Gente falou há pouco: a conversa é dela (prazo e exceção fora do
    // expediente na aba Robô, R-080/R-085). Handoff pendente (sem humano
    // depois dele): o robô segue calado esperando gente assumir.
    if (humanMuteHolds(cfg, lastHumanOut, nowMs)) return "human-active";
    // HORÁRIO DAS SDRs (R-125): quando o robô daqui responde (o agente fora do
    // ar, a guarda devolveu as conversas), ele também espera a vez da pessoa:
    // 10 min no lead novo, 30 min na conversa da dona. Sem carimbo: a
    // varredura (resumeStalled) chama de novo e ele entra quando a espera acaba.
    if (teamHold({ cfg, lead, msgs, humanIds, nowMs })) return "team-hold";
    // JANELA DA CALL (raio-x 30/09): de 30 min antes a 60 min depois do
    // horário marcado o lead está entrando (ou esperando) na sala. Aqui o robô
    // não sobe escada de preço, não estoura teto e não entrega por repetição:
    // o Carlos ouviu o roteiro de preço já entrando na call, Gian e Roger
    // viraram "teto do dia" a minutos da call ("ok ja vou acessar" → handoff).
    const callMsNow = lead.callAt ? Date.parse(brtToIso(lead.callAt)) : NaN;
    const inCallWindow = Number.isFinite(callMsNow) && nowMs >= callMsNow - 30 * MIN && nowMs <= callMsNow + 60 * MIN;
    // CALL VENCIDA (R-117, Leo 05/11): horário que passou há mais de 60 min
    // sem desfecho no card não é "conversa marcada" pra conversa. O Rinaldo
    // reenviou o form 16 dias depois da call e ouviu "segue marcada pra terça
    // (20/10)"; a Rita ouviu "vamos remarcar" sem horário nenhum. Daqui em
    // diante o cérebro trata como SEM call (agenda, oferta e remarcação
    // valem; a antiga vai pro callHistory no bookCall). O card não se move
    // (R-115). `callAtLive` é o que as travas leem; `lead.callAt` cru fica
    // pro prompt dizer que passou e pro bookCall arquivar.
    const callPassed = Number.isFinite(callMsNow) && nowMs > callMsNow + 60 * MIN;
    const callAtLive = callPassed ? "" : (lead.callAt || "");
    // Handoff de teto carimbado de manhã não cala a janela da call (21/10).
    if (handoffHolds({ log: lead.sdrLog || {}, lastHumanOut, inCallWindow })) return "waiting-human";
    // POSITIVA AO LEMBRETE (R-113; Kassio 05/11): "Certo"/"ok" ao pedido de
    // confirmação é da régua da call — handleSdrInbound carimbou `confirmed`
    // e a seção 2c do poller manda o link. O cérebro não fala em cima: senão
    // a pergunta pendente de semanas atrás volta como se o lead tivesse só
    // cumprimentado ("Tudo bem por aqui" + "Você já vende no Mercado Livre…").
    {
      const log0 = lead.confirmLog && lead.confirmLog.at === callAtLive ? lead.confirmLog : null;
      const confirmedMs = Date.parse(log0?.confirmed || "");
      const t = String(message?.text || "");
      if (callAtLive && Number.isFinite(confirmedMs) && nowMs - confirmedMs < 10 * MIN && !inCallWindow && !t.includes("?") && classifyReminderReply(t) === "confirm") return "confirmado";
    }
    // Teto diário por conversa: rajada nunca vira metralhadora. Só a fala do
    // robô conta; lembrete e toque automático (via "flow") ficam fora.
    const botToday = botTalkLast24h(msgs, nowMs);
    if (botToday >= DAILY_CAP && !inCallWindow) {
      // Um alerta por 24h (a comparação antiga era com o horário da CALL, que
      // nunca bate com um timestamp: o alerta repetia a cada mensagem).
      const capMs = Date.parse(lead.sdrLog?.capAlertAt || "");
      if (!Number.isFinite(capMs) || nowMs - capMs > 24 * HOUR) {
        await raiseAlert(repo, thread, { text: "Conversa longa com o robô (teto do dia) · assume aí" });
        await stamp(lead, { capAlertAt: new Date(nowMs).toISOString(), handoffAt: new Date(nowMs).toISOString(), handoffKind: "teto" });
      }
      return "cap";
    }

    const phoneId = thread.waPhoneId || product.waPhoneId || undefined;
    const to = thread.phone || digits(lead.waPhone || lead.phone);
    // "Digitando…" enquanto a IA pensa (o visto azul vai junto): humano de
    // verdade lê e digita. Best-effort; re-disparado entre as partes.
    const typing = () => { if (message?.id && wa.sendTyping) wa.sendTyping(message.id, { phoneId }).catch(() => {}); };
    typing();

    // Nota de voz que disparou a decisão vira texto (as antigas já carregam o
    // transcript gravado); sem transcrição possível, fica "🎤 áudio" e o
    // prompt manda pra humano.
    const lastIn = [...msgs].reverse().find((x) => x.direction === "in");
    if (lastIn && lastIn.media?.kind === "audio" && !lastIn.transcript) {
      const t = await transcriptOf(lastIn, lead);
      if (t) lastIn.transcript = t;
    }
    // Contexto pra decisão: agenda real + conversa + relógio BRT.
    const wnow = wallNow(at);
    const reschedule = !lead.callAt ? lead.sdrLog?.reschedule : null;
    const awaitingReschedule = reschedule && reschedule.status !== "offered";
    // Datas e ofertas da call cancelada não autorizam a nova marcação.
    const cancelIndex = reschedule ? msgs.findIndex((m) => m.id === reschedule.afterMessageId) : -1;
    const agendaMessages = !reschedule ? msgs : cancelIndex >= 0 ? msgs.slice(cancelIndex + 1)
      : msgs.filter((m) => Date.parse(m.at || "") > Date.parse(reschedule.at || ""));
    // Horário que OUTRO lead está decidindo agora sai da oferta: era o que fazia
    // o robô oferecer "amanhã às 10h" e, na resposta do lead 27 minutos depois,
    // negar o próprio horário (prod 24/08, Guilherme). Ver agenda-slots.js.
    const holds = await activeHolds(repo, product.id, { now: at }).catch(() => []);
    const slotArgs = { lead, saas: product.id, now: wnow, limit: 0, messages: agendaMessages };
    const { slots: heldOutSlots, requested: requestedDate, startDate: offerDate, requestedEmpty = false, refused: refusedDays = [], exclude: excludeSlots = [] } = await sdrSlotsForLead(repo, { ...slotArgs, holds });
    // ACEITE GANHA DA RESERVA (23/11, Daniel: recebeu "hoje às 14h ou às 17h",
    // respondeu "17h" 69 min depois e ouviu "consigo amanhã às 11h ou às 14h";
    // o 17h seguia livre na agenda, só estava RESERVADO pela oferta feita a
    // outro lead meia hora antes). Reserva é de quem ainda está decidindo:
    // horário que a gente ofereceu a ESTE lead e ele aceitou volta pra lista
    // se a agenda real ainda o tem. Quem só recebeu a oferta e escolher depois
    // ouve a desculpa do R-028, que aí é verdade.
    let slots = heldOutSlots;
    if (holds.length) {
      const offeredToHim = liveOfferedSlots(agendaMessages, SDR_AUTHOR, wnow);
      const acceptedHeld = offeredToHim.length ? acceptedSlot(lastInboundText(msgs), offeredToHim) : null;
      if (acceptedHeld && !slots.some((s) => s.at === acceptedHeld.at)) {
        const open = await sdrSlotsForLead(repo, { ...slotArgs, holds: [] }).catch(() => null);
        const real = open?.slots?.find((s) => s.at === acceptedHeld.at);
        if (real) {
          slots = [...slots, real].sort((a, b) => a.at.localeCompare(b.at));
          log.info?.({ lead: lead.id, horario: real.at }, "sdr-brain: horário aceito estava reservado por outra oferta e voltou pra lista");
        }
      }
    }
    // ENCAIXE NA HORA EXATA QUE O LEAD PEDIU (Leo, 24/11: "pode seguir"). Em
    // 8 dias a SDR desfez o robô na mão três vezes dizendo "consegui um encaixe"
    // (16/11 Jeverson: "hoje às 11 horas teria horário?" às 9h17 ouviu "às 11h
    // não tenho vaga"; 23/11 Joao: "as 16 pode ser?" às 14h31). Quando o lead
    // nomeia UMA hora e ela não está na lista, duas réguas afrouxam só pra essa
    // hora: a antecedência cai de 2h pra 1h e os closers de cima entram mesmo
    // no dia em que o time do lead tem agenda. A oferta espontânea não muda, e
    // a reserva de outro lead continua valendo aqui.
    {
      const lastTxt = lastInboundText(msgs);
      const said = [...new Set([...plainReply(lastTxt).matchAll(/\b(\d{1,2})\s?(?:h\d{0,2}|hs|hrs|horas|:\d{2})\b|\bas\s+(\d{1,2})(?=\s*(?:$|[?.!,]|pode|podemos|da\b|daria|seria|fica|serve|consigo|ta\b|esta\b|ok\b|hoje|amanha))/g)].map((m) => Number(m[1] ?? m[2])).filter((h) => h >= 6 && h <= 22))];
      const askedHour = said.length === 1 ? said[0] : null;
      const refusing = /\bnao\s+(?:posso|consigo|da|vou|tenho)|\btenho (?:um |uma )?(?:compromisso|reuniao|consulta|medico|dentista|aula)|\bocupad/.test(plainReply(lastTxt));
      if (askedHour != null && !refusing && !lead.callAt) {
        const today = wnow.toISOString().slice(0, 10);
        const offeredDays = new Set(liveOfferedSlots(agendaMessages, SDR_AUTHOR, wnow).map((o) => o.at.slice(0, 10)));
        const days = requestedDate && offerDate ? new Set([offerDate]) : offeredDays.size ? offeredDays : new Set([today]);
        const hasIt = (list) => list.find((x) => days.has(x.at.slice(0, 10)) && Number(x.at.slice(11, 13)) === askedHour && (x.at.endsWith(":00") || asksHalfHour(lastTxt)));
        if (!hasIt(slots)) {
          const open = await sdrSlotsForLead(repo, { ...slotArgs, holds, minNoticeMin: 60, anyPool: true }).catch(() => null);
          const fit = open?.slots ? hasIt(open.slots) : null;
          if (fit) {
            slots = [...slots, fit].sort((a, b) => a.at.localeCompare(b.at));
            log.info?.({ lead: lead.id, horario: fit.at, closer: fit.closer }, "sdr-brain: hora exata pedida pelo lead entrou por encaixe (1h de antecedência, closers de cima)");
          }
        }
      }
    }
    const slotList = slots.map((s) => ({ ...s, label: slotLabel(s.at, wnow) }));
    // A OFERTA sai só de hora cheia; slotList inteiro (com as quebradas) segue
    // valendo pra AGENDAR quando o lead pede um horário específico.
    const offerPool = wholeHourSlots(slotList);
    const suggestedPair = spreadPair(offerPool);
    // A oferta REAL do motor, pra onde cai qualquer oferta inventada, promessa
    // de "te confirmo" ou hora pedida que não existe.
    const actualOffer = offerLine(suggestedPair, { wnow });
    // "quarta" / "amanhã" / "quarta 14/10": o dia de um YYYY-MM-DD no rótulo
    // do lead (pra dizer que o dia pedido lotou).
    const dayLabelOf = (ymdDay) => slotLabel(`${ymdDay}T09:00`, wnow).replace(/ às .*$/, "");
    // A resposta automática entra na conversa SEM O CONTEÚDO: só o rótulo. O
    // texto de um menu automático costuma vir em forma de ordem ("clique no
    // link", "digite 1", "para vendas chame o outro número") e a IA obedecia
    // como se a ordem fosse pra ela (prod 24/08, Alexandre). Ela precisa saber
    // que a máquina do outro lado respondeu; não precisa ler o que a máquina
    // mandou fazer.
    // Número solto logo depois de uma oferta nossa ("18") vai anotado como
    // hora: a IA lia como dia do mês ou como nada e perguntava "qual dia?".
    const tail = msgs.slice(-24);
    const conversation = tail.map((m, i) => {
      const raw = String(m.transcript ? `[áudio] ${m.transcript}` : (m.text || "")).slice(0, 500) || "[mensagem]";
      const prev = tail[i - 1];
      const h = m.direction === "in" && prev?.direction === "out" && isOfferMsg(prev.text || "") ? bareHour(m.text) : null;
      return {
        who: m.direction === "in" ? "LEAD" : "VOCÊ",
        text: m.direction === "in" && AUTO_REPLY_RX.test(m.text || "")
          ? "[resposta automática do estabelecimento, não é a pessoa falando]"
          : h != null ? `${raw} [número solto depois da oferta = hora: ${h}h]` : raw,
      };
    });
    // Saudação só em conversa FRIA: gap desde a mensagem ANTERIOR à que
    // disparou esta decisão. Menos de 6h = em andamento, sem "Oi" de novo.
    const prevMsg = msgs.length >= 2 ? msgs[msgs.length - 2] : null;
    const gapMin = prevMsg ? Math.round((nowMs - Date.parse(prevMsg.at || 0)) / 60_000) : null;
    const canGreet = gapMin == null || gapMin >= GREETING_GAP_MS / 60_000;
    const demoOffered = msgs.some((m) => m.direction === "out" && (DEMO_RX.test(m.text || "") || PITCH_RX.test(m.text || "")));
    // Oferta VIVA (R-029, 28/10): oferta cujos horários já passaram não é
    // "horários que te passei"; a resposta re-oferece par novo.
    const slotsOffered = liveOfferedSlots(agendaMessages, SDR_AUTHOR, wnow).length > 0;
    // Última fala do lead (áudio já transcrito acima) e se ele já ENGAJOU
    // (respondeu positivo à descoberta ou pediu horário): antes disso, nada de
    // horário na resposta (Leo, 17/09).
    const lastInText = lastInboundText(msgs);
    // RAJADA (R-046, 28/10): os gates determinísticos (cancelar, adiar,
    // desinteresse, preço, nega a call) leem tudo que o lead mandou desde a
    // última fala nossa; só hora solta/aceite ficam com o último balão.
    const burstText = burstInboundText(msgs) || lastInText;
    const burstPlain = plainReply(burstText);
    // Número solto depois de uma oferta nossa ("11") também é engajamento.
    // Desinteresse na rajada atual desliga o engajamento desta resposta
    // (R-083/R-031, 28/10: "não quero começar" recebia oferta de horário).
    // Explicação longa (áudio de 50 s, 28/10 Matheus: "não tenho mais de uma
    // conta…") não é despedida: a régua de desinteresse só vale em fala curta.
    const noInterestNow = NO_INTEREST_RX.test(burstPlain) && !FORM_MSG_RX.test(burstText) && burstText.length <= 220;
    // Pedido de preço LEVA a agenda (R-072 também no caminho genérico, 28/10:
    // Fabiano e Jorge ouviram o desvio sem horário): quem pergunta o valor do
    // serviço já quer saber se compra; a oferta pode sair.
    const askingPriceNow = PRICE_ASK_RX.test(burstText) && !FORM_MSG_RX.test(burstText) && !DEMO_COST_RX.test(burstText) && msgs.some((m) => m.direction === "out");
    // VOLTOU PELO FORMULÁRIO (R-118, Leo 05/11): a mensagem pronta do form
    // vinda de quem JÁ conversou (ou já teve call) não é lead novo — é o
    // lead voltando. Não se repete pitch nem descoberta: convite direto,
    // então conta como engajado. A primeira mensagem do form logo depois do
    // 1º toque NÃO é volta (R-101).
    const returning = isReturningByForm(lead, msgs);
    const engaged = (leadEngaged(msgs) || (slotsOffered && bareHour(lastInText) != null) || askingPriceNow || returning) && !noInterestNow;
    // Dor que o lead descreveu com as próprias palavras (produto + trecho):
    // engaja, não se pergunta de novo e, se for do outro produto, pivota (R-045).
    const painMsg = [...msgs].reverse().find((m) => m.direction === "in" && statedPainOf(m.transcript || m.text));
    const statedPain = painMsg ? { product: statedPainOf(painMsg.transcript || painMsg.text), quote: String(painMsg.transcript || painMsg.text || "").slice(0, 160) } : null;
    // PERGUNTA PENDENTE (R-047): a última pergunta nossa (sem ser saudação nem
    // oferta) que o lead respondeu só com saudação/ack/"e você?".
    // Só nos estados da regra (descoberta/engajado/oferta): com conversa
    // marcada, vencida ou remarcação em aberto não existe pergunta pendente
    // (Kassio 05/11: o "Certo" ao lembrete reabriu a descoberta de 18 dias
    // atrás). A pergunta da régua da call ("me confirma por aqui?") não é
    // pergunta de descoberta, e pergunta com mais de 48h já morreu.
    const lastBotQ = callAtLive || awaitingReschedule ? null : [...msgs].reverse().find((m) => m.direction === "out" && m.author === SDR_AUTHOR
      && /\?\s*$/.test(m.text || "") && !GREETING_Q_RX.test(m.text || "") && !isOfferMsg(m.text || "") && !SLOTS_RX.test(m.text || "") && !REMINDER_Q_RX.test(m.text || "")
      && nowMs - Date.parse(m.at || 0) < 48 * HOUR);
    const afterQ = lastBotQ ? msgs.slice(msgs.indexOf(lastBotQ) + 1).filter((m) => m.direction === "in") : [];
    const pendingQuestion = lastBotQ && afterQ.length && afterQ.every((m) => isNonAnswer(m.transcript || m.text)) && lead.sdrLog?.reaskedFor !== lastBotQ.id ? lastBotQ.text : "";
    const confused = CONFUSED_RX.test(burstPlain);
    // PERFIL FRACO (R-048): não encerra; carimba uma vez e o closer é avisado na marcação.
    const weakProfile = WEAK_PROFILE_RX.test(burstPlain) && !FORM_MSG_RX.test(burstText);
    if (weakProfile && !lead.sdrLog?.profileNote) {
      const note = burstText.slice(0, 160);
      await stamp(lead, { profileNote: note, profileNoteAt: new Date(nowMs).toISOString() }).catch(() => {});
      lead.sdrLog = { ...(lead.sdrLog || {}), profileNote: note };
    }
    // DOR DECLARADA ≠ dor de origem (R-045): o pitch pivota pro produto da dor
    // descrita; sourcePain e pool do closer ficam.
    if (statedPain?.product && !callAtLive) {
      const want = statedPain.product === "ads" ? "clone" : statedPain.product;
      const cur = leadPainFocus(product, lead)?.mode || "clone";
      if (want !== cur && lead.declaredPain !== statedPain.product) {
        await repo.update("leads", lead.id, { declaredPain: statedPain.product, declaredPainAt: new Date(nowMs).toISOString(), declaredPainQuote: statedPain.quote }).catch(() => {});
        lead.declaredPain = statedPain.product;
        await logActivity(repo, { saas: product.id, lead: lead.id, type: "system", text: `Dor declarada pelo lead (${statedPain.product}) difere da origem (${cur}): robô pivotou o pitch · "${statedPain.quote.slice(0, 100)}"` }).catch(() => {});
      }
    }
    const closing = CLOSING_RX.test(burstPlain) && !burstText.includes("?");
    // ADIAMENTO (R-084) e RETORNO COMBINADO (R-121, 06/11 Caio: "No momento não
    // consigo. Semana que vem retorno contato" levou "Fica melhor segunda às 9h
    // ou às 11h?" em cima do "Combinado"). O dia que o lead disse vira
    // `cbDay` (carimbo sdrLog.callbackAt, seção 1f do flow chama no dia); com
    // retorno pendente, fala do lead que não pede horário também é adiamento:
    // a resposta sai sem oferta.
    const cbDay = callbackDay(burstText, wnow);
    const cbPending = !callAtLive && callbackPending(lead, nowMs);
    const asksTime = HAS_HOUR_RX.test(burstText) || DAY_WORD_RX.test(burstText) || SCHEDULE_WORDS_RX.test(burstText) || PERIOD_ASK_RX.test(burstText);
    // Pedido de janela ("só amanhã de tarde") é agenda, não adiamento.
    const postponed = !burstText.includes("?") && (POSTPONE_RX.test(burstPlain) || (!!cbDay && !requestedDate) || (cbPending && !asksTime));
    // O que a agenda tinha na hora da decisão vai pro carimbo da thread
    // (thread.brain): sem isso, "por que ofereceu amanhã?" não tem resposta.
    Object.assign(meta, { slots: slotList.slice(0, 3).map((s) => s.label), pair: suggestedPair.map((s) => s.label) });
    // Lead escreveu ANTES de qualquer mensagem nossa (o clique do form chega
    // antes do 1º toque): a primeira resposta é DESCOBERTA, com a pergunta do
    // template ("isso ajudaria na sua operação?"), nunca oferta de horário
    // (Leo, 23/08). O horário entra só depois que o lead responder.
    const firstReply = !msgs.some((m) => m.direction === "out");
    // Nome do form passa pela higiene (greetName): "Oi PECAS", "Oiii GMS" e
    // "Perfeito PEDRO" saíram em prod 24/08. Sem nome utilizável, "" — e os
    // textos caem no fallback sem nome, que soa natural.
    // Nome do form ("me chamo Sousa") vale mais que o do perfil do WhatsApp
    // ("Central de Pedidos - SeuPosto.Com" → "Bom dia Central!", 21/10).
    const nome = leadGreetName(lead, msgs);
    // ESTADO E INTENÇÃO EXPLÍCITOS, EM SOMBRA (15/10): stateOf/classifyInbound
    // calculam o mesmo que as contas acima, num módulo só, e vão pro carimbo
    // da thread (state/intent/facts). Enquanto o cérebro ainda faz a conta
    // própria, qualquer divergência vira factsDiff no carimbo e log: é a
    // prova, em tráfego real, antes de o pipeline passar a usar só o estado.
    const st = stateOf({ lead, msgs, now: at, product, humanIds });
    const intent = classifyInbound(lastInText, { wnow, offered: slotsOffered ? offeredSlotsIn(agendaMessages, SDR_AUTHOR) : [], slotsOffered, callAt: callAtLive });
    const brainFacts = { engaged, slotsOffered, demoOffered, firstReply, canGreet, inCallWindow, awaitingReschedule: !!awaitingReschedule };
    const factsDiff = Object.keys(brainFacts).filter((k) => brainFacts[k] !== st.facts[k]);
    Object.assign(meta, { state: st.state, intent: intent.primary, facts: { ...brainFacts, script: st.script }, ...(factsDiff.length ? { factsDiff } : {}) });
    if (factsDiff.length) {
      if (shadowStats.factsDiff.length < 50) shadowStats.factsDiff.push({ lead: lead.id, factsDiff, state: st.state });
      log.warn?.({ lead: lead.id, factsDiff }, "sdr-state: fatos divergem do cérebro");
    }
    // "OK" EM CIMA DO RETORNO COMBINADO (R-121, 06/11 Caio): o lead marcou o
    // dia, nós dissemos "Combinado", e ele fechou com "Ok". Nada a responder:
    // a IA refazia a pergunta ("qual das duas opções você prefere?") e o flow
    // lia o "Ok" como conversa que andou, cancelando o retorno de segunda.
    if (cbPending && !asksTime && !burstText.includes("?") && burstText.trim().split(/\s+/).filter(Boolean).length <= 4
      && (closing || isNonAnswer(burstText) || ACCEPT_RX.test(burstPlain))) {
      log.info?.({ lead: lead.id, callbackAt: lead.sdrLog?.callbackAt }, "sdr-brain: ack em cima do retorno combinado, silêncio");
      return "silencio";
    }
    // LEAD NA SALA SEM ESPECIALISTA (raio-x 30/09): 4 casos em 2 semanas, 3
    // com o closer preso na call anterior. O robô respondia "deixa eu
    // confirmar aqui com o especialista" e silêncio; o Ricardo esperou 5 min
    // e foi embora ("não quero remarcar, ja começaram errado"). Agora: uma
    // resposta na hora, uma vez por horário, e o closer é avisado direto.
    if (inCallWindow && WAITING_ROOM_RX.test(plainReply(lastInText)) && lead.sdrLog?.waitingRoomFor !== callAtLive) {
      const quando = slotLabelFull(callAtLive, wnow);
      await stamp(lead, { waitingRoomFor: callAtLive });
      await raiseAlert(repo, thread, { text: `LEAD NA SALA sem especialista (${quando}) · entra AGORA: "${String(message?.text || "").slice(0, 120)}"` });
      await notifyPerson(lead, { type: "call_lead_waiting", key: `call-waiting:${lead.id}:${callAtLive}`, thread, text: `${nome || lead.name || "O lead"} está na sala do Meet (${quando}) esperando você` });
      await sendBot({ phone: to, text: `${nome ? `${nome}, j` : "J"}á avisei nosso especialista aqui, ele está finalizando outra conversa e entra em instantes. Fica na sala que ele já chega`, phoneId, saas: product.id, leadId: lead.id });
      return "lead-na-sala";
    }
    // Envio em PARTES, como gente digitando (Leo, 23/08): a 1ª mensagem sai
    // depois do atraso de resposta; as seguintes com 5s entre cada uma.
    //
    // ABORTO NO MEIO DO CAMINHO (Leo, 24/08): entre o atraso da 1ª parte e o
    // envio da última passam ~15s, e o lead escreve nesse intervalo. A resposta
    // já em voo então cruzava com a mensagem nova e a conversa desencontrava
    // (prod 24/08, Amilton: o robô perguntou "conseguiu acessar o link?" e 24s
    // depois respondeu "tranquilo, imprevistos acontecem" à mensagem anterior).
    // Antes de cada parte o motor confere se ainda é o turno dele; chegou coisa
    // nova, o resto da fala é descartado e o próximo disparo responde a rajada
    // inteira, com contexto completo.
    // OFERTA EM DOBRO (Leo, 08/10): dois pares de horários saíram no mesmo
    // minuto pro mesmo lead. Outro disparo do robô (processo velho e novo no
    // deploy, varredura) já mandou uma oferta depois que esta decisão começou:
    // a nossa oferta não sai por cima. `mine` separa o que ESTE envio mandou.
    const mine = new Set();
    const stillMyTurn = async (part = "") => {
      if (!message?.id) return true;
      const fresh = await listMessages(repo, thread.id).catch(() => null);
      if (!fresh) return true;
      const lastIn = [...fresh].reverse().find((m) => m.direction === "in");
      if (lastIn && lastIn.id !== message.id) return false;
      if (isOfferMsg(part) && fresh.some((m) => m.direction === "out" && m.author === SDR_AUTHOR && !mine.has(m.id) && Date.parse(m.at || 0) > nowMs && isOfferMsg(m.text || ""))) return false;
      // Gente escreveu na conversa depois que esta decisão começou (Eduardo,
      // 15/09: a SDR deu "bom dia" entre a 1ª e a 2ª parte do robô, e o robô
      // seguiu falando por cima): o resto da fala é dela.
      return !fresh.some((m) => m.direction === "out" && humanIds.has(m.author) && Date.parse(m.at || 0) > nowMs);
    };
    let aborted = false;
    // 1º TOQUE PELA IA (raio-x 17/09): quando o lead escreve primeiro (clique do
    // form) a resposta da IA É o primeiro toque, mas nada carimbava
    // sdrLog.firstTouchAt. Sem o carimbo, 355 dos 536 leads novos ficavam fora
    // do 2º toque de 24h (seção 1b) e do passe barato da escada (1c): 98 dos
    // 152 sem resposta nunca receberam retomada. Carimba na primeira mensagem
    // do robô nesta conversa; via "brain" não dispara o alerta quente do
    // handleSdrInbound (a conversa com IA já cuida da resposta).
    const firstBotReply = !msgs.some((m) => m.direction === "out" && m.author === SDR_AUTHOR);
    // Tudo que sai passa pelo "mesmo dia, dia uma vez" (Leo, 08/10): "amanhã
    // às 9h ou amanhã às 11h" vira "amanhã às 9h ou às 11h", venha da IA, do
    // roteiro ou das travas.
    const discoveryQuestion = discoveryQuestionFor(st.script, msgs);
    let hourReply = false;
    // Horário NOSSO que o lead escolheu e caiu no meio do caminho (R-028: só
    // aí cabe a desculpa "outro cliente pegou"); e a hora que ele citou, pra
    // trava dizer "às 12h não tenho vaga" quando não existe (28/10).
    const offeredAll = offeredSlotsIn(agendaMessages, SDR_AUTHOR);
    const acceptedAny = offeredAll.length ? acceptedSlot(lastInText, offeredAll) : null;
    const takenSlot = !!acceptedAny && !slotList.some((s) => s.at === acceptedAny.at);
    const leadHourMatch = plainReply(lastInText).match(/\b(\d{1,2})\s?(?:h\d{0,2}|hs|hrs|horas|:\d{2})\b/);
    // "As 16 pode ser?", "Ou amanhã às 13?" (23/11, Joao): hora dita com "às"
    // e sem "h" também é hora pedida. Só com cara de horário (6 a 22) e no fim
    // da frase ou seguida de verbo de pedido ("às 2 contas" não é hora).
    const asHourMatch = leadHourMatch ? null : plainReply(lastInText).match(/\bas\s+(\d{1,2})(?=\s*(?:$|[?.!,]|pode|podemos|da\b|daria|seria|fica|serve|consigo|ta\b|esta\b|ok\b))/);
    const asHour = asHourMatch && Number(asHourMatch[1]) >= 6 && Number(asHourMatch[1]) <= 22 ? Number(asHourMatch[1]) : null;
    const leadHour = leadHourMatch ? Number(leadHourMatch[1]) : asHour ?? bareHour(lastInText);
    // CONTEXTO DO VALIDADOR (sdr-guards.js): o que as travas precisam saber.
    // Função porque hourReply muda no caminho do número solto.
    const guardCtx = () => ({
      nome, script: st.script, msgs, callAt: callAtLive || "", slotList, offerPool, suggestedPair, requestedDate, offerDate, requestedEmpty,
      hourReply, engaged, slotsOffered, inCallWindow, lastInText, wnow, discoveryQuestion, dayLabelOf, nowIso: new Date(nowMs).toISOString(),
      inboundText: String(message?.text || ""), priceDeferral: priceDeferral(nome, { script: st.scripted ? st.script : "" }), scripted: !!st.scripted,
      excludeSlots, refusedDays, takenSlot, leadHour: leadHour != null && leadHour >= 0 && leadHour <= 23 ? leadHour : null,
      callLabel: callAtLive ? slotLabelFull(callAtLive, wnow) : "", callPassed, returning, rescheduling: !!awaitingReschedule || reschedule?.status === "offered",
      statedPain, pendingQuestion, pendingQuestionId: pendingQuestion ? lastBotQ.id : "", confused, closing, postponed, noInterest: noInterestNow, weakProfile,
    });
    // RETORNO COMBINADO (R-084/R-121): "me chama na terça", "semana que vem
    // retorno contato" (o lead) ou "te chamo amanhã" (a nossa resposta) vira
    // carimbo que a escada (seção 1f do flow) executa no dia. O dia do lead
    // manda; a nossa fala é o fallback. Vale nos dois caminhos (enforce e
    // legado): antes só o enforce carimbava.
    const stampCallback = async (sentParts = []) => {
      if (callAtLive) return;
      const day = cbDay || callbackDay(sentParts.join(" "), wnow);
      if (!day) return;
      const [y, mo, d] = day.split("-").map(Number);
      await stamp(lead, { callbackAt: new Date(Date.UTC(y, mo - 1, d, 12, 30)).toISOString(), callbackSetAt: new Date(nowMs).toISOString(), callbackDoneAt: null }).catch(() => {});
    };
    // SOMBRA DO VALIDADOR (15/10): o texto cru da IA passa pelo validador em
    // enforce e o resultado é comparado com o que a cadeia legada produziu;
    // divergência vai pro carimbo (shadow) e pro shadowStats (os testes de cena
    // asseveram vazio). Quando bater em produção, a cadeia legada sai (PR5).
    const shadowOf = (rawParts) => {
      try { return validateDraft(makeDraft(rawParts, "ia"), guardCtx(), { mode: "enforce" }); } catch (err) { log.warn?.({ err: err.message }, "sdr-guards: sombra falhou"); return null; }
    };
    const shadowCompare = (sh, rawParts, legacyResult, finalParts) => {
      if (!sh) return;
      const shadowTexts = sh.draft.parts.map((x) => collapseSameDay(x.text));
      const legacyTexts = (finalParts || []).map((t) => collapseSameDay(String(t || "").trim())).filter(Boolean).slice(0, 3);
      const same = finalParts ? (!sh.draft.stop && JSON.stringify(shadowTexts) === JSON.stringify(legacyTexts)) : sh.draft.stop?.result === legacyResult;
      meta.shadow = { same, fired: sh.fired, ...(same ? {} : { legacyResult, stop: sh.draft.stop?.result || null, shadowParts: shadowTexts.map((t) => t.slice(0, 160)), legacyParts: legacyTexts.map((t) => t.slice(0, 160)) }) };
      if (!same && shadowStats.shadowDiff.length < 50) shadowStats.shadowDiff.push({ lead: lead.id, raw: rawParts.map((t) => t.slice(0, 80)), legacyResult, stop: sh.draft.stop?.result || null, shadow: shadowTexts, legacy: legacyTexts });
    };
    const send = async (textOrParts, { kind = "motor", path = "" } = {}) => {
      const parts = (Array.isArray(textOrParts) ? textOrParts : [textOrParts])
        .map((t) => collapseSameDay(String(t || "").trim())).filter(Boolean).slice(0, 3);
      // AUDITORIA (15/10): todo texto que sai, de qualquer caminho, passa pelo
      // validador em modo check; as violações vão pro carimbo e pro doc do dia.
      try {
        const v = validateDraft(makeDraft(parts, kind), guardCtx(), { mode: "audit" });
        meta.audit = { path, kind, violations: v.violations.map((x) => ({ rule: x.rule, guard: x.guard, why: x.why, ...(x.exempt ? { exempt: true } : {}) })) };
      } catch (err) { log.warn?.({ err: err.message }, "sdr-guards: auditoria falhou"); }
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) typing(); // o envio anterior derruba o indicador: reacende
        await sleep(i === 0 ? replyDelayMs : partDelayMs);
        if (!(await stillMyTurn(parts[i]))) { aborted = true; return; }
        mine.add(await sendBot({ phone: to, text: parts[i].slice(0, 900), phoneId, saas: product.id, leadId: lead.id }));
        if (i === 0 && firstBotReply && !lead.sdrLog?.firstTouchAt) {
          const stampAt = new Date(nowMs).toISOString();
          await stamp(lead, { firstTouchAt: stampAt, firstTouchVia: "brain" }).catch(() => {});
          lead.sdrLog = { ...(lead.sdrLog || {}), firstTouchAt: stampAt, firstTouchVia: "brain" };
        }
      }
    };
    // No roteiro OEM/Price a confirmação É a M3 (texto fixo do doc do Leo): rótulo "roteiro" pra exceção R-070 valer.
    const sendConfirm = (t) => send(t, { kind: st.scripted ? "roteiro" : "confirmacao", path: "agendar" });

    // ── TERCEIRO INDICADO (R-043, Leo 28/10) ────────────────────────────────
    // "11998116287 Chama Larissa explica pra ela" / cartão 👤 da gerente: o
    // robô prometia encaminhar e nada acontecia (Alexandre cobrou no dia
    // seguinte). Agora o motor cria o card do indicado (dedup por telefone),
    // manda o template de indicação dizendo quem indicou e só então responde
    // "acabei de chamar"; template não aprovado ou envio falhou = resposta
    // honesta + handoff "terceiro" pro time chamar. Sem número: pede o número.
    {
      const ref = referralIn(burstText, { ownPhone: thread.phone || thread.id });
      const already = ref?.phone && (lead.sdrLog?.referralAt || {})[ref.phone];
      if (ref && !already) {
        const iso = new Date(nowMs).toISOString();
        const quem = ref.name ? greetName(ref.name) || ref.name : "";
        if (!ref.phone) {
          await stamp(lead, { referralAskedAt: iso });
          await send(`Claro${nome ? ` ${nome}` : ""}, me manda o número ${quem ? `d${/a$/i.test(quem) ? "a" : "o"} ${quem}` : "dessa pessoa"} aqui que eu chamo`, { path: "terceiro-numero" });
          return aborted ? "abortado" : "terceiro-numero";
        }
        const productLabel = st.script === "price" ? "Lever Price" : st.script === "oem" ? "Lever OEM" : "LeverAds";
        let sentOk = false, refLead = null, why = "";
        try {
          refLead = await findLeadByPhone(repo, ref.phone);
          if (!refLead) {
            const stage = firstStage(product);
            refLead = await repo.create("leads", {
              // indicado por um card que o robô agendou (owner "Robô SDR") entra como lead novo qualquer: com o SDR do rodízio
              saas: product.id, owner: humanOwnerOf(lead) || (await autoLeadOwner(repo, product.id)) || "",
              name: ref.name || "", nome: ref.name || "", phone: ref.phone, whatsapp: ref.phone,
              stage, stageSince: iso, createdAt: iso, priority: "P2",
              source: `Indicação · ${lead.name || "lead"} (WhatsApp)`, referredBy: lead.id,
              nextActionAt: initialNextActionAt(product, stage) || "",
              ...(lead.sourcePain ? { sourcePain: lead.sourcePain } : {}), ...(lead.niche ? { niche: lead.niche } : {}),
              ...(lead.formProduct ? { formProduct: lead.formProduct } : {}), ...(lead.company ? { company: lead.company } : {}),
            });
            await logActivity(repo, { saas: product.id, lead: refLead.id, type: "system", text: `Lead criado pelo SDR automático: indicado por ${lead.name || lead.id} na conversa do WhatsApp` }).catch(() => {});
          }
          const tplName = cfg.templates?.referral || "sdr_indicacao";
          let approved = false;
          try {
            const wabaId = await resolveWabaId(repo, wa);
            approved = !!wabaId && typeof wa.listTemplates === "function" && (await wa.listTemplates(wabaId)).some((t) => t.name === tplName);
          } catch { approved = false; }
          if (refLead.sdrLog?.firstTouchAt) { sentOk = true; why = "já estava em conversa"; }
          else if (approved && typeof wa.sendTemplate === "function") {
            const params = [quem || "tudo bem", nome || lead.name || "Um cliente", productLabel];
            const components = [{ type: "body", parameters: params.map((t) => ({ type: "text", text: String(t) })) }];
            const { messageId } = await wa.sendTemplate(ref.phone, tplName, "pt_BR", components, { phoneId });
            const body = (SDR_TEMPLATES.find((t) => t.name === tplName)?.body || tplName).replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => params[Number(n) - 1] || "");
            await recordMessage(repo, { id: messageId, phone: ref.phone, direction: "out", text: body, status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas: product.id, leadId: refLead.id, at: iso, via: "flow" });
            await repo.update("leads", refLead.id, { sdrLog: { ...(refLead.sdrLog || {}), firstTouchAt: iso, firstTouchVia: "referral", referredFrom: lead.id } });
            sentOk = true;
          } else why = approved ? "sem envio de template" : "template de indicação não aprovado";
        } catch (err) { why = String(err?.message || err).slice(0, 120); log.warn?.({ lead: lead.id, err: why }, "sdr-brain: indicação falhou"); }
        await stamp(lead, { referralAt: { ...(lead.sdrLog?.referralAt || {}), [ref.phone]: iso }, ...(sentOk ? {} : { handoffAt: iso, handoffKind: "terceiro", handoffWhy: `pediu contato com ${quem || ref.phone}: ${why}` }) });
        await raiseAlert(repo, thread, { text: sentOk
          ? `Lead pediu pra falar com ${quem || "outra pessoa"} (${ref.phone}) · robô criou o card e já chamou no WhatsApp${refLead ? ` · card ${refLead.id}` : ""}`
          : `Lead pediu pra falar com ${quem || "outra pessoa"} (${ref.phone}) · robô NÃO conseguiu chamar (${why}) · chama você${refLead ? ` · card ${refLead.id}` : ""}` });
        await send(sentOk
          ? `Combinado${nome ? ` ${nome}` : ""}, acabei de chamar ${quem || "essa pessoa"} no WhatsApp`
          : `Combinado${nome ? ` ${nome}` : ""}, vou pedir pro time chamar ${quem || "essa pessoa"} ainda hoje`, { path: "terceiro" });
        return aborted ? "abortado" : "terceiro";
      }
    }

    // ── LIBERAÇÃO DE CADASTRO / JÁ É CLIENTE (29/10, Gustavo): não é lead de
    // demonstração, é onboarding/suporte: gente assume, sem oferta.
    if (ONBOARDING_RX.test(burstText) && !lead.sdrLog?.onboardingHandoffAt) {
      const iso = new Date(nowMs).toISOString();
      await raiseAlert(repo, thread, { text: `Pediu liberação de cadastro / acesso (não é demonstração) · encaminha pro responsável: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: iso, handoffKind: "cadastro", onboardingHandoffAt: iso, handoffWhy: "liberação de cadastro/acesso" });
      await send(`${nome ? `${nome}, d` : "D"}eixa eu encaminhar aqui pro time responsável pela liberação, que eles já te retornam por aqui`, { path: "cadastro" });
      return aborted ? "abortado" : "cadastro";
    }
    // ── RECLAMAÇÃO DO ROBÔ (R-001, 28/10, Guilherme "seu robô tá com defeito"):
    // desculpa e gente, nunca o roteiro por cima da reclamação.
    if (COMPLAINT_RX.test(burstPlain) && !lead.sdrLog?.complaintHandoffAt) {
      const iso = new Date(nowMs).toISOString();
      await raiseAlert(repo, thread, { text: `Lead reclamou do atendimento automatizado · assume AGORA: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: iso, handoffKind: "reclamacao", complaintHandoffAt: iso, handoffWhy: "reclamou do robô" });
      await send(`Desculpa${nome ? ` ${nome}` : ""}, vou te passar agora pra alguém do time continuar com você por aqui`, { path: "reclamacao" });
      return aborted ? "abortado" : "reclamacao";
    }
    // ── CUSTO DA DEMONSTRAÇÃO (28/10, Caio "tem algum custo?", Kelly "qual o
    // valor da consulta?") não é pedido de preço: a demonstração é grátis.
    if (!callAtLive && DEMO_COST_RX.test(burstText) && !lead.sdrLog?.demoCostAt) {
      await stamp(lead, { demoCostAt: new Date(nowMs).toISOString() });
      const line = slotsOffered && suggestedPair.length >= 2 ? offerLine(suggestedPair, { style: "fica-melhor", wnow }) : suggestedPair.length ? actualOffer : "";
      await send([`${nome ? `${nome}, a` : "A"} demonstração não tem custo nenhum, é só pra você ver a plataforma rodando com a sua operação`, ...(line ? [line] : [])], { path: "custo-demo" });
      return aborted ? "abortado" : "custo-demo";
    }
    // ── NÃO QUER CALL E PEDE PREÇO (28/10, Ronaldo "nao quero fazer call,
    // queria ver os valores dos planos", Diego): preço só na call (R-050) e o
    // lead não quer call: gente decide. Ponte sem promessa de valor.
    if (!callAtLive && noInterestNow && askingPriceNow && !lead.sdrLog?.priceHandoffAt) {
      const iso = new Date(nowMs).toISOString();
      await raiseAlert(repo, thread, { text: `Não quer a conversa e pede preço · o robô já passou a base (a partir de R$500 mensais + garantia); o valor exato segue só na call, assume e decide: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: iso, priceHandoffAt: iso, priceGuardAt: lead.sdrLog?.priceGuardAt || iso, handoffKind: "preco", handoffWhy: "não quer call e pede preço" });
      await send([priceDeferral(nome, { script: st.scripted ? st.script : "" }), priceBridgeText(nome)], { path: "preco-humano" });
      return aborted ? "abortado" : "preco-humano";
    }
    // ── EXPLICAÇÃO "POR AQUI" (R-044, 28/10, Janaina "me explica por áudio por
    // aqui?"): resumo oficial em uma frase + por que a demonstração + o time
    // manda um vídeo curto (handoff "material"). Uma vez por lead.
    if (!callAtLive && !inCallWindow && EXPLAIN_HERE_RX.test(burstPlain) && !lead.sdrLog?.materialAskedAt && !askingPriceNow) {
      const iso = new Date(nowMs).toISOString();
      const resumo = st.script === "oem"
        ? "Com o Lever OEM você digita o código da peça e recebe o anúncio completo, com fotos, título, descrição e compatibilidade, pronto pra revisar e publicar no Mercado Livre e Shopee"
        : st.script === "price"
          ? "O Lever Price mantém o preço dos seus anúncios pelo custo, margem e imposto que você cadastra, e coloca seus produtos nas promoções do Mercado Livre sem você precisar entrar uma a uma"
          : "A LeverAds espelha e gerencia seus anúncios entre as contas de Mercado Livre e Shopee, com estoque, atendimento e edição num lugar só";
      const amostra = st.script === "oem" ? "um código seu" : "um anúncio seu";
      // O ROBÔ MESMO ENVIA O VÍDEO (decisão do Leo, 24/11): o mesmo arquivo que
      // a SDR mandava na mão ("LEVER OEM.mp4" / "LEVER PRICE.mp4", sdr-video.js).
      // Com o vídeo enviado a conversa SEGUE com o robô, sem alerta nem pausa.
      // Sem vídeo válido pro roteiro (ou envio recusado), vale o caminho antigo:
      // promete o vídeo, avisa o time e para.
      const videoKind = videoKindForScript(st.script);
      const video = videoKind && wa.sendMedia ? await videoFor(repo, { saas: product.id, kind: videoKind, phoneId: phoneId || "", now: at }).catch(() => null) : null;
      if (video) {
        await send(`Claro${nome ? ` ${nome}` : ""}. ${resumo}`, { path: "material-video" });
        if (aborted) return "abortado";
        let videoOk = false;
        try {
          const { messageId } = await wa.sendMedia(to, { kind: "video", mediaId: video.mediaId, filename: video.filename }, { phoneId });
          mine.add(messageId);
          await recordMessage(repo, { id: messageId, phone: to, direction: "out", text: "🎬 vídeo", status: "sent", author: SDR_AUTHOR, waPhoneId: phoneId || "", saas: product.id, leadId: lead.id, media: { kind: "video", id: video.mediaId, mime: video.mime, filename: video.filename } });
          videoOk = true;
        } catch (err) { log.warn?.({ lead: lead.id, err: err.message }, "sdr-brain: vídeo explicativo não saiu; cai no aviso ao time"); }
        if (videoOk) {
          await stamp(lead, { materialAskedAt: iso, videoSentAt: iso });
          await send(`Esse vídeo resume como funciona. Na demonstração o especialista mostra isso rodando com ${amostra} na tela. Dá uma olhada e me fala o que achou`, { path: "material-video" });
          return aborted ? "abortado" : "material-video";
        }
        await raiseAlert(repo, thread, { text: `Lead pediu material e o vídeo do robô não saiu · manda o vídeo explicativo e segue por mensagem: "${String(message?.text || "").slice(0, 140)}"` });
        await stamp(lead, { materialAskedAt: iso, handoffAt: iso, handoffKind: "material", handoffWhy: "pediu explicação por aqui (vídeo falhou)" });
        await send("Vou pedir pro time te mandar o vídeo por aqui", { path: "material" });
        return aborted ? "abortado" : "material";
      }
      await raiseAlert(repo, thread, { text: `Lead pediu explicação por aqui (áudio/texto/material) · manda o vídeo explicativo e segue por mensagem: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { materialAskedAt: iso, handoffAt: iso, handoffKind: "material", handoffWhy: "pediu explicação por aqui" });
      await send([`Claro${nome ? ` ${nome}` : ""}. ${resumo}`, `O que faz diferença é ver isso rodando com ${amostra} na tela, por isso a demonstração. Se preferir, peço pro time te mandar um vídeo curto por aqui`], { path: "material" });
      return aborted ? "abortado" : "material";
    }

    // ── ROTEIRO LEVER OEM (doc do Leo, 05/10/2026) ──────────────────────────
    // Lead de OEM anda num roteiro fixo; a IA só entra no que ele não cobre.
    // Resposta curta e positiva, sem pergunta, sem preço e sem dia/hora pedidos
    // (dia ou hora seguem pela agenda/IA) é o que move o roteiro.
    // Desde 08/10 o lead de PRICE anda no mesmo roteiro, com a copy própria
    // (script*Parts); `script` é "oem" | "price" | "" e `scripted` liga o roteiro.
    const script = leadPainFocus(product, lead)?.mode;
    const scripted = script === "oem" || script === "price";
    const plainIn = plainReply(lastInText);
    const shortYes = scripted && !lastInText.includes("?") && lastInText.trim().split(/\s+/).length <= 8
      && (INTEREST_RX.test(lastInText) || ACCEPT_RX.test(plainIn))
      && !PRICE_ASK_RX.test(lastInText) && !FORM_MSG_RX.test(lastInText) && !OEM_NO_RX.test(plainIn)
      && !HAS_HOUR_RX.test(lastInText) && !DAY_WORD_RX.test(lastInText);
    if (scripted && !inCallWindow && !awaitingReschedule) {
      // M4 · confirmação 2 + compromisso: o "sim" ao "posso contar com sua presença?".
      if (callAtLive && lead.sdrLog?.presenceAskedFor === callAtLive && lead.sdrLog?.presenceConfirmedFor !== callAtLive && shortYes) {
        await stamp(lead, { presenceConfirmedFor: callAtLive });
        await send(oemCommitParts(nome), { kind: "roteiro", path: `${script}-compromisso` });
        return aborted ? "abortado" : `${script}-compromisso`;
      }
      // "ok" ao fecho do roteiro: nada a dizer (a IA inventaria conversa).
      if (callAtLive && lead.sdrLog?.presenceConfirmedFor === callAtLive && shortYes) return "silencio";
      // M2 · agendamento: "sim" à abordagem → convite + par de horários.
      if (!callAtLive && !slotsOffered && demoOffered && shortYes && suggestedPair.length) {
        await send(scriptScheduleParts(script, nome, suggestedPair, wnow), { kind: "roteiro", path: `${script}-agendamento` });
        if (aborted) return "abortado";
        await stamp(lead, { [`${script}ScriptAt`]: new Date(nowMs).toISOString() });
        await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: suggestedPair, now: at }).catch(() => {});
        return `${script}-agendamento`;
      }
      // Preço depois da abordagem (1ª vez, sem call): resposta oficial + os
      // horários (no roteiro de OEM o preço LEVA a agenda). Aceite + preço na
      // mesma mensagem fica com a trava de baixo: o horário trava primeiro.
      if (!callAtLive && !firstReply && PRICE_ASK_RX.test(lastInText) && !lead.sdrLog?.priceGuardAt) {
        const free = new Set(slotList.map((s) => s.at));
        const offered = slotsOffered ? offeredSlotsIn(agendaMessages, SDR_AUTHOR).filter((s) => free.has(s.at)) : [];
        if (!(slotsOffered && acceptedSlot(lastInText, offered))) {
          const offer = slotsOffered && offered.length >= 2
            ? offerLine(offered, { style: "fica-melhor", wnow })
            : oemOfferLine(suggestedPair, wnow) || NO_SLOT_TEXT.periodo;
          await send([SCRIPT_PRICE_TEXT[script], offer], { kind: "roteiro", path: `${script}-preco` });
          if (aborted) return "abortado";
          await stamp(lead, { priceGuardAt: new Date(nowMs).toISOString() });
          if (!slotsOffered && suggestedPair.length) await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: suggestedPair, now: at }).catch(() => {});
          return `${script}-preco`;
        }
      }
    }
    // LEAD SEM INTERESSE / PEDIU PAUSA (Leo, 08/10, caso Laion): sem call
    // marcada, "não tenho mais interesse, vamos pausar" fecha com acolhimento
    // e porta aberta, sem pitch, sem preço, sem horário. O robô para e o time
    // decide o destino do card (nutrição ou desqualificação). Com call marcada
    // é objeção pré-call (tratada abaixo); pergunta junto fica com a IA.
    if (!callAtLive && !awaitingReschedule && !inCallWindow && !burstText.includes("?") && NO_INTEREST_RX.test(burstPlain) && !FORM_MSG_RX.test(burstText)) {
      const iso = new Date(nowMs).toISOString();
      await raiseAlert(repo, thread, { text: `Lead disse que não tem interesse / pediu pausa · robô acolheu e parou; decide nutrição ou desqualifica: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: iso, handoffKind: "desinteresse", noInterestAt: iso });
      await releaseHolds(repo, { saas: product.id, leadId: lead.id, now: at }).catch(() => {});
      await send(`Tranquilo${nome ? ` ${nome}` : ""}, sem problemas. Se fizer sentido retomar mais pra frente, é só me chamar aqui`, { path: "desinteresse" });
      return aborted ? "abortado" : "desinteresse";
    }
    // ── SEM OPERAÇÃO: NÃO AGENDA (decisão do Leo, 24/11; estreita a R-048) ──
    // Quem diz que não tem empresa (nem conta) ou que achou que era trabalho
    // não recebe horário nem call: o robô explica pra quem é a ferramenta,
    // para e avisa o time, que decide o destino do card. Com call já marcada
    // o robô não desmarca sozinho: só avisa, e a conversa segue.
    if (!inCallWindow && !FORM_MSG_RX.test(burstText) && burstText.length <= 400 && noBusiness(burstPlain)) {
      const trecho = String(burstText).replace(/\s+/g, " ").slice(0, 160);
      const jobSeeker = /trabalh|emprego|vaga|renda extra/.test(burstPlain);
      if (callAtLive) {
        if (!lead.sdrLog?.noBusinessAt) {
          await raiseAlert(repo, thread, { text: `Lead com call marcada disse que não tem empresa / procurava trabalho · confere se a call segue: "${trecho}"` });
          await stamp(lead, { noBusinessAt: new Date(nowMs).toISOString(), profileNote: trecho });
        }
      } else {
        const iso = new Date(nowMs).toISOString();
        await raiseAlert(repo, thread, { text: `Lead disse que não tem empresa / procurava trabalho · o robô NÃO agendou e parou (decisão do Leo, 24/11); confere e desqualifica: "${trecho}"` });
        await stamp(lead, { handoffAt: iso, handoffKind: "perfil", handoffWhy: "sem empresa ou procurava trabalho", noBusinessAt: iso, profileNote: trecho });
        await releaseHolds(repo, { saas: product.id, leadId: lead.id, now: at }).catch(() => {});
        await send(jobSeeker
          ? `Entendi${nome ? ` ${nome}` : ""}. Aqui é o comercial da LeverAds, uma ferramenta pra quem já vende no Mercado Livre e na Shopee com conta própria, não é vaga de trabalho. Se um dia você tiver uma operação por lá, é só me chamar aqui`
          : `Entendi${nome ? ` ${nome}` : ""}. A LeverAds é uma ferramenta pra quem já vende no Mercado Livre ou na Shopee com conta própria, então por enquanto não consigo te ajudar por aqui. Quando você estiver vendendo por lá, é só me chamar aqui`, { path: "sem-operacao" });
        return aborted ? "abortado" : "sem-operacao";
      }
    }
    // Prompt v2 exige o contrato v2 (a IA escolhe horários por id).
    const offerContract = cfg.promptVersion === "v2" ? "v2" : cfg.offerContract;
    const decision = await ai.sdrDecide({
      sdrName: leadPersona(lead, await repo.list("users").catch(() => [])),
      lead: { name: nome, company: lead.company, email: lead.email, niche: lead.niche },
      digest: leadDigest(product, lead),
      grade: leadGrade(lead, gradeRulesOf(product)) || "",
      stage: lead.stage || firstStage(product),
      callAt: lead.callAt || "",
      nowLabel: nowLabelOf(wnow),
      // HORA CHEIA (R-023, Leo 29/10): a IA só vê os :30 quando o lead pediu
      // hora quebrada; senão ela escolhia "10h30" sozinha (Alonso, 28/10).
      slots: awaitingReschedule ? [] : (asksHalfHour(burstText) ? slotList : slotList.filter((x) => x.at.endsWith(":00"))),
      conversation,
      pain: leadPainFocus(product, lead),
      canGreet,
      gapMin,
      demoOffered,
      slotsOffered,
      firstReply,
      engaged,
      suggestedPair: awaitingReschedule ? [] : suggestedPair,
      requestedDate,
      offerDate,
      requestedEmpty,
      rescheduleStatus: reschedule?.status || "",
      contract: offerContract,
      promptVersion: cfg.promptVersion,
      state: st.state,
      script: st.script,
      facts: { demoOffered, slotsOffered, engaged, firstReply, askingNow: askingPriceNow, statedPain, pendingQuestion, confused, noInterest: noInterestNow, weakProfile: weakProfile || !!lead.sdrLog?.profileNote, profileNote: lead.sdrLog?.profileNote || "", callPassed, returning,
        callbackDay: cbDay ? dayLabelOf(cbDay) : "", callbackPending: cbPending ? dayLabelOf(String(lead.sdrLog?.callbackAt || "").slice(0, 10)) : "", postponed },
      // REVISOR (24/11): segunda leitura da IA antes de sair, por config.
      review: cfg.reviewMode,
    });
    if (decision.review) {
      meta.review = { mode: decision.review.mode, approved: decision.review.approved, applied: !!decision.review.applied, reason: decision.review.reason || "", problem: decision.review.problem || "", ms: decision.review.ms || 0, ...(decision.review.error ? { error: decision.review.error } : {}) };
      await bumpReview(product.id, { review: decision.review, thread, state: st.state, leadMsg: burstText }).catch((err) => log.warn?.({ err: err.message }, "sdr-brain: registro da revisão falhou"));
      if (decision.review.applied) log.info?.({ lead: lead.id, problema: decision.review.problem }, "sdr-brain: revisor corrigiu a decisão da IA");
    }
    // A IA recebeu a pergunta pendente: conta como refeita (uma vez, R-047).
    // Antes só o motor carimbava, e a pergunta voltava a cada mensagem.
    if (pendingQuestion && lastBotQ) await stamp(lead, { reaskedFor: lastBotQ.id }).catch(() => {});
    // Quem respondeu e quanto custou: vai pro carimbo da thread e pro uso do dia.
    // O uso de IA do turno soma a revisão (custo e latência de verdade).
    const usageWithReview = decision.review?.usage && decision.usage
      ? Object.fromEntries(["in", "out", "cacheRead", "cacheWrite"].map((k) => [k, (Number(decision.usage[k]) || 0) + (Number(decision.review.usage[k]) || 0)]))
      : decision.usage || null;
    Object.assign(meta, { model: decision.model || "", usage: usageWithReview, ms: (decision.ms || 0) + (decision.review?.ms || 0), saas: product.id, promptVersion: decision.promptVersion || cfg.promptVersion, contract: offerContract });

    // E-mail capturado na mensagem entra no cadastro (o convite do Meet usa).
    if (decision.email && /.+@.+\..+/.test(decision.email) && !lead.email) {
      try { await repo.update("leads", lead.id, { email: decision.email.trim() }); lead.email = decision.email.trim(); } catch { /* best-effort */ }
    }

    // LEAD NEGA A CONVERSA MARCADA (Leo, 17/09): com call no card e o lead
    // dizendo que não tem/não marcou, o card pode estar errado (Renan, 16/09:
    // callAt em UTC, lembrete disse 13h pra uma call das 10h). Gente confere;
    // o robô só avisa que vai confirmar. Vale seja qual for a ação da IA.
    if (callAtLive && DENY_CALL_RX.test(burstText)) {
      await raiseAlert(repo, thread, { text: `Lead nega a conversa marcada (${slotLabelFull(callAtLive, wnow)}) · confere o card e responde: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: new Date(nowMs).toISOString(), denyCallGuardAt: new Date(nowMs).toISOString(), handoffKind: "nega-call" });
      await send(`${nome ? `${nome}, d` : "D"}eixa eu confirmar aqui com o especialista e já te retorno`, { path: "nega-call" });
      return "nega-call-humano";
    }

    // ADIAR/REMARCAR COM CALL MARCADA (R-042, 28/10: Roberto "podemos deixar
    // pra outra semana?", Cecilia, Rodrigo): libera a call e oferece a janela
    // pedida na MESMA resposta. Antes o classificador do lembrete lia
    // "podemos" como confirmação (mandava o link), o cérebro prometia "te
    // passo as opções" e os lembretes seguiam em cima de quem pediu pra adiar.
    // Cancelamento seco ("não vou conseguir comparecer") segue na R-036.
    // Lead que já diz a hora nova ("pode remarcar pra amanhã às 9h?") segue
    // pelo remarcar da IA (R-035), que marca direto.
    if (callAtLive && !inCallWindow && asksReschedule(burstText) && !requestsCancellation(burstText) && !HAS_HOUR_RX.test(burstText)) {
      const fresh = (await repo.get("leads", lead.id)) || lead;
      if (fresh.callAt) {
        const quando = slotLabelFull(fresh.callAt, wnow);
        const lastInMsg = [...msgs].reverse().find((m) => m.direction === "in");
        await cancelCall(repo, { lead: fresh, product, now: at });
        await stamp(lead, { reschedule: { status: "offered", afterMessageId: lastInMsg?.id || "", at: lastInMsg?.at || at.toISOString() } });
        await repo.update("leads", lead.id, { confirmLog: { ...(fresh.confirmLog && fresh.confirmLog.at === fresh.callAt ? fresh.confirmLog : { at: fresh.callAt }), rescheduleAskedAt: new Date(nowMs).toISOString() } }).catch(() => {});
        await releaseHolds(repo, { saas: product.id, leadId: lead.id, now: at }).catch(() => {});
        if (cancelCallMeet) cancelCallMeet(lead.id).catch(() => { /* o alerta cobre */ });
        const line = suggestedPair.length ? realOfferOf({ ...guardCtx(), callAt: "" }) : NO_SLOT_TEXT.periodo;
        await raiseAlert(repo, thread, { text: `Pediu pra remarcar a call de ${quando} · robô liberou o horário e ofereceu a agenda pedida: "${String(message?.text || "").slice(0, 120)}"` });
        await send([`Claro${nome ? ` ${nome}` : ""}, já liberei ${quando} aqui`, line], { path: "remarcar-direto" });
        if (aborted) return "abortado";
        if (suggestedPair.length) await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: suggestedPair, now: at }).catch(() => {});
        return "remarcar-direto";
      }
    }
    if (callAtLive && requestsCancellation(burstText)) decision.acao = "desmarcar";
    // OBJEÇÃO DEPOIS DE MARCAR (raio-x 30/09, Guilherme: 4 min após marcar,
    // "acho que nao vou utilizar muito / ja uso upseller"; a IA calou, os
    // lembretes saíram, furou). Silêncio aqui não é silêncio: gente é avisada
    // (decisão do Leo: handoff espera gente, o robô não improvisa).
    if (decision.acao === "silencio" && callAtLive && OBJECTION_RX.test(plainReply(lastInText)) && !lead.sdrLog?.preCallObjectionAt) {
      await raiseAlert(repo, thread, { text: `Lead com conversa marcada (${slotLabelFull(callAtLive, wnow)}) trouxe objeção/desistência e o robô ia calar · responde: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { preCallObjectionAt: new Date(nowMs).toISOString() });
    }
    if (decision.acao === "silencio" && !awaitingReschedule) return "silencio";

    const askingNow = PRICE_ASK_RX.test(burstText);
    const priceAsks = msgs.filter((m) => m.direction === "in" && PRICE_ASK_RX.test(m.transcript || m.text || "")).length;
    // ACEITE + PREÇO NA MESMA MENSAGEM (raio-x 30/09): "Pode" + "Qual valor do
    // serviço" (Matheusv) e "Certo" + "E qual valor" (Luís) perdiam o aceite,
    // porque a IA respondia só o roteiro de preço. O horário é travado
    // PRIMEIRO; o desvio de preço vai junto na confirmação.
    let priceWithBooking = false;
    if (askingNow && slotsOffered && !callAtLive && !awaitingReschedule && !["agendar", "remarcar", "desmarcar"].includes(decision.acao)) {
      const free = new Set(slotList.map((s) => s.at));
      const offered = offeredSlotsIn(agendaMessages, SDR_AUTHOR).filter((s) => free.has(s.at));
      const accepted = acceptedSlot(lastInText, offered);
      if (accepted) {
        decision.acao = "agendar";
        decision.horario = accepted.at;
        priceWithBooking = true;
      } else if (offered.length >= 2 && ACCEPT_RX.test(plainReply(lastInText))) {
        const iso = new Date(nowMs).toISOString();
        await send([priceDeferral(nome, { script }), `Qual dos dois fica melhor pra você, ${slotLabel(offered[0].at, wnow)} ou ${slotLabel(offered[1].at, wnow)}?`], { path: "preco-aceite-qual" });
        await stamp(lead, { priceGuardAt: lead.sdrLog?.priceGuardAt || iso });
        return aborted ? "abortado" : "preco-aceite-qual";
      }
    }

    // ESCADA DE PREÇO (Leo, 18/09), determinística e na frente da ação da IA:
    //   1ª vez  → a IA desvia com a resposta oficial (a trava PRICE_RX embaixo
    //             garante que nenhum número passe);
    //   2ª vez  → o motor explica o porquê (planos diferentes, o certo sai da
    //             call) e puxa pra call;
    //   3ª vez+ → gente assume, com o alerta dizendo que PREÇO SÓ NA CALL.
    // Lead escolhendo horário tem prioridade: agendar/remarcar/desmarcar seguem.
    // Na janela da call a escada não sobe (o lead está entrando na sala).
    // Só sobe quando o lead está pedindo preço AGORA (Leo, 08/10, caso Laion:
    // dois pedidos antigos faziam a escada responder preço a "não tenho mais
    // interesse").
    const insisting = askingNow && (priceAsks >= 2 || !!lead.sdrLog?.priceGuardAt);
    if (insisting && !inCallWindow && !awaitingReschedule && !["agendar", "remarcar", "desmarcar"].includes(decision.acao)) {
      const iso = new Date(nowMs).toISOString();
      if (!lead.sdrLog?.priceExplainedAt) {
        await send(priceExplainText(nome, { callAt: callAtLive, slots: suggestedPair.length ? suggestedPair : offerPool.slice(0, 1), slotsOffered, offered: slotsOffered ? offeredSlotsIn(agendaMessages, SDR_AUTHOR).filter((o) => slotList.some((x) => x.at === o.at)) : [], wnow, script }), { path: "preco-explicado" });
        await stamp(lead, { priceGuardAt: lead.sdrLog?.priceGuardAt || iso, priceExplainedAt: iso });
        return "preco-explicado";
      }
      await raiseAlert(repo, thread, { text: `Insistiu no preço ${priceAsks}x · assume a conversa: a base já foi dita (a partir de R$500 mensais + garantia); o valor exato segue só na call (planos diferentes, o certo sai da escuta das dores): "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: iso, priceHandoffAt: iso, handoffKind: "preco" });
      await send(priceBridgeText(nome), { path: "preco-humano" });
      return "preco-humano";
    }

    // A PRIMEIRA RESPOSTA DE PREÇO LEVA A BASE (Leo, 24/11): se a IA respondeu
    // o pedido de preço sem citar a base, sai a resposta oficial no lugar (a
    // oferta de horário, quando houver, continua sendo escrita pelo motor).
    if (askingNow && !insisting && !inCallWindow && decision.acao === "responder") {
      const dito = (Array.isArray(decision.mensagens) && decision.mensagens.length ? decision.mensagens : [decision.mensagem]).join(" ");
      // (valor fora da base cai na trava de preço lá embaixo, que responde sozinha)
      if (scripted || (!/500/.test(dito) && !leaksPrice(dito))) {
        decision.mensagens = [priceDeferral(nome, { script })]; decision.mensagem = decision.mensagens[0];
        await stamp(lead, { priceGuardAt: lead.sdrLog?.priceGuardAt || new Date(nowMs).toISOString() });
      }
    }

    if (decision.acao === "humano") {
      await raiseAlert(repo, thread, { text: `SDR IA pediu humano: ${decision.motivoHumano || "precisa de gente"} · "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: new Date(nowMs).toISOString(), handoffKind: "ia", handoffWhy: String(decision.motivoHumano || "").slice(0, 160) });
      const transition = ((Array.isArray(decision.mensagens) && decision.mensagens[0]) || String(decision.mensagem || "")).trim();
      if (transition && !leaksPrice(transition) && transition.length <= 240) await send(transition, { kind: "ia", path: "humano" });
      return "humano";
    }

    // TRAVA DE AFILIADO: o lead disse que é afiliado em QUALQUER mensagem desta
    // conversa → nada de agendar. Call já marcada é desmarcada (libera o slot),
    // o time recebe alerta e o robô sai da conversa.
    const disseAfiliado = msgs.some((m) => m.direction === "in" && AFFILIATE_RX.test(m.transcript || m.text || ""));
    if (disseAfiliado && !lead.sdrLog?.affiliateGuardAt) {
      const fresh = (await repo.get("leads", lead.id)) || lead;
      const tinhaCall = !!fresh.callAt;
      if (tinhaCall) {
        await cancelCall(repo, { lead: fresh, product, now: at });
        if (cancelCallMeet) cancelCallMeet(lead.id).catch(() => { /* o alerta cobre */ });
      }
      await raiseAlert(repo, thread, {
        text: `Lead é AFILIADO da Shopee/ML (não é cliente)${tinhaCall ? " · call desmarcada e horário liberado" : ""} · confirma e desqualifica`,
      });
      await stamp(lead, { affiliateGuardAt: new Date(nowMs).toISOString(), handoffAt: new Date(nowMs).toISOString(), handoffKind: "afiliado" });
      await send(`${nome ? `${nome}, ` : ""}obrigada por explicar! A LeverAds atende quem vende com conta PRÓPRIA de Mercado Livre e Shopee, porque o que a gente faz é espelhar e criar os anúncios da sua conta. Pra quem trabalha com afiliação ela não se aplica${tinhaCall ? ", então já liberei o horário aqui" : ""}. Qualquer coisa é só me chamar!`, { path: "afiliado" });
      return "afiliado";
    }

    if (decision.acao === "desmarcar") {
      const fresh = (await repo.get("leads", lead.id)) || lead;
      if (fresh.callAt) {
        const quando = slotLabelFull(fresh.callAt, wnow);
        await cancelCall(repo, { lead: fresh, product, now: at });
        await stamp(lead, { reschedule: { status: "pending", afterMessageId: lastIn?.id || "", at: lastIn?.at || at.toISOString() } });
        await releaseHolds(repo, { saas: product.id, leadId: lead.id, now: at }).catch(() => {});
        if (cancelCallMeet) cancelCallMeet(lead.id).catch(() => { /* o time vê pelo alerta */ });
        await raiseAlert(repo, thread, { text: `Desmarcou a call de ${quando} · robô tirou da agenda e perguntou se quer remarcar` });
        await send(cancelConfirmText(nome), { path: "desmarcar" });
        return "desmarcar";
      }
    }

    // "Sim" responde ao desejo de remarcar, não escolhe uma hora. Este
    // estado fica no lead para sobreviver a reinícios e impedir que interesse
    // antigo ou uma ação agendar da IA pule a pergunta de consentimento.
    if (awaitingReschedule) {
      const reply = rescheduleReply(lastInText, wnow);
      if (reply !== "accepted") {
        // Já acolheu uma vez ("tudo bem, quando quiser remarcar…") e o lead
        // disse não de novo: cala (R-009, 15/10: a frase saía 2 a 4 vezes).
        // 17 e 18/11 (Pedroso): a frase saiu 3 vezes, a última em resposta a
        // "vocês têm Instagram?". Vale pra qualquer resposta depois da primeira
        // acolhida, não só pro "não" repetido; e pergunta do lead chama gente.
        const lastBot = [...msgs].reverse().find((m) => m.direction === "out" && m.author === SDR_AUTHOR);
        const jaAcolheu = /quando quiser remarcar/i.test(lastBot?.text || "") || (reschedule.status === "declined" && msgs.some((m) => m.direction === "out" && m.author === SDR_AUTHOR && /quando quiser remarcar/i.test(m.text || "")));
        if (reply === "declined") await stamp(lead, { reschedule: { ...reschedule, status: "declined" } });
        if (jaAcolheu) {
          if (burstText.includes("?")) await raiseAlert(repo, thread, { text: `Lead com a call desmarcada fez uma pergunta e o robô ficou calado, responde: "${String(message?.text || "").slice(0, 140)}"` }).catch(() => {});
          return "remarcacao-aguarda";
        }
        await send("Tudo bem, quando quiser remarcar é só me chamar", { path: "remarcacao-aguarda" });
        return "remarcacao-aguarda";
      }
      const offer = offerLine(suggestedPair, { wnow });
      await send(offer, { path: "remarcacao-oferta" });
      if (aborted) return "superseded";
      await stamp(lead, { reschedule: { ...reschedule, status: "offered" } });
      await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: suggestedPair, now: at }).catch(() => {});
      return "remarcacao-oferta";
    }

    // Pergunta de descoberta do motor quando a IA tenta pular a qualificação.
    if (decision.acao === "agendar" && !engaged && !callAtLive) {
      log.info?.({ lead: lead.id }, "sdr-brain: agendar sem o lead ter engajado virou descoberta");
      decision.acao = "responder";
      decision.mensagens = [discoveryQuestion];
    }

    // NÚMERO SOLTO = HORA (Leo, 08/10): "18" depois da oferta. Hora oferecida
    // → marca; hora livre num ÚNICO dia oferecido → marca; hora que não existe
    // na lista → diz isso e re-oferece o par real (a IA perguntava "qual dia?").
    // Dois dias oferecidos com a mesma hora livre ficam com a IA (ela pergunta).
    const hourOnly = bareHour(lastInText);
    if (hourOnly != null && slotsOffered && !callAtLive && !awaitingReschedule && !["agendar", "remarcar", "desmarcar", "humano"].includes(decision.acao)) {
      const free = new Set(slotList.map((s) => s.at));
      const offeredAll = offeredSlotsIn(agendaMessages, SDR_AUTHOR);
      const accepted = acceptedSlot(lastInText, offeredAll.filter((s) => free.has(s.at)));
      const offeredDays = new Set(offeredAll.map((s) => s.at.slice(0, 10)));
      const fits = slotList.filter((s) => offeredDays.has(s.at.slice(0, 10)) && Number(s.at.slice(11, 13)) === hourOnly && s.at.endsWith(":00"));
      if (accepted) { decision.acao = "agendar"; decision.horario = accepted.at; }
      else if (fits.length === 1) { decision.acao = "agendar"; decision.horario = fits[0].at; }
      else if (!fits.length && takenSlot) {
        // O horário que ELE escolheu entre os nossos caiu de verdade: desculpa
        // + o par real, nunca a troca muda (23/11, Daniel: "17h" → "consigo
        // amanhã às 11h ou às 14h", sem uma palavra sobre o 17h).
        const pool = suggestedPair.length ? suggestedPair : offerPool.slice(0, 1);
        decision.acao = "responder";
        decision.mensagens = [reofferText(nome, pool, wnow)];
        decision.oferecer = false; decision.slotIds = []; decision.slots = [];
        hourReply = true;
      }
      else if (!fits.length && !slotList.some((s) => Number(s.at.slice(11, 13)) === hourOnly)) {
        decision.acao = "responder";
        decision.mensagens = [`Às ${hourOnly}h não tenho vaga. ${actualOffer}`];
        hourReply = true;
      }
      if (decision.acao === "agendar") log.info?.({ lead: lead.id, hora: hourOnly }, "sdr-brain: número solto virou hora e agendou");
    }

    // HORA PEDIDA COM O DIA E SEM VAGA (23/11, Joao: "As 16 pode ser?" + "Ou
    // amanhã às 13?" recebeu "consigo te atender em outra opção amanhã" + 11h,
    // sem dizer que as 13h não tinha): a resposta diz a verdade sobre a hora
    // que ele pediu, com o dia, e só então o par real (R-028).
    if (hourOnly == null && leadHour != null && !hourReply && !takenSlot && !callAtLive && !awaitingReschedule && decision.acao === "responder") {
      const askedDays = requestedDate && offerDate ? new Set([offerDate]) : new Set(offeredSlotsIn(agendaMessages, SDR_AUTHOR).map((o) => o.at.slice(0, 10)));
      const has = slotList.some((s) => (!askedDays.size || askedDays.has(s.at.slice(0, 10))) && Number(s.at.slice(11, 13)) === leadHour);
      if (!has && (requestedDate || slotsOffered)) {
        const pool = suggestedPair.length ? suggestedPair : offerPool.slice(0, 1);
        // Sai pelo mesmo caminho da re-oferta determinística (o validador de
        // horário fora da lista leria o "amanhã às 13h" da frase como oferta).
        log.info?.({ lead: lead.id, hora: leadHour }, "sdr-brain: hora pedida sem vaga recebeu a verdade + o par real");
        await send(offerLine(pool, { style: "sem-vaga-hora", hour: leadHour, day: requestedDate && offerDate ? dayLabelOf(offerDate) : "", wnow }), { path: "reoferta" });
        return "reoferta";
      }
    }

    if (decision.acao === "agendar" || decision.acao === "remarcar") {
      // A HORA QUE O LEAD DISSE manda (29/10, Alonso: "17 horas por favor" e a IA
      // remarcou pra 10h30): se existe horário livre nessa hora, ele é o escolhido,
      // preferindo o dia que a gente ofereceu.
      if (leadHour != null) {
        const chosenHour = Number(String(decision.horario || "").slice(11, 13));
        const offeredDays = new Set(offeredSlotsIn(agendaMessages, SDR_AUTHOR).map((o) => o.at.slice(0, 10)));
        // Com DUAS horas na fala ("13h estou almoçando, pode ser 14h?") a
        // primeira não é a escolha: aí vale a hora que a IA entendeu.
        const hoursSaid = [...new Set([...plainReply(lastInText).matchAll(/\b(\d{1,2})\s?(?:h\d{0,2}|hs|hrs|horas|:\d{2})\b/g)].map((m) => Number(m[1])))];
        if (chosenHour !== leadHour && offeredDays.size && hoursSaid.length <= 1) {
          const best = slotList.find((x) => offeredDays.has(x.at.slice(0, 10)) && Number(x.at.slice(11, 13)) === leadHour && x.at.endsWith(":00"));
          if (best) { log.info?.({ lead: lead.id, de: decision.horario, para: best.at }, "sdr-brain: hora dita pelo lead corrigiu o horário escolhido pela IA"); decision.horario = best.at; }
        }
        // NUNCA MARCA HORA DIFERENTE DA ÚNICA QUE O LEAD DISSE (16/11, Marcio:
        // "Preciso mudar para 14:30" virou "remarcado então pra hoje às 18h" e a
        // SDR teve que pedir pra desconsiderar). Com uma hora só na mensagem e
        // sem vaga nela, não marca outra no palpite: cai na re-oferta, que diz
        // a verdade sobre a hora pedida. Duas horas na fala ("13h estou
        // almoçando, pode ser 14h?") ficam com a escolha da IA.
        const finalHour = Number(String(decision.horario || "").slice(11, 13));
        if (hoursSaid.length === 1 && hoursSaid[0] === leadHour && decision.horario && finalHour !== leadHour) {
          log.info?.({ lead: lead.id, pediu: leadHour, ia: decision.horario }, "sdr-brain: IA escolheu hora diferente da que o lead disse; não marca");
          decision.horario = "";
        }
      }
      // Hora quebrada sem o lead ter pedido: cai pra hora cheia do mesmo
      // horário; sem vaga nela, re-oferta (R-023).
      // Exceção: :30 que NÓS oferecemos e o lead aceitou marca (04/11, Caio:
      // "amanhã às 9h30" ofertado, "Pode ser." virou "acabou de ser preenchido").
      const weOffered30 = offeredSlotsIn(agendaMessages, SDR_AUTHOR).some((o) => o.at === decision.horario);
      if (/:30$/.test(String(decision.horario || "")) && !asksHalfHour(burstText) && !weOffered30) {
        const whole = slotList.find((x) => x.at === `${String(decision.horario).slice(0, 13)}:00`);
        log.info?.({ lead: lead.id, de: decision.horario, para: whole?.at || "" }, "sdr-brain: hora quebrada sem pedido virou hora cheia");
        decision.horario = whole ? whole.at : "";
      }
      const pick = slotList.find((s) => s.at === decision.horario);
      if (!pick) {
        // Horário fora da agenda real: re-oferta determinística (com o par
        // espaçado), nada de marcar no escuro. A desculpa "outro cliente
        // pegou" só sobre horário NOSSO que ele escolheu (R-028, takenSlot);
        // hora que ele pediu e não existe: "às 9h não tenho vaga" + o par
        // real; dia lotado: diz que lotou (06/11, Igor: "8, 9 horas no
        // máximo" virou "acabou de ser preenchido" + o mesmo par de 13h/16h).
        const pool = suggestedPair.length ? suggestedPair : offerPool.slice(0, 1);
        const triedDay = /^\d{4}-\d{2}-\d{2}T/.test(String(decision.horario || "")) ? dayLabelOf(String(decision.horario).slice(0, 10)) : "";
        const line = takenSlot ? reofferText(nome, pool, wnow)
          : leadHour != null ? offerLine(pool, { style: "sem-vaga-hora", hour: leadHour, day: triedDay, wnow })
            : requestedEmpty && offerDate ? offerLine(pool, { style: "lotou", lotouDay: dayLabelOf(offerDate), wnow })
              : offerLine(pool, { wnow });
        await send(line, { path: "reoferta" });
        return "reoferta";
      }
      const fresh = await repo.get("leads", lead.id);
      const rebook = decision.acao === "remarcar" || !!(fresh || lead).callAt;
      await bookCall(repo, { lead: fresh || lead, product, at: pick.at, closer: pick.closer, now: at });
      // Perfil fraco marcou (R-048): o closer entra sabendo.
      if (lead.sdrLog?.profileNote) await raiseAlert(repo, thread, { text: `Marcou com PERFIL FRACO (decisão do Leo 28/10: mantém a call) · o lead disse: "${String(lead.sdrLog.profileNote).slice(0, 140)}"` }).catch(() => {});
      if (reschedule) await stamp(lead, { reschedule: null });
      // Marcou: o que este lead segurava volta pro pool na hora (o horário dele
      // agora ocupa a agenda de verdade).
      await releaseHolds(repo, { saas: product.id, leadId: lead.id, now: at }).catch(() => {});
      // Confirmação com a DATA cravada (Leo, 24/08): "hoje/amanhã" solto na
      // confirmação vira mal-entendido quando o lead relê depois.
      // ROTEIRO LEVER OEM (05/10): a M3 reserva o horário e pergunta "posso
      // contar com sua presença?"; o "sim" seguinte vira a M4 (compromisso).
      await sendConfirm(rebook
        ? rebookConfirmText(nome, slotLabelFull(pick.at, wnow), !!(lead.email && (fresh || lead).callUrl))
        : scripted ? scriptBookingParts(script, nome, slotLabelFull(pick.at, wnow))
          : bookingConfirmText(nome, slotLabelFull(pick.at, wnow), !!lead.email));
      if (scripted && !rebook && !aborted) await stamp(lead, { presenceAskedFor: pick.at });
      if (priceWithBooking && !aborted) {
        await send(priceAfterBookingText(nome, { script }), { path: "preco-apos-agendar" });
        await stamp(lead, { priceGuardAt: lead.sdrLog?.priceGuardAt || new Date(nowMs).toISOString() });
      }
      if (autoCallMeet) autoCallMeet(lead.id).catch(() => { /* o lembrete de 10min entrega o link quando existir */ });
      return decision.acao;
    }

    // responder — com a trava de preço na frente de tudo, sobre o conjunto.
    const parts = (Array.isArray(decision.mensagens) && decision.mensagens.length
      ? decision.mensagens : [decision.mensagem]).map((t) => String(t || "").trim()).filter(Boolean);
    // CONTRATO v2 (15/10): a IA escolheu horários por id (ou pediu pra oferecer
    // o par sugerido) e o MOTOR escreve a oferta no fim, pelo único
    // renderizador (sdr-offer.js). Daqui em diante a cadeia de travas vê uma
    // oferta real, como sempre viu.
    let offerSlots = suggestedPair;
    // QUEM COMBINOU ESPERAR NÃO OFERECE (24/11): a IA escreveu "Combinado, fico
    // no aguardo do seu retorno" ou "te chamo na próxima semana" e pediu a
    // oferta junto (23/11, Suel: "Te chamo na próxima semana para combinarmos"
    // + "Consigo hoje às 14h ou às 16h"; 17/11, Luana). As duas coisas se
    // desmentem; vale o combinado e a oferta não sai.
    const combinouEsperar = parts.some((t) => CALLBACK_PROMISE_RX.test(t) && !isOfferMsg(t));
    if (combinouEsperar && (decision.oferecer || decision.slotIds?.length)) {
      log.info?.({ lead: lead.id }, "sdr-brain: resposta combinou esperar; a oferta pedida pela IA não sai");
      decision.oferecer = false; decision.slotIds = []; decision.slots = [];
    }
    if (offerContract === "v2" && decision.acao === "responder" && (decision.oferecer || decision.slotIds?.length)) {
      const chosen = (decision.slots || []).filter((c) => slotList.some((x) => x.at === c.at));
      offerSlots = chosen.length ? chosen : suggestedPair;
      // UMA PERGUNTA SÓ (R-003, A/B de 15/10): a pergunta da resposta é a da
      // oferta. Parte do modelo terminando em "?" cai quando há outra parte;
      // sozinha, fica (o lead precisa de algum texto antes da oferta).
      if (offerSlots.length && parts.length > 1 && /\?\s*$/.test(parts[parts.length - 1])) parts.pop();
      if (offerSlots.length) parts.push(offerLine(offerSlots, { wnow }));
    }
    if (!parts.length) return "silencio";
    const rawParts = parts.slice();
    const sh = shadowOf(rawParts);
    // ENFORCE (15/10): com product.sdrBot.guardsMode = "enforce" o validador
    // manda (mesma semântica da cadeia legada, provada pela sombra); os efeitos
    // (carimbos, alertas, log) são aplicados DEPOIS do envio. A cadeia legada
    // abaixo segue valendo em "audit" até o legado sair do código.
    if (cfg.guardsMode === "enforce" && sh) {
      const applyEffects = async () => {
        for (const e of sh.effects || []) {
          try {
            if (e.type === "stamp") await stamp(lead, e.patch);
            else if (e.type === "alert") await raiseAlert(repo, thread, { text: e.text });
            else if (e.type === "log") log[e.level || "info"]?.({ lead: lead.id, ...(e.data || {}) }, e.msg);
          } catch { /* efeito é best-effort */ }
        }
      };
      meta.shadow = { same: true, fired: sh.fired, mode: "enforce" };
      const finalParts = sh.draft.parts.map((x) => x.text);
      if (finalParts.length) {
        await send(finalParts, { kind: "ia", path: sh.draft.stop ? sh.draft.stop.result : "responder" });
        if (aborted) return "abortado";
      }
      await applyEffects();
      if (sh.draft.stop) return sh.draft.stop.result;
      if (finalParts.some((t) => SLOTS_RX.test(t))) {
        const sentSlots = offerSlots.length ? offerSlots : suggestedPair;
        if (sentSlots.length) await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: sentSlots, now: at }).catch(() => {});
        await stamp(lead, { lastOffer: { at: new Date(nowMs).toISOString(), slots: sentSlots.map((x) => x.at) } }).catch(() => {});
      }
      await stampCallback(finalParts);
      return "responder";
    }
    // TRAVA DE PREÇO (1ª vez): a IA citou valor → sai a resposta oficial no
    // lugar. A 2ª e a 3ª insistência já foram tratadas pela escada lá em cima.
    if (leaksPrice(parts.join(" "), { base: !scripted })) {
      await send(priceDeferral(nome, { script }), { kind: "trava", path: "preco-travado" });
      await stamp(lead, { priceGuardAt: new Date(nowMs).toISOString() });
      shadowCompare(sh, rawParts, "preco-travado"); return "preco-travado";
    }
    // TRAVA DE REDIRECIONAMENTO: a resposta manda o lead pra outro número ou
    // link de WhatsApp. Isso nunca é certo (o robô já ESTÁ no canal) e, quando
    // aparece, é sinal de que a IA confundiu quem é quem — foi assim que ela
    // devolveu o lead pro número da própria empresa dele em 24/08. A fala
    // inteira é descartada (nem a parte "sem link" presta, ela continua a
    // mesma confusão) e gente assume.
    if (REDIRECT_RX.test(parts.join(" "))) {
      await raiseAlert(repo, thread, { text: `Robô tentou mandar o lead pra outro número/link · confundiu o canal, assume: "${String(message?.text || "").slice(0, 120)}"` });
      await stamp(lead, { handoffAt: new Date(nowMs).toISOString(), redirectGuardAt: new Date(nowMs).toISOString(), handoffKind: "redirect" });
      log.warn?.({ lead: lead.id, texto: parts.join(" ").slice(0, 200) }, "sdr-brain: trava de redirecionamento");
      shadowCompare(sh, rawParts, "redirect-travado"); return "redirect-travado";
    }
    // FRASE REQUENTADA (Leo, 24/08): "qual fica melhor pra você?" e a deflexão
    // de preço saíam palavra por palavra duas, três vezes na mesma conversa. O
    // prompt já proíbe, mas prompt não é garantia — aqui o motor corta a parte
    // que repete algo que o robô já disse. Sobrou nada pra falar: é sinal de que
    // a conversa travou, e quem destrava é gente.
    // Lead pediu outro dia/período e a resposta re-oferta o mesmo par (porque o
    // pedido lotou): é informação nova pra ele, não requentada.
    const fresh = parts.filter((t) => !alreadySaid(t, msgs) || ((requestedDate || hourReply) && isOfferMsg(t)) || isFreshOffer(t, msgs, new Date(nowMs).toISOString()));
    if (!fresh.length) {
      if (inCallWindow) { shadowCompare(sh, rawParts, "silencio"); return "silencio"; } // na hora da call, repetição não vira handoff
      await raiseAlert(repo, thread, { text: `Robô sem resposta nova (ia repetir o que já disse) · assume: "${String(message?.text || "").slice(0, 140)}"` });
      await stamp(lead, { handoffAt: new Date(nowMs).toISOString(), repeatGuardAt: new Date(nowMs).toISOString(), handoffKind: "repeticao" });
      shadowCompare(sh, rawParts, "repeticao-humano"); return "repeticao-humano";
    }
    parts.length = 0;
    parts.push(...fresh);
    // A lista é a autorização do motor, não só uma sugestão no prompt.
    // Oferta com dia/hora fora dela vira o par permitido, inclusive quando
    // a IA tenta abrir outros dias porque amanhã lotou.
    const offerMentions = /(?:(?:hoje|amanh[ãa]|segunda(?:-feira)?|ter[çc]a(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|s[áa]bado|domingo)(?: \d{1,2}\/\d{1,2})?|\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2})\s+(?:[àa]s?\s+)?\d{1,2}(?:h\d{0,2}|:\d{2})/gi;
    const allowedLabels = new Set(slotList.map((s) => s.label.toLowerCase()));
    const allowedDays = new Set(slotList.map((s) => s.at.slice(0, 10)));
    // Dia pedido sem vaga: a oferta real já diz que lotou ("Quarta 26/08 já
    // lotou, consigo amanhã às 9h ou às 11h, qual fica melhor pra você?").
    const lotou = requestedEmpty && offerDate ? `${dayLabelOf(offerDate)} já lotou, ` : "";
    const realOffer = lotou && suggestedPair.length
      ? `${lotou.charAt(0).toUpperCase()}${lotou.slice(1)}${actualOffer.charAt(0).toLowerCase()}${actualOffer.slice(1)}`
      : actualOffer;
    let replacedOffer = false;
    for (let i = parts.length - 1; i >= 0; i--) {
      // "amanhã às 9h ou às 11h": a segunda hora herda o dia antes da conferência.
      const mentions = [...expandSameDay(parts[i]).matchAll(offerMentions)];
      const offeredWindow = sdrAgendaWindow([{ direction: "in", text: parts[i] }], wnow);
      const wrongDay = offeredWindow.requested && !offeredWindow.periodOnly && !allowedDays.has(offeredWindow.startDate);
      if ((!callAtLive || OFFER_CUE_RX.test(parts[i])) && (mentions.some((m) => !allowedLabels.has(m[0].toLowerCase())) || wrongDay)) {
        parts.splice(i, 1);
        replacedOffer = true;
      }
    }
    if (replacedOffer) parts.push(realOffer);
    // TRAVA DA PROMESSA (Leo, 08/10; Tiago, 21/09): "consigo ver um horário na
    // quarta que vem e te confirmo em minutos" sem hora nenhuma e sem oferta
    // na resposta. Ninguém volta. A frase cai e entra a agenda real: o dia
    // pedido lotou + o par das alternativas, ou a pergunta honesta de outra
    // data quando não há nada.
    if (!callAtLive && !parts.some(isOfferMsg) && parts.some((t) => PROMISE_RX.test(t) && !HAS_HOUR_RX.test(t))) {
      const kept = parts.filter((t) => !PROMISE_RX.test(t));
      const real = suggestedPair.length ? realOffer : "Nesse dia não tenho vaga. Qual outra data fica melhor pra você?";
      parts.length = 0;
      parts.push(...kept, real);
      await stamp(lead, { promiseGuardAt: new Date(nowMs).toISOString() });
      log.info?.({ lead: lead.id }, "sdr-brain: trava da promessa trocou o 'te confirmo' pela agenda real");
    }
    // TRAVA DE RECUSA SECA: o horário que a gente ofereceu caiu, e a resposta
    // devolve um "não consigo" sem explicação nem desculpa (visto 25/08 com o
    // Gabriel, que tinha escolhido um horário NOSSO). Troca pela re-oferta com
    // desculpa e a causa real.
    // Desculpa só sobre horário NOSSO que o lead escolheu e caiu (takenSlot);
    // hora que ele pediu e nunca existiu recebe "às Xh não tenho vaga" (R-028, 28/10).
    if (parts.some((t) => DRY_REFUSAL_RX.test(t))) {
      const kept = parts.filter((t) => !DRY_REFUSAL_RX.test(t));
      const slotsForLine = suggestedPair.length ? suggestedPair : offerPool.slice(0, 1);
      parts.length = 0;
      parts.push(...kept, takenSlot ? reofferText(nome, slotsForLine, wnow)
        : leadHour != null ? offerLine(slotsForLine, { style: "sem-vaga-hora", hour: leadHour, wnow }) : realOffer);
      await stamp(lead, { slotTakenGuardAt: new Date(nowMs).toISOString() });
      log.info?.({ lead: lead.id }, "sdr-brain: recusa seca virou desculpa + re-oferta");
    }

    // TRAVA DE OFERTA FANTASMA: nunca oferecemos horário nesta conversa, mas a
    // resposta fala de horários "que te passei" — tira a frase e coloca a
    // oferta real no lugar (mesma régua determinística da trava de preço).
    if (!slotsOffered && parts.some((t) => FAKE_OFFER_RX.test(t))) {
      const real = suggestedPair.length >= 2 ? offerLine(suggestedPair, { wnow }) : offerPool.length ? offerLine(offerPool.slice(0, 1), { wnow }) : NO_SLOT_TEXT.periodo;
      const kept = parts.filter((t) => !FAKE_OFFER_RX.test(t));
      parts.length = 0;
      parts.push(...kept, real);
      await stamp(lead, { fakeOfferGuardAt: new Date(nowMs).toISOString() });
      log.info?.({ lead: lead.id }, "sdr-brain: trava de oferta fantasma trocou a frase pela oferta real");
    }

    // TRAVA DE DURAÇÃO (Leo, 17/09): "é uma conversa de 20 minutos" vira
    // "é uma conversa"; a duração é de acordo com a necessidade do lead.
    {
      const podadas = parts.map(stripDuration).filter(Boolean);
      if (podadas.join("\n") !== parts.join("\n")) {
        parts.length = 0;
        parts.push(...podadas);
        log.info?.({ lead: lead.id }, "sdr-brain: trava de duração tirou o tempo da conversa");
      }
    }
    // TRAVA CELULAR × COMPUTADOR (Leo, 17/09): a pergunta "vai entrar pelo
    // celular ou pelo computador?" sai; se o lead falou em celular, entra a
    // recomendação do computador por perto (uma vez por conversa).
    {
      const semPergunta = parts.map((t) => (DEVICE_ASK_RX.test(t) ? stripDeviceAsk(t) : t)).filter(Boolean);
      const jaRecomendou = msgs.some((m) => m.direction === "out" && /computador por perto/i.test(m.text || ""));
      const leadNoCelular = LEAD_MOBILE_RX.test(lastInText);
      if (leadNoCelular && !jaRecomendou && !semPergunta.some((t) => /computador/i.test(t))) {
        if (semPergunta.length >= 3) semPergunta[0] = `${semPergunta[0]}. ${DEVICE_TIP}`;
        else semPergunta.splice(1, 0, DEVICE_TIP);
      }
      if (semPergunta.join("\n") !== parts.join("\n")) {
        parts.length = 0;
        parts.push(...(semPergunta.length ? semPergunta : [DEVICE_TIP]));
        log.info?.({ lead: lead.id }, "sdr-brain: trava celular × computador");
      }
    }
    // TRAVA DE QUALIFICAÇÃO (Leo, 17/09): o lead ainda não disse que a
    // ferramenta ajudaria nem pediu horário → a oferta de horário cai e a
    // descoberta fica (Eduardo, 15/09: pergunta de descoberta + horários na
    // mesma resposta, sem o lead ter respondido nada).
    if (!engaged && !callAtLive && parts.some((t) => SLOTS_RX.test(t))) {
      const kept = parts.filter((t) => !SLOTS_RX.test(t));
      parts.length = 0;
      parts.push(...kept);
      if (!parts.some((t) => isRealQuestion(t))) {
        const nq = nextQuestionFor(guardCtx());
        parts.push(nq.text);
        if (nq.reask) await stamp(lead, { reaskedFor: guardCtx().pendingQuestionId });
      }
      log.info?.({ lead: lead.id }, "sdr-brain: trava de qualificação tirou a oferta de horário");
    }
    // TRAVA DO MAIS CEDO PRIMEIRO (Leo, 17/09): a agenda tinha "hoje às 14h"
    // e a IA ofereceu "amanhã às 11h ou 13h" (16/09; de novo 17/09 às 7h53).
    // Sem o lead ter pedido dia/período, a oferta tem que conter o primeiro
    // horário do par sugerido; se não contém, o motor reescreve a oferta.
    if (!callAtLive && suggestedPair.length && !PERIOD_ASK_RX.test(lastInText) && !DAY_WORD_RX.test(lastInText) && !HAS_HOUR_RX.test(lastInText)) {
      const idx = parts.findIndex(isOfferMsg);
      if (idx >= 0 && !parts[idx].includes(suggestedPair[0].label)) {
        parts[idx] = offerLine(suggestedPair, { wnow });
        await stamp(lead, { earliestGuardAt: new Date(nowMs).toISOString() });
        log.info?.({ lead: lead.id, pair: meta.pair }, "sdr-brain: trava do mais cedo primeiro reescreveu a oferta");
      }
    }

    // TRAVA DE BECO: lead demonstrou interesse, ainda não tem call marcada e a
    // resposta veio SEM pergunta → o motor emenda a oferta (par sugerido; já
    // ofereceu antes = repescagem curta). Determinístico, como a trava de preço.
    // Sem pergunta OU propondo dia sem hora nenhuma: nos dois casos o lead fica
    // sem o que responder, então o motor emenda a oferta concreta.
    // TODA RESPOSTA AVANÇA (28/10): mesma semântica do guard nextStep (R-031).
    const semSaida = !parts.some((t) => isRealQuestion(t) || isOfferMsg(t) || CALLBACK_PROMISE_RX.test(t));
    const diaSemHora = DAY_PROPOSAL_RX.test(parts.join(" ")) && !HAS_HOUR_RX.test(parts.join(" ")) && !parts.some((t) => CALLBACK_PROMISE_RX.test(t));
    if ((semSaida || diaSemHora) && !callAtLive && !inCallWindow && !FORM_MSG_RX.test(lastInText) && !closing && !postponed && !noInterestNow) {
      if (!engaged) {
        const nq = nextQuestionFor(guardCtx());
        parts.push(nq.text);
        if (nq.reask) await stamp(lead, { reaskedFor: guardCtx().pendingQuestionId });
      } else {
        // Já ofereceu antes: repesca com os horários ESCRITOS ("algum dos
        // horários que te passei" é a frase proibida do raio-x, item 4 do Leo).
        const push = slotsOffered && suggestedPair.length >= 2 ? offerLine(suggestedPair, { style: "fica-melhor", wnow })
          : suggestedPair.length >= 2 ? offerLine(suggestedPair, { wnow })
            : offerPool.length ? offerLine(offerPool.slice(0, 1), { wnow }) : NO_SLOT_TEXT["periodo-costuma"];
        if (parts.length >= 3) parts[2] = `${parts[2]} ${push}`;
        else parts.push(push);
      }
      log.info?.({ lead: lead.id }, "sdr-brain: trava de beco emendou o próximo passo");
    }
    // ADIAMENTO SEM OFERTA (R-084/R-121): espelho do guard noOfferWhenPostponed
    // na cadeia legada, pra sombra não divergir.
    if (postponed && !callAtLive && parts.some((t) => isOfferMsg(t))) {
      const kept = parts.filter((t) => !isOfferMsg(t));
      parts.length = 0;
      parts.push(...(kept.length ? kept : [`Combinado${nome ? ` ${nome}` : ""}, quando der me chama aqui que a gente combina a demonstração`]));
      log.info?.({ lead: lead.id }, "sdr-brain: adiamento do lead tirou a oferta");
    }
    // UMA OFERTA POR RESPOSTA (Leo, 08/10): dois balões com pares diferentes
    // saíram no mesmo minuto ("13h ou 15h" e logo "9h ou 11h"). Fica a ÚLTIMA
    // (as travas acima colocam a oferta real no fim); as outras caem, e
    // pergunta solta de dia/horário ao lado da oferta ("qual dia você
    // prefere?") cai junto, senão são duas perguntas pra uma resposta.
    {
      const offers = parts.map((t, i) => (isOfferMsg(t) ? i : -1)).filter((i) => i >= 0);
      if (offers.length) {
        const keep = offers[offers.length - 1];
        const trimmed = parts.filter((t, i) => i === keep || (!isOfferMsg(t) && !SCHEDULE_ASK_Q_RX.test(t)));
        if (trimmed.length !== parts.length) {
          parts.length = 0;
          parts.push(...trimmed);
          log.info?.({ lead: lead.id }, "sdr-brain: uma oferta por resposta");
        }
      }
    }
    shadowCompare(sh, rawParts, "responder", parts);
    await send(parts, { kind: "ia", path: "responder" });
    if (aborted) return "abortado";
    await stampCallback(parts);
    // Horário citado na resposta fica RESERVADO enquanto o lead decide: some da
    // oferta dos outros leads por 30 min (agenda-slots.js). Só quando a resposta
    // realmente ofereceu horário.
    // A reserva é dos horários realmente ENVIADOS (contrato v2 pode ter
    // escolhido outros que o par); sdrLog.lastOffer guarda o que foi oferecido.
    if (parts.some((t) => SLOTS_RX.test(t))) {
      const sentSlots = offerSlots.length ? offerSlots : suggestedPair;
      if (sentSlots.length) await holdSlots(repo, { saas: product.id, leadId: lead.id, slots: sentSlots, now: at }).catch(() => {});
      await stamp(lead, { lastOffer: { at: new Date(nowMs).toISOString(), slots: sentSlots.map((x) => x.at) } }).catch(() => {});
    }
    return "responder";
  }

  return { handleInbound, resumeStalled };
}

// Poller da varredura: 60s, single-flight, no-op sem cérebro. Ver resumeStalled.
export function startSdrBrainSweep(brain, { intervalMs = 60_000, log = console } = {}) {
  if (!brain?.resumeStalled) return { stop: () => {}, run: async () => {} };
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await brain.resumeStalled(); }
    catch (err) { log.warn?.({ err: err.message }, "varredura do sdr-brain falhou"); }
    finally { running = false; }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  setTimeout(run, 40_000).unref?.();
  return { stop: () => clearInterval(timer), run };
}
