import React from "react";
import { PrimaryButton } from "../atoms.jsx";
import { Modal } from "./overlay.jsx";
import { stageKind, phaseOf, isLossKind, isWonKind, lossReasonsOf, hasSaleRecord, isPartnerSaleLead } from "../lib/funnel.js";
import { usersByRole, currentUser, displayName } from "../lib/users.js";
import { CLOSED_PLANS, CLOSED_PLANS_ACTIVE, withLegacyOption, CONSULT_PACKAGES, CLOSED_PLAN_MONTHS, dealProductsOf, paymentUpfront, paymentRecurring, paymentCustom, paymentPickerValue, paymentPatchOf, isTrialProduct, isTrialPlan, TRIAL_PLAN, TRIAL_DAYS } from "../lib/payments.js";
import { DealProductField, isOneOffProduct, PopoverWithCustom, PaymentMethodPicker } from "./lead-blocks.jsx";
import { SelectPopover } from "./select-popover.jsx";
import { Choice } from "./plan-editor.jsx";
import { api } from "../lib/api.js";
import { SlotGrid, WeekSlotGrid, businessDaysFrom, nextBusinessDays, callBusyKeys, integBusyKeys, parseMoneyInput, useGoogleBusy, withGoogleBusy, hourLong, googleBusyNote, bookingLinkPending } from "../screens/today.jsx";
import { DayPicker, defaultFollowupDay } from "./followup-contact.jsx";
import { followupDayOf, ymdOf } from "../lib/followup.js";
import { BookingLinkActions, sentAgo } from "./booking-link.jsx";
import { PartnerSaleField, partnerFieldVisible, partnerPatchOf, partnerReady, partnerStateOf, paymentSkipped } from "./partner-sale.jsx";

// Gate de movimento de estágio — os três momentos do processo que exigem input:
//   handoff  = card saindo da fase SDR pra fase Closer sem closer marcado
//   lost     = card indo pra Perdido/Desqualificado (motivo obrigatório na UI;
//              o servidor aceita sem e grava "nao_informado" — API/MCP não travam)
//   won      = card indo pra Ganho sem valor de negócio (o amount vira a receita
//              da campanha no relatório de marketing e o Purchase enviado à Meta)
//   call     = card indo pra etapa de call sem hora marcada (o servidor exige;
//              a grade já esconde o horário ocupado do closer)
// Usado pelo drag-and-drop do board E pelo select de estágio do drawer.

export function moveGate(saasCfg, lead, toStage) {
  const toKind = stageKind(saasCfg, toStage);
  if (isLossKind(toKind)) return { type: "lost", toKind };
  const fromKind = stageKind(saasCfg, lead.stage || saasCfg?.funnel?.[0]?.stage);
  const fromPhase = phaseOf(fromKind);
  // Venda de parceiro (26/11/2026) não passa pro closer: quem vende é o
  // vendedor externo. Só a call continua pedindo closer (é a agenda dele).
  const partnerSale = isPartnerSaleLead(lead) && toKind !== "call";
  if (fromPhase === "sdr" && phaseOf(toKind) === "closer" && !lead.closer && !partnerSale) return { type: "handoff", toKind };
  // Indo pro Follow-up o gate abre SEMPRE: saindo da call registra QUAL
  // proposta ficou na mesa (a oferta que o follow-up vai cobrar) e, de
  // qualquer origem, pede o DIA do Contato 1 (sem horário: follow-up não
  // ocupa a agenda; já vem com hoje + o prazo do Contato 1).
  if (toKind === "followup") return { type: "offer", toKind, askOffer: fromKind === "call" };
  // Etapa de call SEM hora marcada: o servidor recusa (card em call sem horário
  // não aparece na Agenda nem ocupa slot), então o gate pede a hora ANTES de
  // mover, em vez de deixar o PATCH tomar 422 e o card não sair do lugar.
  if (toKind === "call" && !lead.callAt) return { type: "call", toKind };
  // Fechamento = passar pra Ganho OU pra Integração. Nos DOIS o gate abre
  // SEMPRE, pré-preenchido: é a última porta antes da entrega, então é aqui que
  // o closer confere (ou corrige) produto, plano, valor e pagamento. Um clique
  // confirma; ajuste re-espelha no cliente e na assinatura criados no
  // fechamento (syncWonLeadDeal na API).
  // Antes (até 22/09) o Ganho só abria quando FALTAVA valor ou produto: card que
  // já trazia os dois (link de pagamento, proposta, edição anterior) fechava
  // direto, sem ninguém conferir — e valor herdado errado virava receita e
  // conversão enviada pra Meta. Leo, 22/09: abrir sempre, pra conferir.
  if (toKind === "integracao" || isWonKind(toKind)) return { type: "won", toKind };
  return null;
}

const field = {
  width: "100%", height: 32, padding: "0 10px",
  background: "var(--bg-2)", border: "1px solid var(--line-1)",
  borderRadius: "var(--r-2)", color: "var(--fg-1)", fontSize: 13,
};
const label = { display: "block", marginBottom: 4 };
// Sem <select> nativo (06/10/2026): as listas abrem pelo SelectPopover, no
// desenho da plataforma, como o Próximo passo das Atividades.
const userOptions = (users) => users.map((u) => ({ value: u.id, label: u.name || u.id }));

export function MoveLeadModal({ lead, toStage, gate, saasCfg, onConfirm, onCancel }) {
  const isLost = gate.type === "lost";
  const isWonGate = gate.type === "won";
  const reasons = lossReasonsOf(saasCfg);
  const closers = usersByRole("closer");
  const [closer, setCloser] = React.useState(lead.closer || closers[0]?.id || "");
  const [reason, setReason] = React.useState("");
  const [note, setNote] = React.useState("");
  // Card com VENDA indo pra perda: a perda sozinha mantém a venda (o cliente
  // comprou e saiu = churn). Se a venda não aconteceu (marcou errado, desistiu
  // antes de pagar), ela precisa ser cancelada, senão segue contando nas
  // vendas, no placar e em Clientes (caso Marlininilson, 04/11/2026). A
  // escolha é obrigatória: nenhum dos dois caminhos acontece sem querer.
  const askSale = isLost && hasSaleRecord(lead);
  const [saleFate, setSaleFate] = React.useState("");
  const [callAt, setCallAt] = React.useState("");
  const [amount, setAmount] = React.useState(Number(lead.amount) > 0 ? String(lead.amount) : "");
  const [payment, setPayment] = React.useState(paymentPickerValue(lead));
  const [planClosed, setPlanClosed] = React.useState(lead.planClosed || "anual");
  // Faturado/parcelado: em quantas parcelas o dinheiro entra. Vazio = sugestão
  // do plano (12 anual, 6 semestral). Vira o cronograma de faturas "Parcela
  // i/N" no servidor; o pago × em aberto é marcado na tela Clientes.
  const [installments, setInstallments] = React.useState(
    Number(lead.paymentInstallments) > 0 ? String(lead.paymentInstallments) : "");
  // Negócio já valorado indo pra INTEGRAÇÃO, ou card que JÁ virou cliente
  // voltando pro Ganho (Integração → Ganho, #853): o gate vira conferência de
  // plano e valor (pré-preenchido, um clique) em vez de fechamento novo. Sem o
  // customerId no teste, mover um lead já fechado mostrava "Fechar como ganho
  // 🎉" pra uma venda que já existe.
  const isAdjust = isWonGate && Number(lead.amount) > 0
    && (gate.toKind === "integracao" || !!lead.customerId);
  // ENTREGA (só indo pra Integração): quem integra e quando. A integração só
  // aparece na Agenda (e replica na agenda pessoal de quem conectou o Google)
  // com `integrationAt` gravado, então o gate pergunta aqui em vez de deixar o
  // card cair na Integração sem dono nem horário — o time não tinha como saber
  // que entrou trabalho. Mesma régua do "próximo passo" do Meu dia: integrador
  // obrigatório, horário opcional (sem ele, só move e alguém marca depois).
  // Time sem ninguém marcado como integrador não é travado (askInteg = false).
  const integrators = usersByRole("integrator");
  const askInteg = isWonGate && gate.toKind === "integracao" && integrators.length > 0;
  const [integrator, setIntegrator] = React.useState(
    lead.integrator || (integrators.length === 1 ? integrators[0].id : ""));
  const [integAt, setIntegAt] = React.useState(lead.integrationAt || "");
  // Primeiro dia da grade semanal: a semana do horário que já existe (se ainda
  // não passou), senão a partir de hoje.
  const [integDay, setIntegDay] = React.useState(() => {
    const d = lead.integrationAt ? new Date(lead.integrationAt) : null;
    const today = nextBusinessDays(1)[0];
    if (!d || !Number.isFinite(d.getTime())) return today;
    d.setHours(0, 0, 0, 0);
    return d < today ? today : d;
  });
  // Como agendar (07/10/2026, o mesmo segmentado do Próximo passo das
  // Atividades): marcar agora na grade, mandar o link de convite pro cliente
  // ou só mover e marcar depois. Link enviado e ainda sem marcação abre no link.
  const [schedMode, setSchedMode] = React.useState(() => (bookingLinkPending(lead, lead.integrator || "") ? "link" : "horario"));
  // Hora ocupada do INTEGRADOR (integrationAt dos leads dele + bloqueios) vem
  // desabilitada na grade, igual à call com o closer.
  const integBusyCockpit = React.useMemo(
    () => integBusyKeys(window.SEED?.LEADS || [], integrator, lead.id),
    [integrator, lead.id],
  );
  // Mais o que está ocupado na agenda do Google de quem integra (marcação pelo
  // link, compromisso pessoal); sem Google conectado, fica só o cockpit.
  const integGoogle = useGoogleBusy(askInteg ? integrator : "", integDay, lead.id, businessDaysFrom(integDay).at(-1));
  const integBusy = hourLong(withGoogleBusy(integBusyCockpit, integGoogle));
  // displayName cai no id quando o SEED.USERS ainda não chegou (o picker vem do
  // fallback legado, que tem o nome); usa o nome da lista antes de mostrar id.
  const integName = displayName(integrator)
    || integrators.find((u) => u.id === integrator)?.name || "quem integra";
  // UniqueKids: o ganho É a compra de um pacote de consultas (mentoria 1:1) —
  // o gate captura o tamanho e o servidor cria a jornada inteira na conversão.
  const isKidsWon = isWonGate && lead.saas === "uniquekids";
  const [consultPackage, setConsultPackage] = React.useState(String(lead.consultPackage || 8));
  // O QUE foi vendido (produto da apresentação): obrigatório no fechamento de
  // quem tem catálogo — é o escopo que a Integração vai entregar e o que nomeia
  // o Plano do cliente. Já vem preenchido quando o link de pagamento gravou.
  const [dealProduct, setDealProduct] = React.useState(lead.dealProduct || "");
  // Venda de parceiro: no fechamento dá pra marcar (ou desmarcar) que quem
  // vendeu foi um vendedor externo. Some quando o produto não tem parceiro.
  const askPartner = isWonGate && partnerFieldVisible(saasCfg, lead);
  const [partnerSt, setPartnerSt] = React.useState(() => partnerStateOf(lead, saasCfg));
  // Venda de parceiro com pagamento pendente: fecha sem modo de pagamento.
  const noPayment = askPartner && paymentSkipped(partnerSt);
  const askProduct = isWonGate && !isKidsWon && dealProductsOf(lead.saas).length > 0;
  const oneOff = isOneOffProduct(lead.saas, dealProduct);
  // Teste grátis (28/10/2026): o produto "Lever Price · Teste grátis" fecha
  // como plano "teste", vale R$ 0 e não exige modo de pagamento (o cliente
  // decide depois dos dias de teste). O lead que já está em teste também
  // entra aqui (gate da Integração confirmando o fechamento).
  const trialProduct = !isKidsWon && !oneOff && isTrialProduct(lead.saas, dealProduct);
  const isTrial = trialProduct || (!isKidsWon && !oneOff && isTrialPlan(planClosed));
  // Recorrente (mensal): o valor lançado é o MENSAL — o acumulado do cliente
  // soma outra mensalidade a cada 30 dias (accruedAmountOf). Não há Nº de
  // parcelas (a cobrança não tem fim combinado), então o faturado fica fora.
  const isMonthly = !isKidsWon && !oneOff && planClosed === "mensal";
  // Condição personalizada fica fora do "faturado em quantas vezes": o que o
  // closer escreveu não é N parcelas iguais — o recebido entra pelo espelho do
  // MP ou pela baixa manual em Clientes.
  const isFaturado = !isTrial && !noPayment && !!payment && paymentUpfront(payment) === false && !paymentRecurring(payment) && !paymentCustom(payment) && !isMonthly;
  const amountNum = parseMoneyInput(amount);
  const effInstallments = Number(installments) > 0 ? Number(installments)
    : (CLOSED_PLAN_MONTHS[isKidsWon || oneOff ? "unico" : planClosed] || 12);
  // Follow-up: qual proposta ficou na mesa (só saindo da call — askOffer) e o
  // DIA do Contato 1 (followupAt, sem hora: follow-up não ocupa a agenda) —
  // nunca callAt (a agenda desenharia uma call que não existe; Beto/Milaan, 13/08).
  const isOffer = gate.type === "offer";
  const askOffer = isOffer && gate.askOffer !== false;
  const [offer, setOffer] = React.useState(lead.proposalOffer || "");
  // O PRODUTO da apresentação que ficou na mesa (espelho do Meu dia): em quem
  // tem catálogo ele acompanha o ciclo — "não chegou na proposta" dispensa.
  const [offerProduct, setOfferProduct] = React.useState(lead.proposalProduct || "");
  const offerProducts = dealProductsOf(lead.saas);
  const [followDay, setFollowDay] = React.useState(() => {
    const cur = followupDayOf(lead.followupAt);
    return cur && cur >= ymdOf(new Date()) ? cur : defaultFollowupDay();
  });
  // Hora da call pela MESMA grade do Meu dia: slot ocupado do closer vem
  // desabilitado, então não dá pra criar conflito digitando.
  const isCall = gate.type === "call";
  const askCall = !isLost && !isWonGate && !isOffer && gate.toKind === "call";
  const [day, setDay] = React.useState(() => nextBusinessDays(1)[0]);
  const busy = React.useMemo(
    () => callBusyKeys(window.SEED?.LEADS || [], closer, lead.id),
    [closer, lead.id],
  );
  // A call é OBRIGATÓRIA pra entrar na etapa (regra do servidor), tanto no gate
  // de call quanto no handoff que já cai numa etapa de call.
  const ready = isLost ? (!!reason && (!askSale || !!saleFate))
    : isWonGate ? ((isTrial || (amountNum > 0 && (!!payment || noPayment))) && (!askProduct || !!dealProduct) && (!askInteg || !!integrator) && (!askPartner || partnerReady(partnerSt)))
      : isOffer ? (!!followDay && (!askOffer || (!!offer && (offer === "nenhuma" || !offerProducts.length || !!offerProduct))))
        : askCall ? (!!closer && !!callAt)
          : !!closer;

  const slotFmt = (v) => { const d = new Date(v); return Number.isFinite(d.getTime()) ? d.toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; };
  function confirm() {
    if (!ready) return;
    // Mesma pergunta do Próximo passo: o cliente já recebeu o link e pode
    // marcar por lá também, e a integração ficaria em dobro.
    if (isWonGate && askInteg && schedMode === "horario" && integAt && integAt !== lead.integrationAt && bookingLinkPending(lead, integrator)
      && !window.confirm(`O link de convite foi enviado ${sentAgo(lead.integrationLinkSentAt)} e o cliente ainda não marcou. Se ele marcar pelo link também, a integração fica em dobro (quem integra é avisado). Marcar ${slotFmt(integAt)} mesmo assim?`)) return;
    const patch = { stage: toStage };
    const cancelSale = askSale && saleFate === "cancel";
    if (isLost) {
      patch.lostReason = reason;
      if (note.trim()) patch.lostNote = note.trim();
      // Espelho local do cancelamento (a tela some com a venda na hora); quem
      // grava é o POST /cancel-sale, que só lê stage e o motivo.
      if (cancelSale) Object.assign(patch, lead.dealType && lead.dealType !== "nova_venda" ? { wonAt: "" } : { customerId: "", wonAt: "" });
    } else if (isWonGate) {
      // Teste grátis vale R$ 0 — o valor digitado antes (se houver) não conta.
      patch.amount = isTrial ? 0 : amountNum;
      Object.assign(patch, paymentPatchOf(payment));
      // À vista/cartão zera o parcelamento (um faturado antigo não assombra).
      patch.paymentInstallments = isFaturado ? effInstallments : "";
      // Mentoria é compra única (o valor não anualiza); o pacote é o "plano".
      patch.planClosed = isKidsWon ? "unico" : oneOff ? "unico" : isTrial ? TRIAL_PLAN : planClosed;
      if (isKidsWon) patch.consultPackage = Number(consultPackage) || 8;
      if (askProduct) patch.dealProduct = dealProduct;
      if (askPartner) Object.assign(patch, partnerPatchOf(partnerSt));
      // Entrega: dono da integração e, se um horário foi escolhido, a hora dela.
      if (askInteg) { patch.integrator = integrator; if (schedMode === "horario" && integAt) patch.integrationAt = integAt; }
    } else if (isOffer) {
      if (askOffer && offer) { patch.proposalOffer = offer; patch.proposalProduct = offer === "nenhuma" ? "" : offerProduct; }
      // Espelho do Meu dia: o DIA do Contato 1; o servidor zera a sequência e
      // põe o GPS em 00:00 desse dia.
      patch.followupAt = followDay;
    } else {
      patch.closer = closer;
      if (callAt) patch.callAt = callAt;
    }
    onConfirm(patch, {
      cancelSale,
      // Nota do handoff vira um toque na timeline (contexto pro closer).
      activity: !isLost && !isWonGate && !isOffer && note.trim()
        ? { saas: lead.saas, lead: lead.id, type: "note", text: `Handoff → closer: ${note.trim()}`, author: currentUser()?.id || "", meta: { reschedule: false } }
        : null,
    });
  }

  return (
    // maxHeight+scroll vêm do Modal: com o teclado aberto no celular o gate de
    // ganho (valor/método/pacote) passa da altura visível e rola em vez de
    // cortar.
    <Modal onClose={onCancel} label="mover lead" largura={420} padding={20} painelStyle={{ padding: 18 }}>
        <div style={{ fontFamily: "var(--display)", fontSize: 16, fontWeight: 700 }}>
          {isLost ? `Mover pra “${toStage}”` : isAdjust ? "Confirmar plano e valor" : isWonGate ? "Fechar como ganho 🎉" : isOffer ? (askOffer ? "Call feita → follow-up" : "Marcar o follow-up") : isCall ? "Marcar a call" : "Passar pro closer"}
        </div>
        <div className="mono" style={{ fontSize: 11, color: "var(--fg-3)", marginTop: 3, marginBottom: 14 }}>
          {lead.name}{lead.company ? ` · ${lead.company}` : ""} → {toStage}
        </div>

        {isOffer ? (
          <>
            {askOffer && (
              <>
                {offerProducts.length > 0 && offer !== "nenhuma" && (
                  <>
                    <label className="kicker" style={label}>Qual produto ficou ofertado? *</label>
                    <PopoverWithCustom label="Produto ofertado" placeholder="o produto da apresentação…" inputStyle={field}
                      value={offerProduct} onChange={setOfferProduct}
                      options={offerProducts.map((p) => ({ value: p.id, label: p.label, group: p.group }))}
                      customLabel="Personalizado… (escrever o produto)" customPlaceholder="escreva o produto ofertado…" />
                    <div style={{ height: 10 }} />
                  </>
                )}
                <label className="kicker" style={label}>Qual proposta ficou na mesa? *</label>
                <SelectPopover label="Proposta na mesa" placeholder="a oferta que o cliente levou pra pensar…" value={offer} onChange={setOffer}
                  options={[...CLOSED_PLANS.map((p) => ({ value: p.id, label: p.label })), { value: "nenhuma", label: "não chegou na proposta" }]} />
                <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
                  fica no card e orienta o follow-up: é essa proposta que você vai cobrar
                </div>
                <div style={{ height: 12 }} />
              </>
            )}
            <label className="kicker" style={label}>Contato 1 em *</label>
            <DayPicker value={followDay} onChange={setFollowDay} label="Dia do contato 1" />
            <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
              só o dia, sem horário · não ocupa a agenda. Os contatos 2, 3 e 4 caem sozinhos pelo prazo de cada um.
            </div>
          </>
        ) : isWonGate ? (
          <>
            {/* O QUE ele comprou vem primeiro: escolher o produto já sugere o
                preço do catálogo no valor, então o resto do gate cai pronto. */}
            {askProduct && (
              <>
                <DealProductField saas={lead.saas} value={dealProduct} plan={planClosed} amount={amount}
                  fieldStyle={field} labelStyle={label}
                  onChange={(id, p) => { setDealProduct(id); if (p?.oneOff) setPlanClosed("unico"); else if (p?.trial) setPlanClosed(TRIAL_PLAN); else if (isTrialPlan(planClosed)) setPlanClosed("anual"); }}
                  onPick={(r) => { setAmount(String(r.value)); if (r.plan) setPlanClosed(r.plan); }} />
                <div style={{ height: 12 }} />
              </>
            )}
            {askPartner && (
              <>
                <PartnerSaleField saasCfg={saasCfg} lead={lead} value={partnerSt} onChange={setPartnerSt}
                  labelStyle={label} fieldStyle={field} idPrefix="gate-partner" />
                <div style={{ height: 12 }} />
              </>
            )}
            {isTrial ? (
              <>
                <label className="kicker" style={label}>Valor do negócio</label>
                <div className="mono" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>Teste grátis · {TRIAL_DAYS} dias · sem cobrança</div>
                <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
                  não conta como venda e o pagamento fica “Não pago” até ele decidir; se continuar, reedite o fechamento com o plano e o valor, e a venda conta nesse dia
                </div>
              </>
            ) : (
              <>
            <label className="kicker" style={label}>{isMonthly ? "Valor mensal (R$) *" : "Valor do negócio (R$) *"}</label>
            <input type="text" inputMode="decimal" autoComplete="off" aria-label={isMonthly ? "Valor mensal" : "Valor do negócio"}
              value={amount} autoFocus={!askProduct} placeholder={isMonthly ? "ex.: 599" : "ex.: 7.188"}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") confirm(); }}
              style={field} />
            <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
              {isMonthly
                ? "recorrência: a cada 30 dias do fechamento o acumulado do cliente soma mais uma mensalidade"
                : isAdjust
                  ? "ajustar aqui atualiza o cliente e a assinatura criados no fechamento"
                  : "vira a receita da campanha no relatório de marketing e o valor da conversão enviada pra Meta"}
            </div>
              </>
            )}
            {/* Mentoria não tem plano recorrente: o PACOTE de consultas é o que
                foi comprado, então ele substitui o "Plano fechado" no Kids. */}
            <div style={{ height: 12 }} />
            {isKidsWon ? (
              <>
                <label className="kicker" style={label}>Pacote de consultas *</label>
                <Choice label="Pacote de consultas" size="sm" value={consultPackage} onChange={setConsultPackage}
                  options={CONSULT_PACKAGES.map((n) => ({ value: String(n), label: `${n} consultas` }))} />
                <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
                  a jornada inteira nasce na tela Consultas (sem data); cada consulta marcada entra na Agenda e no Google
                </div>
              </>
            ) : (
              <>
                <label className="kicker" style={label}>Plano fechado *</label>
                {/* Serviço único (pacote de OEM avulso) não tem ciclo: o plano é o
                    próprio produto. Só os planos ativos (Anual, Semestral,
                    Recorrente mensal e Serviço único); teste grátis vem do
                    produto, e plano fora da lista aparece quando já é o deste
                    lead. */}
                {oneOff
                  ? <div className="mono" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>Serviço único · o plano é o próprio produto</div>
                  : trialProduct
                    ? <div className="mono" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>Teste grátis · {TRIAL_DAYS} dias · o plano é o próprio produto</div>
                    : <Choice label="Plano fechado" size="sm" value={planClosed} onChange={setPlanClosed}
                      options={withLegacyOption(CLOSED_PLANS_ACTIVE.filter((p) => !isTrialPlan(p.id)), CLOSED_PLANS, planClosed).map((p) => ({ value: p.id, label: p.label }))} />}
              </>
            )}
            {!noPayment && (
              <>
            <div style={{ height: 12 }} />
            <label className="kicker" style={label}>Modo de pagamento {isTrial ? "" : "*"}</label>
            <PaymentMethodPicker value={payment} onChange={setPayment} inputStyle={field} />
              </>
            )}
            {!noPayment && isTrial && <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>opcional no teste grátis: como ele pretende pagar se continuar</div>}
            {isFaturado && (
              <>
                <div style={{ height: 12 }} />
                <label className="kicker" style={label}>Faturado em quantas vezes *</label>
                <SelectPopover label="Faturado em quantas vezes" value={String(effInstallments)} onChange={setInstallments}
                  options={Array.from({ length: 12 }, (_, i) => i + 1).map((n) => ({
                    value: String(n),
                    label: `${n}x${amountNum > 0 ? ` de R$ ${(amountNum / n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""}`,
                  }))} />
                <div className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 6 }}>
                  vira o cronograma de parcelas (vencimento mensal a partir de hoje); marque cada uma como paga na tela Clientes
                </div>
              </>
            )}
            {/* Entrega: sem dono e horário a integração não aparece na Agenda
                nem na agenda pessoal do integrador, e o time não fica sabendo
                que entrou trabalho. Perguntar aqui é a última porta antes da
                entrega começar. */}
            {askInteg && (
              <>
                <div style={{ height: 16 }} />
                <div style={{ height: 1, background: "var(--line-1)", marginBottom: 14 }} />
                <label className="kicker" style={label}>Responsável pela integração *</label>
                <SelectPopover label="Responsável pela integração" placeholder="quem vai integrar…" value={integrator}
                  options={userOptions(integrators)} onChange={(v) => { setIntegrator(v); setIntegAt(""); }} />
                {integrator && (
                  <div className="today-sched" style={{ marginTop: 12 }}>
                    <div className="kicker" style={{ ...label, marginBottom: 0 }}
                      title="O horário marcado entra na Agenda e replica na agenda pessoal de quem integra (se conectou o Google). Sem horário, o card só vai pra Integração.">
                      Agendamento · agenda de {integName} <span aria-hidden="true">ⓘ</span>
                    </div>
                    <Choice label="Como agendar" size="sm" value={schedMode}
                      onChange={(v) => { setSchedMode(v); if (v !== "horario") setIntegAt(""); }}
                      options={[
                        { value: "horario", label: "Marcar agora" },
                        { value: "link", label: "Enviar link" },
                        { value: "depois", label: "Marcar depois" },
                      ]} />
                    {schedMode === "horario" && (
                      <div>
                        <WeekSlotGrid start={integDay} setStart={setIntegDay} slot={integAt} setSlot={setIntegAt} busy={integBusy} />
                        <div className={"today-sched-picked" + (integAt ? " is-set" : "")} role="status">
                          {integAt ? `✓ ${slotFmt(integAt)} · ${integName}` : "escolha um horário livre na grade"}
                        </div>
                        {googleBusyNote(integGoogle, integName) && <div className="mono dim" style={{ fontSize: 10, marginTop: 4 }}>{googleBusyNote(integGoogle, integName)}</div>}
                      </div>
                    )}
                    {schedMode === "link" && <BookingLinkActions lead={lead} userId={integrator} />}
                    {schedMode === "depois" && (
                      <div className="mono dim" style={{ fontSize: 11 }}>o card vai pra Integração sem horário; marque depois pelo Remarcar da atividade</div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        ) : isLost ? (
          <>
            <label className="kicker" style={label}>Motivo {gate.toKind === "desqualificado" ? "da desqualificação" : "da perda"} *</label>
            <SelectPopover label={gate.toKind === "desqualificado" ? "Motivo da desqualificação" : "Motivo da perda"} placeholder="escolha o motivo…"
              value={reason} onChange={setReason} options={reasons.map((r) => ({ value: r.id, label: r.label }))} />
            <div style={{ height: 10 }} />
            <label className="kicker" style={label}>Detalhe (opcional)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="ex.: fechou com o concorrente X" style={{ ...field, height: "auto", padding: "8px 10px", resize: "vertical" }} />
            {askSale && (
              <>
                <div style={{ height: 14 }} />
                <label className="kicker" style={label}>Este negócio conta como venda. E a venda? *</label>
                <Choice label="O que fazer com a venda" size="sm" value={saleFate} onChange={setSaleFate}
                  options={[
                    { value: "cancel", label: "Cancelar a venda" },
                    { value: "keep", label: "Manter (churn)" },
                  ]} />
                <div className="mono" style={{ fontSize: 10.5, color: saleFate === "cancel" ? "var(--neg)" : "var(--fg-3)", marginTop: 6, lineHeight: 1.45 }}>
                  {saleFate === "cancel"
                    ? "a venda não aconteceu: sai das vendas, do placar e da meta, e o cliente, a assinatura e as faturas criados no fechamento são apagados (cobrança real do Mercado Pago bloqueia)"
                    : saleFate === "keep"
                      ? "o cliente comprou e saiu depois: a venda continua contando. Registre a saída em Clientes → churn"
                      : "cancele se a venda não aconteceu (marcado por engano, desistiu antes de pagar); mantenha se o cliente comprou e saiu depois"}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <label className="kicker" style={label}>Closer responsável *</label>
            <SelectPopover label="Closer responsável" value={closer} onChange={setCloser} disabled={!closers.length}
              placeholder={closers.length ? "escolher o closer…" : "nenhum closer no time (Ajustes → Equipe)"} options={userOptions(closers)} />
            {askCall && (
              <>
                <div style={{ height: 10 }} />
                <label className="kicker" style={label}>Call agendada pra *</label>
                <SlotGrid days={nextBusinessDays(6)} day={day} setDay={setDay} slot={callAt} setSlot={setCallAt} busy={busy} />
              </>
            )}
            <div style={{ height: 10 }} />
            <label className="kicker" style={label}>Contexto pro closer (opcional)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="ex.: quer expandir pra 6 contas, sensível a preço" style={{ ...field, height: "auto", padding: "8px 10px", resize: "vertical" }} />
          </>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button onClick={onCancel} style={{ height: 30, padding: "0 12px", borderRadius: "var(--r-2)", border: "1px solid var(--line-1)", background: "var(--bg-2)", color: "var(--fg-2)", fontSize: 12.5 }}>cancelar</button>
          <PrimaryButton onClick={confirm} disabled={!ready}>confirmar movimento</PrimaryButton>
        </div>
    </Modal>
  );
}

// Texto do aviso quando o movimento não salva. Horário de integração recusado
// pela conferência da API (ocupado no cockpit ou na agenda do Google de quem
// integra) diz o motivo; o resto é falha genérica de rede/servidor.
const READABLE_MOVE_ERRORS = new Set(["integration_slot_taken", "sale_has_real_billing", "no_sale", "stage_required", "stage_sold"]);
export function moveErrorText(err) {
  return READABLE_MOVE_ERRORS.has(err?.body?.code) && err.message ? err.message : "O movimento do card não foi salvo · tente de novo";
}

// Executa um movimento gateado: PATCH do lead + activity extra (nota de handoff).
export async function applyGatedMove(patch, extra, leadId) {
  // Perda com a venda cancelada: move e cancela num pedido só no servidor.
  if (extra?.cancelSale) await api.cancelLeadSale(leadId, { stage: patch.stage, lostReason: patch.lostReason || "", lostNote: patch.lostNote || "" });
  else await api.update("leads", leadId, patch);
  if (extra?.activity) { try { await api.logActivity(extra.activity); } catch { /* best-effort */ } }
}
