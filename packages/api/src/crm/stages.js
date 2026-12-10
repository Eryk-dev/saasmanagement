// Semântica de estágios do funil. O funil de cada produto é dado editável
// (product.funnel = [{ stage, kind, conv, color, staleDays, cadence }]) e
// `lead.stage` guarda o NOME do estágio — nomes são livres. Todo código que
// precisa DECIDIR algo por estágio (é ganho? é perda? qual cadência?) decide
// pelo `kind`, nunca pelo nome. Funis antigos sem `kind` caem em heurística
// por nome (fallback), então nada quebra antes das migrações rodarem.

import { isTrialLead } from "../shared/plan-cycles.js";

export const KINDS = [
  "novo",           // lead recém-chegado, ninguém tocou (SLA de 1º contato)
  "contato",        // SDR tentando falar (cadência de tentativas)
  "qualificacao",   // conversa rolando, SDR qualificando
  "call",           // reunião agendada com o closer
  "proposta",       // proposta enviada
  "followup",       // pós-call/proposta, negociação com próximo toque agendado
  "integracao",     // pós-venda: setup/kickoff antes de marcar ganho
  "posvenda",       // CS: acompanhamento pós-integração (aumento de consciência/sucesso)
  "ganho",          // fechado ganho (vira customer)
  "perdido",        // fechado perdido (exige motivo)
  "desqualificado", // fora do ICP (exige motivo)
  "outro",          // estágio custom sem semântica especial
];

// Canais válidos de um passo de cadência. `ligacao` é o único que exige
// presença humana — o robô cobre os demais fora do expediente.
export const CANAIS_CADENCIA = ["ligacao", "whats", "audio", "email"];

export const SDR_KINDS = new Set(["novo", "contato", "qualificacao"]);
export const CLOSER_KINDS = new Set(["call", "proposta", "followup", "integracao"]);
export const LOSS_KINDS = new Set(["perdido", "desqualificado"]);
export const TERMINAL_KINDS = new Set(["ganho", "perdido", "desqualificado"]);

// Tipos de activity que contam como "toque" no lead (alimentam SLA de 1º
// contato, contador de tentativas do estágio e o reagendamento da cadência).
export const TOUCH_TYPES = new Set(["whatsapp", "call", "email", "meeting"]);

// Etapa de "No show" (cliente furou a call): o kind dela é `contato` (mesma
// cadência de retomada da Nutrição), então a identidade vem do NOME — espelho
// do isNoShowStage do front (lib/scripts.js, destinationsFor do Meu dia). Os
// placares usam pra contar furo de call mesmo sem o motivo de perda.
export const isNoShowStage = (stage) => /no.?show/i.test(String(stage || ""));

// Heurística por nome pra funis criados antes do `kind` existir (pt/en).
// index/length desempatam: 1º estágio sem nome reconhecível = "novo".
export function guessKind(stageName, index = -1, length = 0) {
  const n = String(stageName || "").toLowerCase();
  if (/ganho|won/.test(n)) return "ganho";
  if (/perdid|lost|sem resposta/.test(n)) return "perdido";
  if (/desqualific|disqualified/.test(n)) return "desqualificado";
  if (/integra/.test(n)) return "integracao";
  if (/acompanhament|p[óo]s.?venda|sucesso|cs\b/.test(n)) return "posvenda";
  if (/follow/.test(n)) return "followup";
  if (/proposta|proposal|negocia/.test(n)) return "proposta";
  if (/call|reuni|demo/.test(n)) return "call";
  if (/qualific/.test(n)) return "qualificacao";
  if (/contato|contact/.test(n)) return "contato";
  if (/novo|inbox|new|entrada/.test(n)) return "novo";
  if (index === 0 && length > 0) return "novo";
  return "outro";
}

// Garante `kind` válido em toda linha do funil e saneia `cadence` (números
// positivos; campo inválido é descartado). NUNCA rejeita — coerção, coerente
// com o resto do repo schemaless.
export function normalizeFunnel(funnel) {
  if (!Array.isArray(funnel)) return [];
  return funnel.map((f, i) => {
    const row = { ...(f || {}) };
    if (!KINDS.includes(row.kind)) row.kind = guessKind(row.stage, i, funnel.length);
    if (row.cadence && typeof row.cadence === "object") {
      const c = {};
      for (const k of ["maxAttempts", "retryDays", "firstTouchHours"]) {
        const v = Number(row.cadence[k]);
        if (Number.isFinite(v) && v > 0) c[k] = v;
      }
      // `steps` descreve a cadência com DIA e CANAL por toque, em vez de um
      // intervalo uniforme. Existe porque o valor da cadência de 7 dias está
      // justamente em concentrar na frente e alternar canal e janela de
      // horário — ligar sempre às 10h só alcança quem está livre às 10h, e
      // `retryDays` sozinho não expressa isso. Retrocompatível: funil que só
      // tem maxAttempts/retryDays continua igual.
      const steps = Array.isArray(row.cadence.steps) ? row.cadence.steps : null;
      if (steps) {
        const limpos = steps
          .map((s) => {
            const day = Number(s?.day);
            if (!Number.isFinite(day) || day < 0) return null;
            const canal = CANAIS_CADENCIA.includes(s?.canal) ? s.canal : "whats";
            const janela = typeof s?.janela === "string" ? s.janela : undefined;
            return janela ? { day, canal, janela } : { day, canal };
          })
          .filter(Boolean)
          .sort((a, b) => a.day - b.day);
        if (limpos.length) c.steps = limpos;
      }
      if (Object.keys(c).length) row.cadence = c; else delete row.cadence;
    } else {
      delete row.cadence;
    }
    return row;
  });
}

function funnelOf(product) {
  return Array.isArray(product?.funnel) ? product.funnel : [];
}

function rowOf(product, stageName) {
  return funnelOf(product).find((f) => f && f.stage === stageName) || null;
}

// Kind de um estágio pelo nome. Fallback legado (funil sem a linha ou sem
// kind): nomes históricos que o código antigo tratava por Set hardcoded.
export function kindOf(product, stageName) {
  const row = rowOf(product, stageName);
  if (row) {
    if (KINDS.includes(row.kind)) return row.kind;
    return guessKind(row.stage, funnelOf(product).indexOf(row), funnelOf(product).length);
  }
  if (stageName === "Ganho" || stageName === "Closed Won") return "ganho";
  if (stageName === "Perdido") return "perdido";
  if (stageName === "Desqualificado" || stageName === "disqualified") return "desqualificado";
  return null;
}

// Substitui o antigo WON_STAGES: um lead "ganhou" quando o kind do estágio é
// ganho — por linha do funil ou pelos nomes legados (SaaS sem funil configurado).
export function isWon(product, stageName) {
  return kindOf(product, stageName) === "ganho";
}

// A venda como FATO do lead, não como posição do card. Enquanto o Ganho era a
// última etapa o card nunca saía de lá, então "está em Ganho" e "vendeu" eram a
// mesma coisa. Com o Ganho ANTES da Integração o card segue pra entrega, e
// medir pela posição faria a receita sumir justamente depois de reconhecida.
//
// `customerId` é o carimbo certo: convertWonLead grava ao criar o cliente
// (crm/won-lead.js), é idempotente e sobrevive ao card andar pra frente (Integração,
// pós-venda). Só é limpo quando o fechamento é DESFEITO de propósito — card
// puxado de volta pra etapa aberta do funil (revertWonLead, lead-flow.js).
//
// Negócio extra (upsell/renovação/reativação, "Novo negócio" na ficha) NASCE
// com o `customerId` do cliente que já existe, então ali o carimbo da venda é o
// `wonAt` (convertWonLead grava ao ganhar; voltar o card limpa, lead-flow.js).
// Sem isso o negócio contava como venda desde a criação, ainda em proposta.
//
// Use ESTA função em tudo que é dinheiro e placar; `isWon` (por estágio) segue
// valendo pra decidir o que fazer no MOMENTO do movimento (criar cliente,
// cobrar valor, sair do drip).
export function isWonLead(product, lead) {
  if (!lead) return false;
  const extraDeal = lead.dealType && lead.dealType !== "nova_venda";
  const sold = extraDeal ? !!lead.wonAt : !!lead.customerId;
  return sold || isWon(product, lead.stage) || isPostSaleStage(product, lead.stage);
}

// O FECHAMENTO: o ganho menos o teste grátis (30/11/2026). O lead em teste
// continua ganho para o resto (cliente, integração, robôs que não abordam quem
// já fechou). Fechou é o que o closer fez na call; se já é VENDA depende do
// pagamento (abaixo). Use esta só pra classificar o desfecho de uma call.
export const isClosedLead = (product, lead) => isWonLead(product, lead) && !isTrialLead(lead);

// ── A venda só conta depois do primeiro pagamento, no dia dele ──────────────
// Decisão do Leo em 10/12/2026 ("pode deixar a regra de venda igual nos
// dois"): a mesma regra do CRM novo (ADR 0038 de lá, pedido do yudi em
// 02/12/2026). Lá o ganho que ainda não pagou fica fora do vendido, dos
// contratos, do placar e do funil, e a venda entra no dia do 1º pagamento;
// aqui a venda entrava no ganho, e os dois CRMs mostravam vendido e placar
// diferentes pro mesmo mês (e a folha sai do placar daqui).
//
// - Liga por PRODUTO: `product.paymentRuleSince` (ISO) é o corte. O ganho de
//   antes dele conta como sempre contou, no dia do ganho, pago ou não (lá o
//   corte é 02/12/2026 16:52:40 de Brasília, o fim do deploy da regra). Sem o
//   campo, o produto segue a regra de sempre: a UniqueKids não está no CRM
//   novo, então ninguém avisaria o pagamento dela. Apagar o campo desliga a
//   regra sem deploy.
// - O 1º pagamento é `lead.firstPaidAt` (ISO), gravado pelo CRM novo: o Link
//   de pagamento pago mais antigo do Deal ou o dia de "Pagamento registrado
//   em", o que vier antes. É de lá porque só lá o pagamento do Link sabe de
//   qual negócio é; o espelho do MP daqui chega sem lead.
// - Negócio extra (upsell, renovação, reativação) segue contando no ganho: lá
//   ele não é Deal com Link, então o aviso de pagamento nunca chegaria.
const paymentRuleSinceOf = (product) => {
  const t = Date.parse(product?.paymentRuleSince || "");
  return Number.isFinite(t) ? t : null;
};
export const firstPaidAtOf = (lead) => String(lead?.firstPaidAt || "");
// Este ganho só vira venda com pagamento? (regra ligada no produto, venda
// nova, ganho de depois do corte)
export function needsPayment(product, lead) {
  const since = paymentRuleSinceOf(product);
  if (since == null || !lead) return false;
  if (lead.dealType && lead.dealType !== "nova_venda") return false;
  const won = Date.parse(wonAtOf(lead));
  return Number.isFinite(won) && won >= since;
}
// Ganho de depois do corte que ainda não pagou: fechou, mas não é venda.
export const isAwaitingPayment = (product, lead) => isClosedLead(product, lead) && needsPayment(product, lead) && !firstPaidAtOf(lead);

// A VENDA que conta em meta, placar, remuneração e relatórios: o fechamento
// que já é dinheiro (o de antes do corte, ou o de depois com o 1º pagamento).
export const isSoldLead = (product, lead) => isClosedLead(product, lead) && (!needsPayment(product, lead) || !!firstPaidAtOf(lead));

// Etapa que fica DEPOIS do ganho no funil (entrega, CS). Estar nela significa
// que a venda já aconteceu, mesmo sem `customerId` — é o caso do card que o
// closer arrasta direto pra Integração, pulando o Ganho.
//
// A checagem é POSICIONAL de propósito: num funil que ainda põe a entrega ANTES
// do fechamento (a ordem antiga), estar em Integração não quer dizer nada, e
// contar ali inflaria a receita. Só vale depois que o ganho vem primeiro.
export function isPostSaleStage(product, stageName) {
  const kind = kindOf(product, stageName);
  if (kind !== "integracao" && kind !== "posvenda") return false;
  const funnel = funnelOf(product);
  const iGanho = funnel.findIndex((f) => kindOf(product, f?.stage) === "ganho");
  if (iGanho === -1) return false;
  return funnel.findIndex((f) => f?.stage === stageName) > iGanho;
}

// QUANDO a venda aconteceu. `stageSince` é recarimbado a cada movimento, então
// sozinho ele joga o ganho pro mês da etapa seguinte assim que o card anda.
// `wonAt` (gravado por convertWonLead) é a data real; o fallback cobre lead
// antigo, sem carimbo, que ainda está parado no Ganho.
export function wonAtOf(lead) {
  return lead?.wonAt || lead?.stageSince || "";
}

// QUANDO a venda CONTA: o dia do ganho, ou o dia do 1º pagamento quando o
// ganho pede pagamento ("" = ainda não é venda). Use esta em tudo que data
// venda em janela (placar, meta, histórico); `wonAtOf` segue sendo o dia do
// fechamento (começo da assinatura, fim do teste, corte da regra).
export function soldAtOf(product, lead) {
  return needsPayment(product, lead) ? firstPaidAtOf(lead) : wonAtOf(lead);
}

export function isLoss(product, stageName) {
  return LOSS_KINDS.has(kindOf(product, stageName));
}

// Régua de progresso: estágios até o 1º kind "ganho" (inclusive). Fallback
// pré-kind: corta no nome "Ganho" (comportamento do marketing hoje); sem
// "Ganho", régua = funil inteiro.
export function ladderOf(product) {
  const funnel = funnelOf(product);
  const names = funnel.map((f) => f.stage);
  let cut = funnel.findIndex((f) => kindOf(product, f.stage) === "ganho");
  if (cut === -1) return names;
  return names.slice(0, cut + 1);
}

// 1º estágio do funil com um dado kind (ex.: pra onde mandar um lead
// desqualificado). null quando o funil não tem o kind.
export function stageByKind(product, kind) {
  return funnelOf(product).find((f) => kindOf(product, f.stage) === kind) || null;
}

// Estágio de entrada do funil (convenção: lead com stage "" está nele).
export function firstStage(product) {
  return funnelOf(product)[0]?.stage || "";
}

export function cadenceOf(product, stageName) {
  const row = rowOf(product, stageName);
  return row && row.cadence && typeof row.cadence === "object" ? row.cadence : {};
}
