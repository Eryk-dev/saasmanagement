import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLojas, buildBanco, buildAnuncios, buildSerieInstalacoes, custoPor, haQuanto, reais, JANELAS,
} from "../src/lib/elo-install-funnel.js";

// Resposta de GET /api/elo/install-funnel no primeiro dia das campanhas de app
// (app 1.1.0: sem passos gravados pelo app, sem eventos do app na Meta).
const DIA_UM = {
  granularity: "hour",
  meta_totals: [
    { platform: "site", spend: 28.97, impressions: 359, link_clicks: 6, installs: 0 },
    { platform: "ios", spend: 10.15, impressions: 1175, link_clicks: 6, installs: 0, registrations: 0, tutorials: 0, paywall_views: 0, checkouts: 0, trials: 0 },
    { platform: "android", spend: 6.48, impressions: 496, link_clicks: 6, installs: 2, registrations: 0, tutorials: 0, paywall_views: 0, checkouts: 0, trials: 0 },
  ],
  meta_ads: [
    { platform: "site", campaign_name: "elo-vendas", ad_name: "ad005", spend: 9, impressions: 100, link_clicks: 2, installs: 0 },
    { platform: "android", campaign_name: "elo-app-android", ad_name: "ad002", spend: 0.87, impressions: 86, link_clicks: 2, installs: 1 },
    { platform: "ios", campaign_name: "elo-app-ios", ad_name: "ad002", spend: 2.81, impressions: 339, link_clicks: 2, installs: 0 },
  ],
  meta_series: [
    { b: "2026-12-04T13:00", platform: "android", installs: 1 },
    { b: "2026-12-04T12:00", platform: "android", installs: 1 },
    { b: "2026-12-04T12:00", platform: "ios", installs: 0 },
    { b: "2026-12-04T08:00", platform: "site", installs: 0 },
  ],
  app_db: { new_users: 2, started: 2, joined_by_invite: 0, answered: 0, partner_joined: 0, subscribed: 0 },
  app_events: [],
};

test("lojas: sempre Android e iPhone, com o que a Meta contou e custo por instalação", () => {
  const [android, ios] = buildLojas(DIA_UM);
  assert.deepEqual([android.id, ios.id], ["android", "ios"]);
  assert.equal(android.instalacoes, 2);
  assert.equal(android.custoPorInstalacao, 6.48 / 2);
  assert.equal(ios.custoPorInstalacao, null, "sem instalação não existe custo (não é zero)");
  assert.deepEqual(android.anuncio.map((d) => d.rotulo), ["toques no botão", "instalações"],
    "passos que o app avisa à Meta só entram quando existe algum");
  assert.equal(android.temApp, false);
  assert.deepEqual(android.dentro, []);
});

test("lojas: sem nenhum dado, devolve zeros e não quebra", () => {
  for (const vazio of [null, undefined, {}]) {
    const [android, ios] = buildLojas(vazio);
    assert.equal(android.gasto, 0);
    assert.equal(ios.instalacoes, 0);
    assert.equal(ios.custoPorInstalacao, null);
  }
});

test("lojas: com o app 1.1.1, entram os passos avisados à Meta e os gravados pelo app", () => {
  const d = {
    meta_totals: [{ platform: "android", spend: 50, impressions: 4000, link_clicks: 60, installs: 20, registrations: 14, tutorials: 9, paywall_views: 8, checkouts: 3, trials: 2 }],
    app_events: [{ platform: "android", installs: 22, updates: 5, onboarding_2: 18, onboarding_3: 16, started: 13, joined_by_invite: 2, answered: 10, invite_seen: 9, invite_sent: 6, paywall_seen: 9, subscribe_tapped: 3, purchase_done: 2, purchase_failed: 1 }],
  };
  const [android, ios] = buildLojas(d);
  assert.deepEqual(android.anuncio.map((x) => x.valor), [60, 20, 14, 9, 8, 3, 2]);
  assert.equal(android.temApp, true);
  const dentro = Object.fromEntries(android.dentro.map((x) => [x.rotulo, x]));
  assert.equal(dentro["abriram o app"].valor, 22);
  assert.equal(dentro["começaram"].valor, 15, "começou sozinho + entrou por convite");
  assert.equal(dentro["teste grátis"].valor, 2);
  // A escada só tem passos em sequência: nenhum degrau é maior que o anterior
  // (enviar convite não é degrau, senão "viram os planos" passaria de 100%).
  assert.equal(dentro["enviaram convite"], undefined);
  const valores = android.dentro.map((x) => x.valor);
  assert.ok(valores.every((v, i) => i === 0 || v <= valores[i - 1]), `escada fora de ordem: ${valores}`);
  assert.deepEqual(android.observacoes, [
    "2 entraram por convite", "6 enviaram convite", "1 abriu a compra e não concluiu", "5 atualizaram o app (não é instalação)",
  ]);
  assert.equal(ios.temApp, false, "loja sem instalação gravada pelo app não ganha a escada de dentro do app");
  assert.deepEqual(ios.observacoes, []);
});

test("banco: quem criou conta na janela; par e assinatura ficam fora da escada", () => {
  const b = buildBanco(DIA_UM);
  assert.deepEqual(b.degraus.map((d) => [d.rotulo, d.valor]), [["começaram", 2], ["responderam", 0]]);
  assert.deepEqual([b.comecaram, b.responderam, b.parEntrou, b.assinaram, b.porConvite], [2, 0, 0, 0, 0]);
  const comConvite = buildBanco({ app_db: { started: 3, joined_by_invite: 1, answered: 2, partner_joined: 1, subscribed: 1 } });
  assert.equal(comConvite.comecaram, 4, "começou sozinho + entrou por convite");
  assert.equal(comConvite.porConvite, 1);
  assert.equal(comConvite.assinaram, 1);
  assert.equal(buildBanco(null).comecaram, 0, "sem dado não quebra");
});

test("anúncios: uma linha por loja + anúncio; instalação só faz sentido em campanha de app", () => {
  const linhas = buildAnuncios(DIA_UM);
  assert.equal(linhas.length, 3);
  assert.equal(new Set(linhas.map((l) => l.key)).size, 3, "o mesmo vídeo nas duas lojas não colide");
  const site = linhas.find((l) => l.loja === "Site");
  assert.equal(site.isApp, false);
  const android = linhas.find((l) => l.loja === "Android");
  assert.equal(android.custoPorInstalacao, 0.87);
  assert.equal(linhas.find((l) => l.loja === "iPhone").custoPorInstalacao, null);
});

test("série: soma as duas lojas por hora, ignora a campanha de site e ordena no tempo", () => {
  assert.deepEqual(buildSerieInstalacoes(DIA_UM), [{ x: "12h", v: 1 }, { x: "13h", v: 1 }]);
  const porDia = buildSerieInstalacoes({
    granularity: "day",
    meta_series: [{ b: "2026-12-05T00:00", platform: "ios", installs: 3 }, { b: "2026-12-04T00:00", platform: "android", installs: 2 }],
  });
  assert.deepEqual(porDia, [{ x: "04/12", v: 2 }, { x: "05/12", v: 3 }]);
});

test("custoPor, reais e haQuanto", () => {
  assert.equal(custoPor(10, 4), 2.5);
  assert.equal(custoPor(10, 0), null);
  assert.equal(reais(3.288), "R$ 3,29", "centavos: o valor aqui é pequeno");
  assert.equal(reais(1480.5), "R$ 1.480,50");
  assert.equal(reais(null), "—");
  assert.equal(reais(custoPor(10, 0)), "—", "sem instalação não existe custo");
  const agora = Date.parse("2026-12-04T18:30:00Z");
  assert.equal(haQuanto("2026-12-04T18:29:50Z", agora), "agora há pouco");
  assert.equal(haQuanto("2026-12-04T18:23:00Z", agora), "há 7 min");
  assert.equal(haQuanto("2026-12-04T15:30:00Z", agora), "há 3 h");
  assert.equal(haQuanto(null, agora), "", "sem data não inventa");
  assert.equal(haQuanto("lixo", agora), "");
});

test("janelas: a primeira é hoje (0 horas = desde a meia-noite)", () => {
  assert.equal(JANELAS[0].value, "0");
  assert.ok(JANELAS.every((j) => /^\d+$/.test(j.value)));
});
