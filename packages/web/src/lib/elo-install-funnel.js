// Funil de instalação do Elo — a parte que não é tela: transforma a resposta de
// GET /api/elo/install-funnel nas linhas que a tela desenha.
//
// Três fontes chegam juntas, e NÃO se misturam num funil só (os números de uma
// não são um subconjunto dos da outra):
//   meta_*     números da Meta (impressões, toques no botão, instalações e, a
//              partir do app 1.1.1, os passos que o app avisa à Meta) — por loja
//              e por anúncio.
//   app_events passos que o próprio app grava no banco do Elo (1.1.1 em diante) —
//              por loja, a partir da primeira abertura.
//   app_db     tabelas do app (qualquer versão): quem criou conta na janela e até
//              onde foi. Sem separação por loja.

export const LOJAS = [
  { id: "android", label: "Android" },
  { id: "ios", label: "iPhone" },
];

// Janela em horas; "0" é hoje (desde a meia-noite no fuso da conta de anúncios).
export const JANELAS = [
  { value: "0", label: "Hoje" },
  { value: "24", label: "24 h" },
  { value: "168", label: "7 dias" },
  { value: "720", label: "30 dias" },
];

const n = (v) => Number(v) || 0;

// Dinheiro com centavos: aqui os valores são pequenos (instalação a R$ 3,29) e o
// formato compacto do cockpit arredonda pra real inteiro.
export function reais(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return `R$ ${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Custo por resultado; sem resultado não existe custo (não é zero).
export function custoPor(gasto, resultado) {
  return n(resultado) > 0 ? n(gasto) / n(resultado) : null;
}

const porLoja = (lista) => Object.fromEntries((lista || []).map((x) => [x.platform, x]));

// Um bloco por loja: o que o anúncio entregou (Meta) e o que aconteceu dentro
// do app (quando o app já grava os passos).
export function buildLojas(d) {
  const meta = porLoja(d?.meta_totals);
  const app = porLoja(d?.app_events);
  return LOJAS.map(({ id, label }) => {
    const m = meta[id] || {};
    const a = app[id] || null;
    // A escada começa no toque no botão: impressão é outra ordem de grandeza e
    // achataria as barras que importam (ela vai no cabeçalho do bloco).
    const anuncio = [
      { rotulo: "toques no botão", valor: n(m.link_clicks) },
      { rotulo: "instalações", valor: n(m.installs) },
    ];
    // Passos que o app avisa à Meta (1.1.1+). Só entram quando existe algum:
    // antes disso seria uma escada de zeros que parece problema e não é.
    const avisados = [
      { rotulo: "começaram", valor: n(m.registrations) },
      { rotulo: "responderam", valor: n(m.tutorials) },
      { rotulo: "viram os planos", valor: n(m.paywall_views) },
      { rotulo: "tocaram em assinar", valor: n(m.checkouts) },
      { rotulo: "teste grátis", valor: n(m.trials) },
    ];
    if (avisados.some((x) => x.valor > 0)) anuncio.push(...avisados);

    const temApp = Boolean(a && n(a.installs) > 0);
    // Só passos que acontecem em sequência: cada um é um subconjunto do
    // anterior, então a passagem nunca passa de 100%. Enviar convite não é
    // degrau (dá pra ver os planos sem ter enviado): vai nas observações.
    const dentro = temApp ? [
      { rotulo: "abriram o app", valor: n(a.installs) },
      { rotulo: "2ª tela", valor: n(a.onboarding_2) },
      { rotulo: "3ª tela", valor: n(a.onboarding_3) },
      { rotulo: "começaram", valor: n(a.started) + n(a.joined_by_invite) },
      { rotulo: "responderam", valor: n(a.answered) },
      { rotulo: "viram os planos", valor: n(a.paywall_seen) },
      { rotulo: "tocaram em assinar", valor: n(a.subscribe_tapped) },
      { rotulo: "teste grátis", valor: n(a.purchase_done) },
    ] : [];
    const observacoes = temApp ? [
      n(a.joined_by_invite) ? `${n(a.joined_by_invite)} ${n(a.joined_by_invite) === 1 ? "entrou" : "entraram"} por convite` : "",
      n(a.invite_sent) ? `${n(a.invite_sent)} ${n(a.invite_sent) === 1 ? "enviou" : "enviaram"} convite` : "",
      n(a.purchase_failed) ? `${n(a.purchase_failed)} ${n(a.purchase_failed) === 1 ? "abriu a compra e não concluiu" : "abriram a compra e não concluíram"}` : "",
      n(a.updates) ? `${n(a.updates)} ${n(a.updates) === 1 ? "atualizou" : "atualizaram"} o app (não é instalação)` : "",
    ].filter(Boolean) : [];

    return {
      id, label,
      gasto: n(m.spend),
      impressoes: n(m.impressions),
      toques: n(m.link_clicks),
      instalacoes: n(m.installs),
      custoPorInstalacao: custoPor(m.spend, m.installs),
      anuncio,
      temApp,
      dentro,
      observacoes,
    };
  });
}

// O que as tabelas do app mostram pra quem criou conta na janela (todas as lojas).
// "par entrou" e "teste ou assinatura" não dependem um do outro: os dois se
// comparam com quem respondeu, por isso ficam fora da escada (são números soltos).
export function buildBanco(d) {
  const b = d?.app_db || {};
  return {
    degraus: [
      { rotulo: "começaram", valor: n(b.started) + n(b.joined_by_invite) },
      { rotulo: "responderam", valor: n(b.answered) },
    ],
    comecaram: n(b.started) + n(b.joined_by_invite),
    porConvite: n(b.joined_by_invite),
    responderam: n(b.answered),
    parEntrou: n(b.partner_joined),
    assinaram: n(b.subscribed),
  };
}

// Linhas da tabela por anúncio. O mesmo vídeo roda nas duas lojas (e na
// campanha de site), então a chave é loja + anúncio.
export function buildAnuncios(d) {
  const nomeLoja = { android: "Android", ios: "iPhone", site: "Site" };
  return (d?.meta_ads || []).map((r) => ({
    key: `${r.platform}:${r.campaign_name}:${r.ad_name}`,
    loja: nomeLoja[r.platform] || r.platform,
    isApp: r.platform === "android" || r.platform === "ios",
    anuncio: r.ad_name,
    gasto: n(r.spend),
    impressoes: n(r.impressions),
    toques: n(r.link_clicks),
    instalacoes: n(r.installs),
    custoPorInstalacao: custoPor(r.spend, r.installs),
    comecaram: n(r.registrations),
    responderam: n(r.tutorials),
    testes: n(r.trials),
  }));
}

// Série do gráfico: instalações contadas pela Meta (as duas lojas somadas) por
// hora ou por dia. O rótulo é só a hora ("14h") ou o dia ("04/12").
export function buildSerieInstalacoes(d) {
  const porBalde = new Map();
  for (const r of d?.meta_series || []) {
    if (r.platform !== "android" && r.platform !== "ios") continue;
    porBalde.set(r.b, (porBalde.get(r.b) || 0) + n(r.installs));
  }
  const porHora = d?.granularity !== "day";
  return [...porBalde.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([b, v]) => ({ x: porHora ? `${b.slice(11, 13)}h` : `${b.slice(8, 10)}/${b.slice(5, 7)}`, v }));
}

// "há 3 min", pra dizer de quando são os números da Meta. Sem data, não inventa.
export function haQuanto(iso, agora = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const min = Math.max(0, Math.round((agora - t) / 60_000));
  if (min < 1) return "agora há pouco";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `há ${h} h` : `há ${Math.round(h / 24)} dias`;
}
