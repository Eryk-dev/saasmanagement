// Servidor da tela "Links de pagamento" (id `offers`): o HISTÓRICO dos links
// gerados no nome de um lead ou cliente (pelo card, pela tela ou pela ficha),
// agrupado por CLIENTE com o saldo pago × em aberto, e a baixa manual de um
// link (dinheiro que entrou por fora e alguém marcou à mão).
//
// Os links FIXOS das ofertas (mpago.la iguais pra todo mundo) saíram em
// 10/09/2026: todo link agora nasce no nome de alguém, senão o pagamento não
// casa. A collection `offers` fica no banco como histórico, sem rota.
//
// O status do dinheiro vem do espelho do Mercado Pago (payment-links.js).
// A baixa manual (12/10/2026) é dinheiro de verdade com prova (data, meio,
// autor): link COM fatura dá baixa na fatura com essa prova; link de CLIENTE
// sem fatura cria a fatura avulsa já paga (senão o dinheiro sumia do caixa —
// o Financeiro só lia faturas); link de LEAD ainda sem cliente só marca o
// link (a fatura é do cliente, pós-Ganho).

import { enrichPaymentLinks, filterPaymentLinks, groupPaymentLinks, validateManualPaid, GROUP_TABS, GATEWAY_PAID } from "./payment-links.js";
import { gatewayLabel } from "./gateways.js";
import { logActivity } from "../crm/lead-flow.js";
import { isAdmin, isMasterKey } from "../auth/roles.js";
import { syncCustomerArr } from "../billing/billing.js";

// Quem vê o quê (Leo, 10/09/2026): closer vê SÓ os links que ele mesmo gerou;
// admin vê todos e filtra por closer. Sessão sem usuário (key mestre: MCP,
// integrações) conta como admin. A régua mora aqui, não na tela.
const seesAll = (req) => isMasterKey(req.authUser) || isAdmin(req.authUser);
const ownsLink = (req, link) => seesAll(req) || String(link.createdBy || "") === String(req.authUser.id);

const brl = (v) => `R$ ${(Math.round((Number(v) || 0) * 100) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const MANUAL_LABEL = { pix: "PIX", boleto: "boleto", cartao: "cartão", transferencia: "transferência", dinheiro: "dinheiro", outro: "outro meio" };

export function registerOfferRoutes(app, repo) {
  // Lead da timeline de um link: o próprio lead, ou o lead de origem do cliente.
  async function leadOfLink(link) {
    if (link.lead) return link.lead;
    if (!link.customer) return "";
    const c = await repo.get("customers", link.customer).catch(() => null);
    return c?.leadId || "";
  }
  async function note(link, text, meta, author) {
    try {
      const lead = await leadOfLink(link);
      if (!lead) return;
      await logActivity(repo, { saas: link.saas || "", lead, type: "system", text, meta, author });
    } catch { /* timeline é registro, nunca derruba a baixa */ }
  }
  async function enrichOne(link) {
    const [payments, invoices] = await Promise.all([repo.list("mp_payments"), repo.list("invoices")]);
    return enrichPaymentLinks([link], payments, invoices)[0];
  }

  // Histórico de UM lead/cliente, do mais novo pro mais velho, com o saldo
  // pago × em aberto vindo da MESMA conta da tela (groupPaymentLinks): ninguém
  // soma dinheiro duas vezes. O par lead↔cliente é resolvido pelos dois lados
  // (lead.customerId, customer.leadId), então o histórico não se perde quando o
  // lead vira Ganho.
  async function targetHistory(leadId, customerId, saas) {
    // Os dois lados do par (o doc serve só pra isso): lead ganho aponta pro
    // cliente, cliente aponta pro lead de origem.
    const [lead, customer] = await Promise.all([
      leadId ? repo.get("leads", leadId).catch(() => null) : null,
      customerId ? repo.get("customers", customerId).catch(() => null) : null,
    ]);
    const ids = {
      lead: leadId || customer?.leadId || "",
      customer: customerId || lead?.customerId || "",
    };
    const empty = { links: [], totals: { generated: 0, paid: 0, waiting: 0, failed: 0 }, counts: { links: 0, paid: 0, waiting: 0, failed: 0, superseded: 0 }, target: ids };
    if (!ids.lead && !ids.customer) return empty;
    const [all, payments, invoices] = await Promise.all([
      repo.list("payment_links"), repo.list("mp_payments"), repo.list("invoices"),
    ]);
    // Enriquecer o histórico INTEIRO antes de recortar, igual à tela: o
    // "substituído" compara com todos os links do alvo, e o casamento de
    // pagamento, com todo o espelho. `enrichPaymentLinks` já devolve do mais
    // novo pro mais velho.
    const enriched = enrichPaymentLinks(filterPaymentLinks(all, { saas }), payments, invoices);
    const ofTarget = enriched.filter((l) =>
      (ids.lead && l.lead === ids.lead) || (ids.customer && l.customer === ids.customer));
    if (!ofTarget.length) return empty;
    // Saldo pela MESMA conta da tela (groupPaymentLinks): o total é a soma de
    // todos os grupos, então não importa se o alvo cai em um grupo (cliente) ou
    // em dois (lead ainda sem Ganho + cobrança da ficha).
    const { totals, counts } = groupPaymentLinks(ofTarget);
    return { links: ofTarget, totals, counts, target: ids };
  }

  // Histórico agrupado por cliente. O enriquecimento roda sobre o histórico
  // INTEIRO do produto antes do recorte de data: "substituído" e o casamento
  // de pagamento dependem do todo (um link antigo não pode virar "aguardando"
  // só porque o novo ficou fora do período). `since/until` = dia do negócio
  // (BRT), o mesmo filtro de período do topo do cockpit; `by` = quem gerou.
  //
  // `?lead=` / `?customer=` (19/11/2026) devolve o histórico de UM alvo, pro
  // modal do link de pagamento mostrar o que já foi gerado pra aquele cliente
  // antes de gerar outro: sem recorte de período e sem o filtro de vendedor
  // (quem abre o modal já está dentro do card; a pergunta é "o que já mandei
  // pra ele", mesmo que outra pessoa tenha gerado). Lead e cliente do mesmo
  // negócio contam como o mesmo alvo: link gerado antes do Ganho fica no card.
  app.get("/api/payment-links", async (req) => {
    const q = req.query || {};
    const saas = String(q.saas || "");
    if (q.lead || q.customer) return targetHistory(String(q.lead || ""), String(q.customer || ""), saas);
    const since = String(q.since || "").slice(0, 10);
    const until = String(q.until || "").slice(0, 10);
    const mine = !seesAll(req);
    const by = mine ? String(req.authUser.id) : String(q.by || "");
    const status = String(q.status || "todos");
    const [all, payments, invoices, leads, customers, users] = await Promise.all([
      repo.list("payment_links"), repo.list("mp_payments"), repo.list("invoices"),
      repo.list("leads"), repo.list("customers"), repo.list("users").catch(() => []),
    ]);
    const enrichedAll = enrichPaymentLinks(filterPaymentLinks(all, { saas }), payments, invoices);
    const scoped = filterPaymentLinks(enrichedAll, { since, until, by });
    const grouped = groupPaymentLinks(scoped, { leads, customers, users });
    const tab = GROUP_TABS[status] || GROUP_TABS.todos;
    // Em aberto de ANTES do período: o padrão do topo é 30 dias e esconderia
    // um link velho que ainda espera pagamento. A tela avisa numa linha.
    const before = since
      ? filterPaymentLinks(enrichedAll, { by }).filter((l) => l.status !== "paid" && l.status !== "superseded"
        && !["rejected", "cancelled", "refunded", "charged_back"].includes(l.status) && String(l.createdAt || "").slice(0, 10) < since)
      : [];
    return {
      ...grouped,
      groups: grouped.groups.filter(tab),
      links: scoped,
      // `mine` = a tela mostra "seus links" e esconde o filtro de vendedor.
      scope: { mine, by },
      sellers: mine ? [] : grouped.sellers,
      period: { since, until },
      backlog: { count: before.length, waiting: Math.round(before.reduce((a, l) => a + (Number(l.amount) || 0), 0) * 100) / 100 },
    };
  });

  // Baixa manual: o dinheiro entrou por fora do link. Espelho do pay/unpay da
  // fatura (routes.billing.js): 409 quando o MP já pagou (não existe "marcar"
  // o que é fato) e quando o link tem fatura (a baixa é da fatura, na ficha
  // do cliente, senão o mesmo dinheiro vira dois registros).
  app.post("/api/payment-links/:id/pay", async (req, reply) => {
    const link = await repo.get("payment_links", req.params.id);
    if (!link) return reply.code(404).send({ error: "Not found" });
    if (!ownsLink(req, link)) return reply.code(403).send({ error: "esse link foi gerado por outra pessoa: só quem gerou (ou um admin) dá baixa" });
    const { error, value } = validateManualPaid(req.body || {});
    if (error) return reply.code(400).send({ error });
    const cur = await enrichOne(link);
    if (GATEWAY_PAID.has(cur.paidBy)) return reply.code(409).send({ error: `esse link já foi pago pelo ${gatewayLabel(cur.paidBy)}` });
    const author = req.authUser?.id || "";
    const markedAt = new Date().toISOString();
    const paidProof = { kind: "manual", at: value.at, method: value.method, note: value.note, by: author || "api", markedAt, link: link.id };
    let invoiceId = link.invoice || "";
    if (link.invoice) {
      // Link COM fatura: a baixa é da fatura, com a mesma prova (uma porta só).
      const inv = await repo.get("invoices", link.invoice);
      if (inv && inv.status === "paid" && inv.mpPaymentId) return reply.code(409).send({ error: `a fatura desse link já foi paga pelo ${gatewayLabel(inv.paidGateway)}` });
      if (inv && inv.status !== "paid") {
        await repo.update("invoices", inv.id, { status: "paid", paidAt: value.at, paidMethod: value.method, paidProof });
        if (inv.subscription) {
          const stillOverdue = (await repo.list("invoices")).some((i) => i.subscription === inv.subscription && i.id !== inv.id && i.status === "overdue");
          const sub = await repo.get("subscriptions", inv.subscription);
          if (sub?.status === "past_due" && !stillOverdue) { await repo.update("subscriptions", sub.id, { status: "active" }); await syncCustomerArr(repo, sub.customer); }
        }
      }
    } else if (link.customer) {
      // Link de CLIENTE sem fatura: o dinheiro vira fatura avulsa já paga —
      // é assim que entra no caixa (cashIn) e na ficha do cliente.
      const inv = await repo.create("invoices", {
        customer: link.customer, saas: link.saas || "", amount: Number(link.amount) || 0, kind: "manual",
        title: link.title || "Link de pagamento", status: "paid", dueDate: value.at, paidAt: value.at,
        paidMethod: value.method, paidProof, paymentLink: link.id, createdAt: markedAt,
      });
      invoiceId = inv.id;
    }
    const updated = await repo.update("payment_links", link.id, {
      manualPaid: { ...value, by: author, markedAt },
      ...(invoiceId && !link.invoice ? { invoice: invoiceId } : {}),
    });
    await note(updated, `Link de pagamento marcado como pago à mão: ${brl(link.amount)} (${MANUAL_LABEL[value.method] || value.method})${value.note ? ` · ${value.note}` : ""}`,
      { event: "link_manual_paid", linkId: link.id, amount: link.amount, method: value.method, at: value.at }, author || "api");
    return { ok: true, link: await enrichOne(updated) };
  });

  app.post("/api/payment-links/:id/unpay", async (req, reply) => {
    const link = await repo.get("payment_links", req.params.id);
    if (!link) return reply.code(404).send({ error: "Not found" });
    if (!ownsLink(req, link)) return reply.code(403).send({ error: "esse link foi gerado por outra pessoa: só quem gerou (ou um admin) desfaz" });
    if (!link.manualPaid) return { ok: true, link: await enrichOne(link) };
    const author = req.authUser?.id || "";
    // Desfaz também a fatura que essa baixa pagou/criou (nunca a baixada pelo MP).
    if (link.invoice) {
      const inv = await repo.get("invoices", link.invoice);
      if (inv?.mpPaymentId) return reply.code(409).send({ error: `a fatura desse link foi paga pelo ${gatewayLabel(inv.paidGateway)} — não dá pra desfazer` });
      if (inv?.paymentLink === link.id) await repo.remove("invoices", inv.id);
      else if (inv?.paidProof?.link === link.id) await repo.update("invoices", inv.id, { status: "open", paidAt: "", paidMethod: "", paidProof: null });
    }
    const updated = await repo.update("payment_links", link.id, { manualPaid: null, ...(link.invoice && (await repo.get("invoices", link.invoice)) == null ? { invoice: "" } : {}) });
    await note(updated, `Baixa manual desfeita no link de pagamento: ${brl(link.amount)}`,
      { event: "link_manual_unpaid", linkId: link.id, amount: link.amount }, author || "api");
    return { ok: true, link: await enrichOne(updated) };
  });
}
