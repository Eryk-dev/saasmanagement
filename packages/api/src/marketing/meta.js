// Meta Marketing API — insights de campanha (leitura) e gerenciamento
// (pausar/reativar/orçamento), via Graph API. Mesmo padrão do mp.js: single
// tenant, credencial via env (META_ACCESS_TOKEN — token longo de system user;
// ads_read pra métricas, ads_management pra gerenciar), factory com fetch
// injetável pra testar offline.
//
// A conta de anúncio é POR SAAS: `product.metaAdAccount` (ex.: act_1234567890),
// configurada em Ajustes → Integrações.

import { openAsBlob } from "node:fs";

const GRAPH = "https://graph.facebook.com/v23.0";
// Acima disso o vídeo sobe em pedaços (upload_phase start/transfer/finish). O
// POST único é mais rápido e continua valendo pros criativos pequenos.
const CHUNK_THRESHOLD = 20 * 1024 * 1024;

// "Invalid parameter" sozinho não diz NADA a quem está na tela — e a Graph
// quase sempre manda junto o que de fato aconteceu em error_user_msg (texto de
// gente) e o par code/subcode (o que se procura na documentação). Junta tudo
// numa linha só, sem repetir o que já está dito.
export function metaErrorText(error, fallback = "") {
  if (!error) return fallback;
  const parts = [];
  const msg = String(error.message || "").trim();
  const userMsg = String(error.error_user_msg || "").trim();
  const userTitle = String(error.error_user_title || "").trim();
  if (msg) parts.push(msg);
  const detail = userMsg || userTitle;
  if (detail && !msg.includes(detail)) parts.push(detail);
  const codes = [error.code, error.error_subcode].filter((c) => c != null).join("/");
  if (codes) parts.push(`[código ${codes}]`);
  return parts.join(" · ") || fallback;
}

// Limite de chamadas da conta. É TEMPORÁRIO e some sozinho em minutos, mas
// derrubava a leva inteira: subir 5 criativos multiplica as chamadas e o 2º já
// pegava "User request limit reached". Códigos da Graph pra isso: 4 e 17 (app e
// usuário), 32 (página), 613 e 80000+ (limites por recurso).
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
function isRateLimited(error) {
  if (!error) return false;
  if (RATE_LIMIT_CODES.has(Number(error.code))) return true;
  return error.is_transient === true && /limit|too many/i.test(String(error.message || ""));
}
// Espera crescente: a conta libera em minutos, e quem espera é um trabalho em
// background — travar 7 minutos é muito melhor que perder o vídeo já enviado.
const RETRY_WAITS_MS = [30_000, 60_000, 120_000, 240_000];

// Quem estiver tocando um trabalho pode ouvir as esperas pra mostrar na tela.
let throttleListener = null;
export function onMetaThrottle(fn) { throttleListener = fn; }

// A Meta recusa COPIAR um conjunto cujo posicionamento está sem o par que ela
// passou a exigir ("To place ads in Instagram Explore Home, please also select
// Instagram Explore", código 100/2490392), mesmo o original rodando assim.
// Regra do Leo (08/10/2026): o clone é EXATO, o cockpit não mexe em nada do
// conjunto de origem nem aceita ajuste da Meta; a dica dela vai pro erro e o
// time ajusta o conjunto de origem no Gerenciador.
const PLACEMENT_PAIR_RX = /to place ads in [^.·\[]+, please also select ([^.·\[]+)/i;
export function placementPairHint(message) {
  const m = PLACEMENT_PAIR_RX.exec(String(message || ""));
  return m ? m[0].trim() : null;
}
// O posicionamento que a Meta pede na dica ("please also select X"), já no
// nome que a Graph usa no targeting. Serve pro ajuste EXPLÍCITO do conjunto
// de origem (botão na tela, 09/10): o Gerenciador novo não mostra mais a
// lista de posicionamentos pra marcar na mão, então o cockpit faz o POST que
// o Leo faria, só quando ele clica. Rótulo fora do mapa = sem ajuste.
const PLACEMENT_BY_LABEL = {
  "instagram explore": ["instagram_positions", "explore"],
  "instagram explore home": ["instagram_positions", "explore_home"],
  "instagram feed": ["instagram_positions", "stream"],
  "instagram stories": ["instagram_positions", "story"],
  "instagram reels": ["instagram_positions", "reels"],
  "instagram profile feed": ["instagram_positions", "profile_feed"],
  "instagram profile reels": ["instagram_positions", "profile_reels"],
  "instagram search": ["instagram_positions", "ig_search"],
  "facebook feed": ["facebook_positions", "feed"],
  "facebook stories": ["facebook_positions", "story"],
  "facebook reels": ["facebook_positions", "facebook_reels"],
  "facebook marketplace": ["facebook_positions", "marketplace"],
  "facebook video feeds": ["facebook_positions", "video_feeds"],
  "facebook right column": ["facebook_positions", "right_hand_column"],
  "facebook search": ["facebook_positions", "search"],
};
export function placementFromHint(hint) {
  const m = PLACEMENT_PAIR_RX.exec(String(hint || ""));
  if (!m) return null;
  const label = m[1].trim();
  const pair = PLACEMENT_BY_LABEL[label.toLowerCase()];
  return pair ? { label, field: pair[0], position: pair[1] } : null;
}
// Melhorias automáticas do criativo (Advantage+ creative): o clone leva o
// degrees_of_freedom_spec do anúncio de origem COMO ESTÁ (ligado ou desligado,
// recurso a recurso), em vez de deixar a Meta aplicar o padrão dela no criativo
// novo. Só `standard_enhancements` sai: a Graph descontinuou essa chave e
// recusa o POST com ela (100/3858504), mesmo vindo da própria leitura.
export function freedomSpecForCopy(freedom) {
  if (!freedom || typeof freedom !== "object") return null;
  const out = JSON.parse(JSON.stringify(freedom));
  if (out.creative_features_spec && typeof out.creative_features_spec === "object") {
    delete out.creative_features_spec.standard_enhancements;
    if (!Object.keys(out.creative_features_spec).length) delete out.creative_features_spec;
  }
  return Object.keys(out).length ? out : null;
}
// Partes do asset_feed_spec que a Graph aceita de volta na criação de um
// criativo. Fora: images (vira vídeo), id, e campos que a leitura devolve mas
// a escrita recusa (additional_data, reasons_to_shop, autotranslate…).
const ASSET_FEED_FIELDS = ["ad_formats", "bodies", "titles", "descriptions", "link_urls", "call_to_action_types",
  "call_to_actions", "optimization_type", "asset_customization_rules", "groups", "captions"];
const hasFeedText = (afs) => !!afs && ["bodies", "titles", "descriptions"].some((k) => Array.isArray(afs[k]) && afs[k].length);
// Feed de origem com os vídeos trocados pelo novo (que herda os rótulos de
// todos os vídeos antigos, pra regra de personalização por posicionamento
// continuar apontando pra um vídeo que existe). null = origem sem texto no
// feed, segue pelo object_story_spec.video_data.
// Link e CTA do object_story_spec de origem (video_data.call_to_action ou
// link_data), pra quando o feed vem sem eles — ver assetFeedWithVideo.
export function storyLinkOf(spec) {
  const vd = spec?.video_data || {};
  const ld = spec?.link_data || {};
  const cta = vd.call_to_action || ld.call_to_action || null;
  const link = String(cta?.value?.link || ld.link || "").trim();
  const ctaType = String(cta?.type || "").trim();
  return { link, ctaType };
}
// Formato flexível como a Meta DEVOLVE na leitura (01/12/2026): o vídeo e o
// botão (link + CTA) ficam no object_story_spec.video_data e o feed traz só os
// textos, sem vídeo próprio. Nesse formato a Graph passou a recusar o criativo
// montado pelo feed (vídeo, link_urls e CTA dentro do asset_feed_spec) com
// "The link field is required" (100/2061015, blame "link"), mesmo com o
// link_urls preenchido, e aceita o criativo no MESMO formato da origem. Caso
// que mostrou: o lote 1569–1599 clonado do "1542 [PRICE]". Devolve o par
// { story, feed } pronto pra criação, ou null quando a origem não é desse
// formato (aí segue pelo feed com vídeo ou pelo video_data puro).
export function flexibleStoryWithVideo(sourceSpec, assetFeed, { videoId, imageUrl }) {
  if (!hasFeedText(assetFeed) || !sourceSpec?.video_data) return null;
  if (Array.isArray(assetFeed.videos) && assetFeed.videos.length) return null; // feed com vídeo próprio: outro formato
  if (!String(sourceSpec.video_data.call_to_action?.value?.link || "").trim()) return null; // sem botão no vídeo não é o formato conferido
  const story = JSON.parse(JSON.stringify(sourceSpec));
  story.video_data.video_id = String(videoId);
  // Mesma regra do video_data puro: a capa do vídeo NOVO entra por url e o
  // image_hash do antigo sai, senão a Meta usa a capa do criativo anterior.
  if (imageUrl) {
    story.video_data.image_url = imageUrl;
    delete story.video_data.image_hash;
  }
  const feed = {};
  for (const k of ASSET_FEED_FIELDS) if (assetFeed[k] != null) feed[k] = JSON.parse(JSON.stringify(assetFeed[k]));
  return { story, feed };
}
export function assetFeedWithVideo(assetFeed, { videoId, imageUrl, sourceSpec = null }) {
  if (!hasFeedText(assetFeed)) return null;
  const feed = {};
  for (const k of ASSET_FEED_FIELDS) if (assetFeed[k] != null) feed[k] = JSON.parse(JSON.stringify(assetFeed[k]));
  // Link e CTA (12/10/2026): o Gerenciador nem sempre grava o link em
  // asset_feed_spec.link_urls — em parte dos anúncios flexíveis ele fica só no
  // object_story_spec.video_data.call_to_action.value.link, que o criativo novo
  // NÃO leva (a Meta recusa video_data junto do feed). Sem link_urls a criação
  // morre em "The link field is required" (100/2061015), caso do 1491 [PRICE].
  // É cópia do que está na origem, não ajuste: o link é o mesmo do anúncio.
  const { link, ctaType } = storyLinkOf(sourceSpec);
  const hasLinks = Array.isArray(feed.link_urls) && feed.link_urls.some((l) => String(l?.website_url || "").trim());
  if (!hasLinks && link) feed.link_urls = [{ website_url: link }];
  const hasCta = Array.isArray(feed.call_to_action_types) && feed.call_to_action_types.length;
  if (!hasCta && ctaType) feed.call_to_action_types = [ctaType];
  const labels = [];
  for (const v of Array.isArray(assetFeed.videos) ? assetFeed.videos : []) {
    for (const l of v.adlabels || []) if (!labels.some((x) => x.name === l.name)) labels.push(l);
  }
  feed.videos = [{ video_id: String(videoId), ...(imageUrl ? { thumbnail_url: imageUrl } : {}), ...(labels.length ? { adlabels: labels } : {}) }];
  if (!Array.isArray(feed.ad_formats) || !feed.ad_formats.length) feed.ad_formats = ["SINGLE_VIDEO"];
  return feed;
}
export function makeMeta({ fetch: f = globalThis.fetch, accessToken, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onThrottle = (i) => throttleListener?.(i) } = {}) {
  const configured = () => !!accessToken;
  const acct = (id) => (String(id).startsWith("act_") ? String(id) : `act_${id}`);

  // Uma resposta da Graph vira objeto ou erro legível. Limite de chamadas não
  // vira erro na hora: espera e tenta de novo, porque passa sozinho.
  async function call(doFetch, { retry = true } = {}) {
    for (let tentativa = 0; ; tentativa++) {
      const res = await doFetch();
      const text = await res.text();
      let body;
      try { body = JSON.parse(text); } catch { body = {}; }
      if (res.status < 400 && !body.error) return body;

      if (retry && isRateLimited(body.error) && tentativa < RETRY_WAITS_MS.length) {
        const waitMs = RETRY_WAITS_MS[tentativa];
        onThrottle?.({ waitMs, attempt: tentativa + 1, total: RETRY_WAITS_MS.length });
        await sleep(waitMs);
        continue;
      }
      const msg = metaErrorText(body.error, text.slice(0, 300));
      const err = new Error(`Meta API -> ${res.status}: ${msg}`);
      err.status = res.status;
      err.rateLimited = isRateLimited(body.error);
      if (err.rateLimited && retry) err.message += " — a conta segue no limite depois de 4 tentativas; espere alguns minutos";
      throw err;
    }
  }

  const get = (url) => call(() => f(url));

  // Escrita (status/orçamento): POST form-encoded no nó, como a Graph espera.
  async function post(path, params) {
    if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
    return call(() => f(`${GRAPH}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, access_token: accessToken }).toString(),
    }));
  }

  return {
    configured,

    // Origem de um clique antes do sync de insights (inclusive anúncio de
    // outra conta acessível pelo token). Página pública não espera o backoff
    // dos jobs de vídeo: uma tentativa, com prazo curto e fallback no caller.
    async adAttribution(adId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      if (!/^\d{5,30}$/.test(String(adId))) throw new Error("id de anúncio inválido");
      const params = new URLSearchParams({
        fields: "id,name,adset{id,name},campaign{id,name}", access_token: accessToken,
      });
      const body = await call(() => f(`${GRAPH}/${adId}?${params}`, {
        signal: AbortSignal.timeout(2500),
      }), { retry: false });
      return {
        adId: String(body.id || adId), adName: body.name || "",
        adsetId: body.adset?.id || "", adsetName: body.adset?.name || "",
        campaignId: body.campaign?.id || "", campaignName: body.campaign?.name || "",
      };
    },

    // Insights diários por campanha no intervalo [since, until] (YYYY-MM-DD).
    // Segue a paginação do Graph até o fim. Retorna linhas normalizadas:
    // { campaignId, campaignName, date, spend, impressions, clicks, metaLeads }.
    async campaignInsights(adAccountId, { since, until }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const account = String(adAccountId).startsWith("act_") ? adAccountId : `act_${adAccountId}`;
      const params = new URLSearchParams({
        level: "campaign",
        time_increment: "1",
        time_range: JSON.stringify({ since, until }),
        fields: "campaign_id,campaign_name,spend,impressions,clicks,actions",
        limit: "500",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${account}/insights?${params}`;
      const rows = [];
      let guard = 0; // paginação não pode virar loop infinito
      while (url && guard++ < 50) {
        const body = await get(url);
        for (const r of body.data || []) {
          // "lead" é o total canônico da Meta (já agrega on-site/off-site).
          const leadAction = (r.actions || []).find((a) => a.action_type === "lead");
          rows.push({
            campaignId: r.campaign_id,
            campaignName: r.campaign_name,
            date: r.date_start,
            spend: Number(r.spend) || 0,
            impressions: Number(r.impressions) || 0,
            clicks: Number(r.clicks) || 0,
            metaLeads: Number(leadAction?.value) || 0,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Insights diários por ANÚNCIO (level=ad) — base da atribuição campanha →
    // conjunto → anúncio. Mesmo contrato do campaignInsights, linhas ganham
    // adsetId/adsetName/adId/adName + métricas de criativo (clique no link e
    // funil de vídeo: 3s e 25/50/95% assistidos).
    async adInsights(adAccountId, { since, until }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const account = String(adAccountId).startsWith("act_") ? adAccountId : `act_${adAccountId}`;
      const params = new URLSearchParams({
        level: "ad",
        time_increment: "1",
        time_range: JSON.stringify({ since, until }),
        fields: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,actions,video_p25_watched_actions,video_p50_watched_actions,video_p95_watched_actions",
        limit: "500",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${account}/insights?${params}`;
      const rows = [];
      let guard = 0; // paginação não pode virar loop infinito
      // Campos de vídeo voltam como [{action_type:"video_view", value}] por métrica.
      const vid = (arr) => Number((arr || []).find((a) => a.action_type === "video_view")?.value) || 0;
      while (url && guard++ < 50) {
        const body = await get(url);
        for (const r of body.data || []) {
          const leadAction = (r.actions || []).find((a) => a.action_type === "lead");
          rows.push({
            campaignId: r.campaign_id,
            campaignName: r.campaign_name,
            adsetId: r.adset_id || "",
            adsetName: r.adset_name || "",
            adId: r.ad_id || "",
            adName: r.ad_name || "",
            date: r.date_start,
            spend: Number(r.spend) || 0,
            impressions: Number(r.impressions) || 0,
            clicks: Number(r.clicks) || 0,
            linkClicks: Number(r.inline_link_clicks) || 0,
            video3s: vid(r.actions),           // "video_view" nas actions = 3s assistidos
            videoP25: vid(r.video_p25_watched_actions),
            videoP50: vid(r.video_p50_watched_actions),
            videoP95: vid(r.video_p95_watched_actions),
            metaLeads: Number(leadAction?.value) || 0,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Insights por PLACEMENT (publisher_platform × platform_position), agregados
    // no período (sem time_increment): onde o gasto acontece — Facebook/Instagram/
    // Audience Network/Messenger e feed/stories/reels/etc. A UTM não carrega
    // placement, então os leads aqui são os reportados pela Meta (metaLeads),
    // não os do cockpit.
    async placementInsights(adAccountId, { since, until }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        level: "account",
        breakdowns: "publisher_platform,platform_position",
        time_range: JSON.stringify({ since, until }),
        fields: "spend,impressions,clicks,inline_link_clicks,actions",
        limit: "500",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${acct(adAccountId)}/insights?${params}`;
      const rows = [];
      let guard = 0; // paginação não pode virar loop infinito
      while (url && guard++ < 50) {
        const body = await get(url);
        for (const r of body.data || []) {
          const leadAction = (r.actions || []).find((a) => a.action_type === "lead");
          rows.push({
            platform: r.publisher_platform || "unknown",
            position: r.platform_position || "unknown",
            spend: Number(r.spend) || 0,
            impressions: Number(r.impressions) || 0,
            clicks: Number(r.clicks) || 0,
            linkClicks: Number(r.inline_link_clicks) || 0,
            metaLeads: Number(leadAction?.value) || 0,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Campanhas da conta com status e orçamento — a base do gerenciamento no
    // cockpit. `dailyBudget`/`lifetimeBudget` voltam em REAIS (a Graph usa centavos).
    async listCampaigns(adAccountId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const account = String(adAccountId).startsWith("act_") ? adAccountId : `act_${adAccountId}`;
      const params = new URLSearchParams({
        fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget",
        limit: "200",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${account}/campaigns?${params}`;
      const rows = [];
      let guard = 0;
      while (url && guard++ < 20) {
        const body = await get(url);
        for (const c of body.data || []) {
          rows.push({
            id: c.id,
            name: c.name,
            status: c.status,
            effectiveStatus: c.effective_status,
            objective: c.objective || "",
            dailyBudget: c.daily_budget != null ? Number(c.daily_budget) / 100 : null,
            lifetimeBudget: c.lifetime_budget != null ? Number(c.lifetime_budget) / 100 : null,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Conjuntos de uma campanha — destino dos anúncios novos e gerenciamento
    // nível conjunto (orçamento em REAIS quando ABO).
    async listAdsets(campaignId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "id,name,status,effective_status,daily_budget",
        limit: "100",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${campaignId}/adsets?${params}`;
      const rows = [];
      let guard = 0;
      while (url && guard++ < 10) {
        const body = await get(url);
        for (const s of body.data || []) {
          rows.push({
            id: s.id, name: s.name, status: s.status, effectiveStatus: s.effective_status,
            dailyBudget: s.daily_budget != null ? Number(s.daily_budget) / 100 : null,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Anúncios da CONTA inteira (id → nome/conjunto/campanha + situação) —
    // alimenta o catálogo de atribuição com nomes vivos e a visão por nível
    // (estilo Gerenciador) com toggle de status.
    async listAccountAds(adAccountId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "id,name,adset_id,campaign_id,status,effective_status",
        limit: "200",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${acct(adAccountId)}/ads?${params}`;
      const rows = [];
      let guard = 0;
      while (url && guard++ < 25) {
        const body = await get(url);
        for (const a of body.data || []) {
          rows.push({
            id: a.id, name: a.name, adsetId: a.adset_id || "", campaignId: a.campaign_id || "",
            status: a.status, effectiveStatus: a.effective_status,
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Conjuntos da CONTA inteira — a visão por nível lista tudo de uma vez;
    // status/orçamento vivos pra toggle e edição inline (ABO ou orçamento total).
    async listAccountAdsets(adAccountId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "id,name,status,effective_status,daily_budget,lifetime_budget,campaign_id",
        limit: "200",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${acct(adAccountId)}/adsets?${params}`;
      const rows = [];
      let guard = 0;
      while (url && guard++ < 25) {
        const body = await get(url);
        for (const s of body.data || []) {
          rows.push({
            id: s.id, name: s.name, status: s.status, effectiveStatus: s.effective_status,
            dailyBudget: s.daily_budget != null ? Number(s.daily_budget) / 100 : null,
            lifetimeBudget: s.lifetime_budget != null ? Number(s.lifetime_budget) / 100 : null,
            campaignId: s.campaign_id || "",
          });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Anúncios de um conjunto — gerenciamento nível anúncio.
    async listAds(adsetId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "id,name,status,effective_status",
        limit: "200",
        access_token: accessToken,
      });
      let url = `${GRAPH}/${adsetId}/ads?${params}`;
      const rows = [];
      let guard = 0;
      while (url && guard++ < 10) {
        const body = await get(url);
        for (const a of body.data || []) {
          rows.push({ id: a.id, name: a.name, status: a.status, effectiveStatus: a.effective_status });
        }
        url = body.paging?.next || null;
      }
      return rows;
    },

    // Contas de anúncio que o TOKEN alcança — matéria-prima do "Conectar" da
    // tela Publicidade (o id escolhido vira product.metaAdAccount).
    async listAdAccounts() {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({ fields: "name,account_status,business_name", limit: "100", access_token: accessToken });
      const rows = [];
      let url = `${GRAPH}/me/adaccounts?${params}`;
      while (url) {
        const body = await get(url);
        rows.push(...(body.data || []));
        url = body.paging?.next || "";
      }
      return rows.map((a) => ({
        id: String(a.id || "").replace(/^act_/, ""),
        name: a.name || String(a.id || ""),
        business: a.business_name || "",
        active: a.account_status === 1,
      }));
    },

    // Páginas que o TOKEN administra (com o Instagram business vinculado) —
    // matéria-prima do "Conectar" da tela Redes sociais.
    async listPages() {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({ fields: "name,instagram_business_account{id,username}", limit: "100", access_token: accessToken });
      const rows = [];
      let url = `${GRAPH}/me/accounts?${params}`;
      while (url) {
        const body = await get(url);
        rows.push(...(body.data || []));
        url = body.paging?.next || "";
      }
      return rows.map((p) => ({
        pageId: String(p.id || ""),
        name: p.name || String(p.id || ""),
        igUserId: String(p.instagram_business_account?.id || ""),
        igUsername: p.instagram_business_account?.username || "",
      }));
    },

    // Descobre página (e Instagram) dos anúncios que JÁ rodam na conta — evita
    // pedir page_id na mão: o criativo novo assina com a mesma página dos atuais.
    async discoverCreativeDefaults(adAccountId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "creative{object_story_spec}",
        limit: "50",
        access_token: accessToken,
      });
      const body = await get(`${GRAPH}/${acct(adAccountId)}/ads?${params}`);
      for (const ad of body.data || []) {
        const spec = ad.creative?.object_story_spec;
        if (spec?.page_id) {
          return { pageId: String(spec.page_id), instagramUserId: spec.instagram_user_id ? String(spec.instagram_user_id) : null };
        }
      }
      return null;
    },

    // Anúncios da conta na ORDEM da varredura de comentários: ATIVOS primeiro,
    // depois os mais recentes — comentário chega onde o gasto está. Sem essa
    // ordem, o corte pegava os 25 primeiros anúncios da conta (antigos) e as
    // mídias que realmente recebem comentário ficavam DE FORA da varredura.
    async adsForScan(adAccountId, { limit = 200 } = {}) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "effective_status,created_time,creative{effective_instagram_media_id,effective_object_story_id}",
        limit: String(limit),
        access_token: accessToken,
      });
      const body = await get(`${GRAPH}/${acct(adAccountId)}/ads?${params}`);
      return (body.data || []).slice().sort((a, b) => {
        const act = (x) => (x.effective_status === "ACTIVE" ? 0 : 1);
        return act(a) - act(b) || String(b.created_time || "").localeCompare(String(a.created_time || ""));
      });
    },

    // Mídias do Instagram usadas nos anúncios da conta, inclusive as de "dark
    // post", que não aparecem no /media do perfil. É por elas que se chega aos
    // comentários de anúncio no IG (o equivalente do story id da página).
    // Ordem = adsForScan (ativos primeiro); quem chama corta no teto dele.
    async adInstagramMedia(adAccountId, opts = {}) {
      const rows = await this.adsForScan(adAccountId, opts);
      const out = [];
      for (const ad of rows) {
        const id = ad.creative?.effective_instagram_media_id;
        if (id && !out.includes(String(id))) out.push(String(id));
      }
      return out;
    },

    // Posts de PÁGINA usados nos anúncios (effective_object_story_id) — o
    // caminho confiável pros dark posts do Facebook: o /ads_posts da página
    // volta vazio nesta conta, e é nos posts de anúncio que caem quase todos
    // os comentários do FB. Mesma ordem de prioridade do adInstagramMedia.
    async adPagePosts(adAccountId, opts = {}) {
      const rows = await this.adsForScan(adAccountId, opts);
      const out = [];
      for (const ad of rows) {
        const id = ad.creative?.effective_object_story_id;
        if (id && !out.includes(String(id))) out.push(String(id));
      }
      return out;
    },

    // Upload do vídeo do criativo (não-resumável — cobre vídeos de anúncio
    // típicos; a Graph aceita até ~1GB nesse modo). Retorna o video_id.
    // `path` (arquivo em disco) é o caminho preferido: openAsBlob entrega um
    // Blob preguiçoso que o fetch lê em pedaços, então um vídeo de 150 MB não
    // ocupa memória nenhuma. `buffer` continua aceito pra chamadas pequenas.
    // Acima de CHUNK_THRESHOLD vai em PEDAÇOS: a borda da Meta recusa POST
    // único de vídeo grande com "413" e corpo vazio (foi o que derrubou o
    // upload de 143 MB). `onProgress(0..1)` alimenta a barra da tela.
    async uploadVideo(adAccountId, { buffer, path, filename = "video.mp4", title, onProgress }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const blob = path ? await openAsBlob(path) : new Blob([buffer]);
      const url = `${GRAPH}/${acct(adAccountId)}/advideos`;

      if (blob.size > CHUNK_THRESHOLD) {
        const send = (fields, file) => call(() => {
          const fd = new FormData();
          fd.append("access_token", accessToken);
          for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
          if (file) fd.append("video_file_chunk", file, filename);
          return f(url, { method: "POST", body: fd });
        });

        const started = await send({ upload_phase: "start", file_size: blob.size });
        const sessionId = started.upload_session_id;
        const videoId = String(started.video_id || "");
        if (!sessionId || !videoId) throw new Error("Meta API: início do upload em pedaços não retornou sessão");
        // A Meta dita os offsets de cada pedaço; slice() do blob de arquivo é
        // preguiçoso, então nada disso passa pela memória.
        let start = Number(started.start_offset || 0);
        let end = Number(started.end_offset || 0);
        while (start < end) {
          let sent = null;
          for (let attempt = 1; !sent; attempt++) {
            try {
              sent = await send({ upload_phase: "transfer", upload_session_id: sessionId, start_offset: start }, blob.slice(start, end));
            } catch (err) {
              if (attempt >= 3) throw err; // pedaço tem que reenviar do MESMO offset
              await sleep(2000 * attempt);
            }
          }
          start = Number(sent.start_offset);
          end = Number(sent.end_offset);
          if (onProgress) onProgress(Math.min(1, start / blob.size));
        }
        await send({ upload_phase: "finish", upload_session_id: sessionId, ...(title ? { title } : {}) });
        return videoId;
      }

      const body = await call(() => {
        const fd = new FormData();
        fd.append("access_token", accessToken);
        if (title) fd.append("title", title);
        fd.append("source", blob, filename);
        return f(url, { method: "POST", body: fd });
      });
      if (!body.id) throw new Error("Meta API: upload de vídeo não retornou id");
      return String(body.id);
    },

    // Thumbnail do vídeo (obrigatória no creative). Só existe depois que a Meta
    // processa o upload, então faz poll até aparecer (ou estourar o prazo). Dez
    // minutos porque vídeo de 150 MB demora a ser processado — e quem espera é
    // um trabalho em background, não uma requisição aberta.
    async videoThumbnail(videoId, { timeoutMs = 600000, intervalMs = 5000 } = {}) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const body = await get(`${GRAPH}/${videoId}/thumbnails?access_token=${encodeURIComponent(accessToken)}`);
        const t = (body.data || []).find((x) => x.is_preferred) || (body.data || [])[0];
        if (t?.uri) return t.uri;
        if (Date.now() >= deadline) throw new Error("Meta: vídeo ainda em processamento (thumbnail indisponível) — tente de novo em instantes");
        await sleep(intervalMs);
      }
    },

    // Creative de vídeo: página + vídeo + copy + CTA com link, e url_tags com os
    // parâmetros dinâmicos ({{campaign.id}}/{{adset.id}}/{{ad.id}}) — é o que
    // carimba o lead com a origem e fecha a atribuição por UTM no cockpit.
    async createAdCreative(adAccountId, { name, pageId, instagramUserId, videoId, imageUrl, message, title, linkUrl, ctaType = "LEARN_MORE", urlTags }) {
      const spec = {
        page_id: String(pageId),
        video_data: {
          video_id: String(videoId),
          image_url: imageUrl,
          message,
          ...(title ? { title } : {}),
          call_to_action: { type: ctaType, value: { link: linkUrl } },
        },
      };
      if (instagramUserId) spec.instagram_user_id = String(instagramUserId);
      const body = await post(`${acct(adAccountId)}/adcreatives`, {
        name,
        object_story_spec: JSON.stringify(spec),
        ...(urlTags ? { url_tags: urlTags } : {}),
      });
      return String(body.id);
    },

    // Anúncio no conjunto indicado — nasce PAUSADO por padrão: revisão humana
    // no Gerenciador antes de gastar.
    async createAd(adAccountId, { adsetId, creativeId, name, status = "PAUSED" }) {
      const body = await post(`${acct(adAccountId)}/ads`, {
        name,
        adset_id: String(adsetId),
        creative: JSON.stringify({ creative_id: String(creativeId) }),
        status,
      });
      return { id: String(body.id), name, status };
    },

    // Duplica um CONJUNTO de anúncios (deep_copy leva os anúncios dentro), na
    // mesma campanha do original e PAUSADO. É a base do "clonar e trocar o
    // vídeo": público, orçamento, posicionamento, otimização e copy vêm de
    // brinde do conjunto de origem. Retorna { adsetId, adIds } dos cópias.
    // Cópia EXATA (Leo, 08/10): nada do conjunto de origem é alterado pra
    // agradar a Meta. Recusa por posicionamento em par vira erro com a dica
    // dela e o que fazer no Gerenciador.
    async copyAdSet(adsetId, { campaignId, statusOption = "PAUSED", deepCopy = true } = {}) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = { deep_copy: deepCopy ? "true" : "false", status_option: statusOption };
      if (campaignId) params.campaign_id = String(campaignId);
      let body;
      try {
        body = await post(`${adsetId}/copies`, params);
      } catch (err) {
        const hint = placementPairHint(err.message);
        if (hint) {
          err.message += ` · o cockpit copia o conjunto exatamente como está e não altera o posicionamento por conta própria: ajuste o conjunto de origem (${hint}) e tente de novo`;
          err.placementHint = hint;
        }
        throw err;
      }
      const copied = String(body.copied_adset_id || body.id || "");
      if (!copied) throw new Error("Meta: cópia do conjunto não retornou id");
      const adIds = (body.ad_object_ids || [])
        .filter((x) => String(x.ad_object_type || "").toUpperCase() === "AD")
        .map((x) => String(x.copied_id))
        .filter(Boolean);
      return { adsetId: copied, adIds };
    },

    // Acrescenta UM posicionamento ao targeting de um conjunto (o par que a
    // Meta exige pra aceitar a cópia), a pedido explícito do time. Lê o
    // targeting atual e devolve ele inteiro com a posição a mais; nada além
    // disso muda. Já tinha = não grava.
    async addAdSetPlacement(adsetId, { field, position }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({ fields: "name,targeting", access_token: accessToken });
      const src = await get(`${GRAPH}/${adsetId}?${params}`);
      const targeting = JSON.parse(JSON.stringify(src.targeting || {}));
      const list = Array.isArray(targeting[field]) ? targeting[field] : [];
      if (list.includes(position)) return { id: String(adsetId), name: src.name || "", changed: false, positions: list };
      targeting[field] = [...list, position];
      await post(String(adsetId), { targeting: JSON.stringify(targeting) });
      return { id: String(adsetId), name: src.name || "", changed: true, positions: targeting[field] };
    },

    // Anúncios de um conjunto (id + nome), pra ler o criativo do ORIGINAL antes
    // de montar o novo. Ignora os já apagados.
    async adsOfAdSet(adsetId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({ fields: "id,name,effective_status", limit: "50", access_token: accessToken });
      const body = await get(`${GRAPH}/${adsetId}/ads?${params}`);
      return (body.data || [])
        .filter((a) => String(a.effective_status || "").toUpperCase() !== "DELETED")
        .map((a) => ({ id: String(a.id), name: a.name || "" }));
    },

    // Renomeia qualquer nó (conjunto ou anúncio) — POST {name}.
    async renameObject(objectId, name) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      await post(String(objectId), { name });
      return { id: String(objectId), name };
    },

    // object_story_spec + url_tags do criativo de um anúncio — o que a gente
    // PRESERVA ao trocar só o vídeo (página, Instagram, copy, título, CTA, link,
    // e as UTMs de atribuição).
    async getAdCreativeSpec(adId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      // asset_feed_spec: é onde o Gerenciador guarda texto principal, título,
      // descrição, link e CTA dos anúncios criados por ele hoje (formato
      // flexível / Advantage+). Nesses, o object_story_spec.video_data vem só
      // com o vídeo, e clonar só por ele dá anúncio SEM TEXTO (caso do Leo,
      // 08/10: "1491 [PRICE]" subiu com os campos vazios).
      // degrees_of_freedom_spec: as melhorias automáticas (Advantage+ creative)
      // do original, pra copiar como estão (ver freedomSpecForCopy).
      const params = new URLSearchParams({ fields: "creative{object_story_spec,asset_feed_spec,degrees_of_freedom_spec,url_tags}", access_token: accessToken });
      const body = await get(`${GRAPH}/${adId}?${params}`);
      const c = body.creative || {};
      return { spec: c.object_story_spec || null, assetFeed: c.asset_feed_spec || null, freedom: c.degrees_of_freedom_spec || null, urlTags: c.url_tags || "" };
    },

    // Mídia do criativo de UM anúncio — pra pré-visualizar o vídeo/imagem na
    // tabela de Anúncios. A Graph não dá a URL do vídeo direto no ad: pega o
    // object_story_spec (traz video_id ou imagem) e, pro vídeo, busca o `source`
    // (mp4, URL temporária) numa 2ª chamada. Retorna { type, videoUrl, imageUrl,
    // thumbnail, title }. type: "video" | "image" | "none".
    async adCreativeMedia(adId) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = new URLSearchParams({
        fields: "name,creative{object_story_spec,thumbnail_url,image_url,video_id}",
        access_token: accessToken,
      });
      const body = await get(`${GRAPH}/${adId}?${params}`);
      const c = body.creative || {};
      const spec = c.object_story_spec || {};
      const vd = spec.video_data || {};
      const ld = spec.link_data || {};
      const videoId = String(vd.video_id || c.video_id || "");
      const thumbnail = vd.image_url || ld.picture || c.thumbnail_url || c.image_url || "";
      const imageUrl = ld.image_url || c.image_url || "";
      let videoUrl = "";
      if (videoId) {
        try {
          const v = await get(`${GRAPH}/${videoId}?fields=source&access_token=${encodeURIComponent(accessToken)}`);
          videoUrl = v.source || "";
        } catch { /* sem permissão de vídeo: sobra o thumbnail */ }
      }
      const type = videoUrl ? "video" : (imageUrl || thumbnail) ? "image" : "none";
      return { type, videoUrl, imageUrl: imageUrl || thumbnail, thumbnail, title: body.name || "" };
    },

    // Cria um criativo NOVO a partir do object_story_spec de origem, trocando só
    // o vídeo (video_id + thumbnail) e mantendo todo o resto do spec.
    async createVideoCreativeFromSpec(adAccountId, { name, sourceSpec, assetFeed = null, freedom = null, videoId, imageUrl, urlTags }) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const spec = sourceSpec ? JSON.parse(JSON.stringify(sourceSpec)) : null;
      // Melhorias automáticas iguais às do original, recurso a recurso.
      const dof = freedomSpecForCopy(freedom);
      const extras = { ...(urlTags ? { url_tags: urlTags } : {}), ...(dof ? { degrees_of_freedom_spec: JSON.stringify(dof) } : {}) };
      // Texto no asset_feed_spec: o criativo novo vai com o MESMO feed (textos,
      // títulos, descrições, links, CTA, formato) e só os vídeos trocados pelo
      // novo. O object_story_spec aí leva só página e Instagram (a Meta recusa
      // video_data junto com asset_feed_spec).
      // Origem no formato flexível (vídeo e botão no object_story_spec, só
      // textos no feed): o criativo novo nasce no MESMO formato, com o vídeo
      // trocado. Ver flexibleStoryWithVideo.
      const flex = flexibleStoryWithVideo(spec, assetFeed, { videoId, imageUrl });
      if (flex) {
        const body = await post(`${acct(adAccountId)}/adcreatives`, {
          name,
          object_story_spec: JSON.stringify(flex.story),
          asset_feed_spec: JSON.stringify(flex.feed),
          ...extras,
        });
        return String(body.id);
      }
      const feed = assetFeedWithVideo(assetFeed, { videoId, imageUrl, sourceSpec: spec });
      if (feed) {
        if (!spec?.page_id) throw new Error("o anúncio de origem não tem página no object_story_spec — não dá pra montar o criativo");
        if (!Array.isArray(feed.link_urls) || !feed.link_urls.length) {
          throw new Error("o anúncio de origem está sem link de destino (nem em asset_feed_spec.link_urls nem no call_to_action) — abra o anúncio de origem no Gerenciador, confira o campo Link do site e salve, depois suba de novo");
        }
        const story = { page_id: spec.page_id };
        for (const k of ["instagram_user_id", "instagram_actor_id"]) if (spec[k]) story[k] = spec[k];
        const body = await post(`${acct(adAccountId)}/adcreatives`, {
          name,
          object_story_spec: JSON.stringify(story),
          asset_feed_spec: JSON.stringify(feed),
          ...extras,
        });
        return String(body.id);
      }
      if (!spec || !spec.video_data) {
        throw new Error("o anúncio de origem não é um anúncio de vídeo simples (sem object_story_spec.video_data) — troca de vídeo não se aplica");
      }
      spec.video_data.video_id = String(videoId);
      // A thumbnail do vídeo NOVO entra por url; o image_hash do vídeo antigo
      // tem que sair junto, senão a Meta usa a capa do criativo anterior.
      if (imageUrl) {
        spec.video_data.image_url = imageUrl;
        delete spec.video_data.image_hash;
      }
      const body = await post(`${acct(adAccountId)}/adcreatives`, {
        name,
        object_story_spec: JSON.stringify(spec),
        ...extras,
      });
      return String(body.id);
    },

    // Atualiza um anúncio: nome e/ou criativo (troca a arte sem recriar o ad).
    async updateAd(adId, { name, creativeId } = {}) {
      if (!configured()) throw new Error("Meta não configurada — defina META_ACCESS_TOKEN");
      const params = {};
      if (name) params.name = name;
      if (creativeId) params.creative = JSON.stringify({ creative_id: String(creativeId) });
      if (!Object.keys(params).length) return { id: String(adId) };
      await post(String(adId), params);
      return { id: String(adId), name };
    },

    // Pausar/reativar QUALQUER nível (campanha, conjunto ou anúncio) — o nó da
    // Graph aceita o mesmo POST {status}. Só os dois estados que operamos daqui.
    async setObjectStatus(objectId, status) {
      if (status !== "ACTIVE" && status !== "PAUSED") throw new Error(`status inválido: ${status}`);
      await post(String(objectId), { status });
      return { id: String(objectId), status };
    },

    // Orçamento diário em REAIS — campanha (CBO) ou conjunto (ABO). Nó sem
    // daily_budget falha na Graph com erro claro — repassamos.
    async setObjectBudget(objectId, dailyBudgetBRL) {
      const cents = Math.round(Number(dailyBudgetBRL) * 100);
      if (!Number.isFinite(cents) || cents <= 0) throw new Error(`orçamento inválido: ${dailyBudgetBRL}`);
      await post(String(objectId), { daily_budget: String(cents) });
      return { id: String(objectId), dailyBudget: cents / 100 };
    },
  };
}

// Singleton de produção (env), PREGUIÇOSO: imports ESM são içados e rodam antes
// do dotenv.config() do index.js — ler o env no topo congelaria o token vazio no
// dev local. Testes usam makeMeta com fetch mockado.
let _meta = null;
const inst = () => (_meta ??= makeMeta({ accessToken: process.env.META_ACCESS_TOKEN || "" }));
// Método novo na fábrica passava a valer nos testes (que injetam um meta falso)
// e quebrava SÓ em produção, porque esta fachada era uma lista escrita à mão e
// alguém sempre esquece de somar a linha. O Proxy repassa tudo, então a lista
// não existe mais pra ficar desatualizada.
export const meta = new Proxy({}, {
  get: (_t, prop) => {
    const target = inst();
    const value = target[prop];
    return typeof value === "function" ? value.bind(target) : value;
  },
  has: (_t, prop) => prop in inst(),
});
