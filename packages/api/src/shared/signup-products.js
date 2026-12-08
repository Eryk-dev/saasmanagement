// Produtos com página de cadastro que o NEGÓCIO do cliente inclui (link de
// cadastro com convite: LeverAds em /signup, LeverPrice em /cadastro). A API
// usa para montar os links (customers/routes.leverads-orgs.js) e o vínculo do
// LeverPrice pelo e-mail (customers/leverprice-orgs.js); a SPA usa para saber
// quais botões mostrar antes do clique (components/leverads-accounts.jsx).
// Sem dependências: a SPA importa este arquivo direto (os Dockerfiles de build
// web copiam `shared/`).
//
// Fontes, da mais forte para a mais fraca:
//   1. `customer.products`: os produtos de todas as assinaturas com plano
//      (billing/plan-history.js, syncCustomerPlanFromSub). Quando existe, manda.
//   2. Sem ela, a união do que a venda diz: `planSnapshot.product` /
//      `accessProduct` (retrato do 1º item), os itens do negócio no lead
//      (`dealItems[].product` / `dealProduct`) e `planCode` / `dealProduct` do
//      cliente. É união porque o retrato guarda só o 1º item: um pacote
//      LeverAds + LeverPrice sem assinatura ainda perderia o segundo.
// Código de plano vira produto pelo plano do catálogo, quando ele é passado
// (`plans`), ou pelo prefixo (`price_*` é LeverPrice, `men_*` é Mentoria, as
// linhas oem/ads e os códigos legados são LeverAds). Código desconhecido
// (venda "Personalizado" com nome livre) não informa nada.
//
// Sem informação nenhuma, devolve ["leverads"] (o link de sempre). Negócio só
// de Mentoria (ou de outro produto sem sistema) devolve [].
//
// Nome do plano (08/12/2026, decisão do dono): cliente antigo com o LeverPrice
// só no NOME ("OEM + Price Essencial · Anual", sem código, sem `products`, sem
// retrato) não ganhava o link nem a linha do LeverPrice. Plano cujo nome cita
// "Price" conta como LeverPrice (productsOfName, a mesma régua do CRM novo).
// O nome entra SÓ em signupProductsOf (link de cadastro, ficha e vínculo do
// LeverPrice por e-mail), e só sem `customer.products`. dealProductsOf sem
// `byName` continua só com código, catálogo e `products`: é ele que a
// liberação do LeverPrice pago lê (billing/leverprice-access.js), e acesso e
// cobrança não leem o nome do plano.

import { planProductOf } from "./plan-resources.js";

export const SIGNUP_PRODUCTS = [
  { id: "leverads", label: "LeverAds" },
  { id: "leverprice", label: "LeverPrice" },
];
const SIGNUP_IDS = SIGNUP_PRODUCTS.map((p) => p.id);
const KNOWN = new Set([...SIGNUP_IDS, "mentoria"]);
// Linhas e códigos legados do LeverAds (proposals/proposal-catalog.js).
const LEVERADS_CODES = new Set(["oem_pack", "full", "fulloem", "oem", "parcialA", "parcialoem", "avulso"]);

// Produto de um código de plano/dealProduct; "" quando o código não diz.
export function productOfCode(code, plans = []) {
  const key = String(code || "").trim();
  if (!key) return "";
  const plan = (plans || []).find((p) => p && (p.code === key || p.id === key));
  if (plan) return planProductOf(plan);
  if (/^price(_|$)/.test(key)) return "leverprice";
  if (/^men(_|$)/.test(key) || key === "mentoria") return "mentoria";
  if (/^(oem|ads)_/.test(key) || LEVERADS_CODES.has(key)) return "leverads";
  return "";
}

// Produtos que um nome de plano cita: o código, quando o texto é um, mais as
// palavras do nome (minúsculas, sem acento). "Preço especial" não é Price;
// nome sem pista ("Personalizado Loja X", "Anual") não diz nada.
const NAME_RULES = [
  ["leverprice", /\b(lever)?price\b/],
  // "1000 SKUS (4.00) + PRICE (640.00)": a faixa de SKUs é do LeverAds (08/12/2026, decisão do dono)
  ["leverads", /\b(oem|ads|leverads|full|fulloem|parcial\w*|avulso|skus?)\b/],
  ["mentoria", /\bmentoria\b/],
];
export function productsOfName(text, plans = []) {
  const code = productOfCode(text, plans);
  const t = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const found = NAME_RULES.filter(([, re]) => re.test(t)).map(([id]) => id);
  return [...new Set([code, ...found].filter(Boolean))];
}

const fromSnapshot = (snap) => {
  const prod = snap?.product || snap?.accessProduct || "";
  return KNOWN.has(prod) ? prod : "";
};

// Os produtos que a venda cita (sem filtro de página de cadastro). `byName`
// soma o nome do plano (`customer.plan`, `customer.dealProduct`,
// `lead.dealProduct`); só signupProductsOf liga.
export function dealProductsOf({ customer, lead, plans = [], byName = false } = {}) {
  const listed = Array.isArray(customer?.products) ? customer.products.filter((p) => KNOWN.has(p)) : [];
  if (listed.length) return [...new Set(listed)];
  const items = Array.isArray(lead?.dealItems) ? lead.dealItems.map((i) => i?.product) : [];
  const found = [
    fromSnapshot(customer?.planSnapshot),
    ...items.map((c) => productOfCode(c, plans)),
    productOfCode(lead?.dealProduct, plans),
    productOfCode(customer?.planCode, plans),
    productOfCode(customer?.dealProduct, plans),
    ...(byName ? [customer?.plan, customer?.dealProduct, lead?.dealProduct].flatMap((t) => productsOfName(t, plans)) : []),
  ].filter(Boolean);
  return [...new Set(found)];
}

// Os produtos com página de cadastro, na ordem de SIGNUP_PRODUCTS. Lê também
// o nome do plano (link, ficha e vínculo do LeverPrice por e-mail).
export function signupProductsOf({ customer, lead, plans = [] } = {}) {
  const found = dealProductsOf({ customer, lead, plans, byName: true });
  if (!found.length) return ["leverads"];
  return SIGNUP_IDS.filter((id) => found.includes(id));
}

export const signupProductLabel = (id) => SIGNUP_PRODUCTS.find((p) => p.id === id)?.label || id;
