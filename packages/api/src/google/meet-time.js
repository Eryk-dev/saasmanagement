// Horário das salas do Meet (call, integração, reunião de registro) e quem
// pode organizar a sala com a conta do time. Saiu de routes.google.js para os
// outros módulos (calls/record-meetings.js) usarem sem importar um arquivo de rotas.

import { isNoShowStage } from "../crm/stages.js";

export const TZ = "America/Sao_Paulo";

// Horário de call/integração → INSTANTE (Date), aceitando os dois formatos que
// existem na base: "YYYY-MM-DDTHH:MM[:SS]" (naive, do input datetime-local, que
// significa hora de Brasília) e ISO com fuso ("…Z" ou "…±HH:MM", de lead que
// entrou por integração). Devolve null pra vazio ou lixo — quem chama decide o
// fallback, em vez de estourar RangeError lá na frente.
export function callMoment(whenRaw) {
  const raw = String(whenRaw || "").trim();
  if (!raw) return null;
  const hasZone = /([Zz]|[+-]\d{2}:?\d{2})$/.test(raw);
  const d = new Date(hasZone ? raw : `${raw}${raw.length === 16 ? ":00" : ""}-03:00`);
  return Number.isFinite(d.getTime()) ? d : null;
}

// Hora de PAREDE em São Paulo ("YYYY-MM-DDTHH:MM:SS"), pro Calendar receber o
// horário cru + timeZone. Sai do fuso de verdade, não do fuso do servidor: com
// getHours() o mesmo instante virava horário diferente em máquina UTC.
export function wallClockBrt(date) {
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(date);
  return p.replace(" ", "T");
}

// A conta do TIME (contato@uniquebox) só organiza sala da UniqueKids — é o
// Workspace dela. Nos demais produtos a operação vive nos @leverads (decisão
// do Leo, 01/09/2026): sala organizada pela uniquebox com closer @leverads
// dentro conta como convidado externo e o Google NÃO grava nem transcreve.
// Sem a conta pessoal do responsável pronta, é melhor call sem sala do que
// sala que não grava — o erro/aviso aponta o conserto.
const TEAM_ORGANIZER_SAAS = new Set(["uniquekids"]);
export const teamMayOrganize = (saas) => TEAM_ORGANIZER_SAAS.has(String(saas || ""));

// NO SHOW ANTES DO HORÁRIO (02/12/2026, pedido do dono no CRM Lever: marcar No
// show com a call ainda por vir CANCELA o convite do lead). O card vai pra No
// show quando o time já sabe que o lead não vem, às vezes antes da hora
// marcada. O horário FICA no lead: é por ele que a call conta como no-show no
// placar e é ele que o resgate do robô espera passar ("passei no horário e não
// te encontrei" só depois de callAt + 20 min). Só o convite sai.
//
// noShowAheadOfCall: o card em No show cuja call ainda não chegou — o único
// caso em que o convite de uma call AINDA MARCADA pode ser cancelado. Call que
// já passou é histórico (a sala guarda o resumo) e nunca é apagada por aqui.
export const noShowAheadOfCall = (lead, nowMs = Date.now()) => {
  const at = callMoment(lead?.callAt);
  return !!at && isNoShowStage(lead.stage) && at.getTime() > nowMs;
};

// callInviteCanceled: o convite DESTE horário foi cancelado de propósito
// (callInviteCanceledFor = o callAt cancelado, gravado pelo cancelCallMeet).
// Enquanto o card segue em No show com esse mesmo horário, nada recria a sala
// nem o bloco na agenda pessoal do closer. Horário novo, ou o card de volta à
// etapa de call, voltam ao normal sozinhos (o carimbo deixa de casar).
export const callInviteCanceled = (lead) =>
  !!lead?.callAt && lead.callInviteCanceledFor === lead.callAt && isNoShowStage(lead.stage);
