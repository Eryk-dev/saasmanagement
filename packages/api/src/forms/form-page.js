// Página pública do form (/f/:id) + script de embed. HTML standalone servido pela
// API — zero dependência do SPA admin. A definição sanitizada vai inline em
// window.__FORM__ (sem round-trip extra numa página de conversão).
//
// Linguagem visual portada do funil /diagnostico do Levercopy (handoff Lever
// Talents): logo + pill de etapa no topo, progresso segmentado, eyebrow com ponto
// pulsante, headline display, cards de opção com bullet/glow, stagger, CTA
// full-width, telas de insight (loading com copy + stat) e tela final com ícone
// de sucesso. Tudo parametrizado pelos tokens do tema do form — tons
// intermediários (inks/lines/glow) derivados via color-mix.
//
// Navegação por TELAS (steps): perguntas com `stack` dividem a tela; tipo
// "insight" é tela própria com auto-avanço. `*palavra*` nos títulos vira
// itálico na cor da marca. A fonte do tema é carregada do Google Fonts.
//
// O script do cliente evita template literals de propósito: o arquivo inteiro é um
// template literal, então o código interno usa concatenação pra não escapar crase.

const escJson = (obj) => JSON.stringify(obj).replace(/</g, "\\u003c");
const escAttr = (s) => String(s).replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Meta Pixel da página de conversão. O pixel é POR PRODUTO (product.metaPixelId,
// editado em Ajustes → Integrações); fallback no env META_PIXEL_ID (que por sua
// vez tem o default legado do lever-ads). Sem CAPI server-side aqui, então é
// só client-side: PageView no load + evento Lead no submit (sem eventID/dedup).
const META_PIXEL_ID = process.env.META_PIXEL_ID || "971201888623790";
// Tráfego INTERNO (Leo/equipe) não pode sujar funil, A/B nem o Pixel. Como o
// cockpit e o form dividem a mesma origem, navegador logado (cockpit_key no
// localStorage) se auto-exclui; ?equipe=1 marca navegadores que não logam
// (videomaker etc.) e ?equipe=0 desmarca. Roda ANTES do pixel.
const internalHead = `<script>
(function () {
  try {
    var q = new URLSearchParams(location.search);
    var v = q.get('equipe');
    if (v === '1' || v === '0') localStorage.setItem('fe_equipe', v);
    window.__INTERNAL__ = localStorage.getItem('fe_equipe') === '1' || !!localStorage.getItem('cockpit_key');
  } catch (e) { window.__INTERNAL__ = false; }
})();
</script>`;

const metaPixelHead = (pixelId) => {
  const id = String(pixelId || "").replace(/\D/g, "") || META_PIXEL_ID;
  return id
    ? `<!-- Meta Pixel (não dispara pra equipe — __INTERNAL__) -->
<script>
if (!window.__INTERNAL__) {
!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${id}');
fbq('track', 'PageView');
}
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1"></noscript>
<!-- End Meta Pixel -->`
    : "";
};

// Marca padrão de todo formulário: o ícone Lever (círculo + seta). Duas versões
// pra manter contraste: BRANCA pro fundo escuro, COLORIDA (navy+teal) pro claro
// do design system. A escolha é pela luminância do bg do tema. Tamanho fixo
// (não depende de theme.logoHeight) pra ser durável: o builder não tem editor
// de logo, então nenhum save reverte a marca.
const BRAND_ICON = "https://copy.levermoney.com.br/lever/logo-icon-inverse.svg";
const BRAND_ICON_LIGHT = "https://copy.levermoney.com.br/lever/logo-icon-color.svg";
const BRAND_ICON_H = 160;

// Fundo claro? (luminância aproximada do hex do bg). Decide a versão do logo e
// nada mais — o resto do visual vem dos tokens.
function isLightBg(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return false; // color-mix/rgb desconhecido: assume escuro (comportamento antigo)
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 150;
}

// Link do Google Fonts pra família primária do tema + JetBrains Mono (pills,
// labels). Família desconhecida só falha o link — fallback system-ui assume.
const fontHref = (font) => {
  const fam = String(font || "").split(",")[0].trim().replace(/^['"]|['"]$/g, "") || "Instrument Sans";
  const enc = encodeURIComponent(fam).replace(/%20/g, "+");
  return `https://fonts.googleapis.com/css2?family=${enc}:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap`;
};

// Matemática do progresso ("etapa 02 de 08"). Fica separada porque é a parte
// que erra fácil e o teste roda ela isolada. Com desvio no form, o total NÃO é
// o número de perguntas: é o tamanho do CAMINHO desta pessoa. Contando tudo, o
// ramo de quem não vende anunciava 8 etapas numa jornada de 5.
// LIGAÇÃO EM 1 MINUTO (Leo, 08/12/2026). No horário das SDRs, quem passa no
// perfil vê "alguém do nosso time vai te ligar agora" com 1 minuto de contagem,
// e o WhatsApp vira botão (a aba fica com a contagem). Quem decide se é horário
// é o servidor, na resposta do envio, com a MESMA regra do robô SDR
// (sdr-team.js: seg a qui 8h–22h, sex 8h–17h, feriado é do robô). Fora disso,
// nada muda: WhatsApp automático e o robô atende. Partes puras ficam aqui pro
// teste rodar isoladas.
export const CALL_NOW_JS = `
  var CALL_SECONDS = 60;
  // A mensagem pronta ganha "estou esperando a ligação" ANTES do resumo. O
  // começo ("quero saber mais sobre…") fica igual: é por ele que o robô SDR
  // reconhece a mensagem do formulário (sdr-signals.js, FORM_MSG_RX).
  var CALL_LINE = 'Estou esperando a ligação de vocês.';
  function callPrefill(text) {
    var t = String(text || '');
    if (!t) return '';
    var mark = ' Minha operação:';
    var i = t.indexOf(mark);
    if (i !== -1) return t.slice(0, i) + ' ' + CALL_LINE + t.slice(i);
    return t + ' ' + CALL_LINE;
  }
  // Segundos que faltam até o prazo, pelo relógio: quem volta do WhatsApp vê o
  // tempo certo, por mais que o navegador tenha segurado a aba em segundo plano.
  function callLeft(deadline, nowMs) { return Math.max(0, Math.ceil((deadline - nowMs) / 1000)); }
  function mmss(sec) { var m = Math.floor(sec / 60), r = sec % 60; return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r; }
`;

export const PROGRESS_JS = `
  // Destino projetado de uma tela: a resposta quando existe; quando a pessoa
  // ainda não chegou ali, assume a PRIMEIRA opção (é o caminho principal, e é
  // melhor prometer o provável do que a soma de todos os ramos).
  function projectedTo(si) {
    var idxs = STEPS[si];
    // Esta parte é testada ISOLADA (new Function com um conjunto fixo de nomes),
    // então ela não pode exigir os helpers da página pra funcionar.
    var ex = typeof exitOfTrail === 'function' ? exitOfTrail() : '';
    for (var k = 0; k < idxs.length; k++) {
      var q = QS[idxs[k]];
      if (ex && typeof hiddenQ === 'function' && hiddenQ(q, ex)) continue;
      if (q.type === 'select') {
        var opts = q.options || [];
        var opt = null;
        for (var j = 0; j < opts.length; j++) if (opts[j].value === answers[q.key]) opt = opts[j];
        if (!opt && !(q.key in answers) && opts.length) opt = opts[0];
        if (opt && opt.to) return opt.to;
      }
      if (q.to) return q.to;
    }
    return '';
  }

  // Quantas telas de verdade ainda vêm DEPOIS de si (insight não conta).
  function stepsAhead(si) {
    var n = 0, seen = {}, s = si;
    while (s >= 0 && s < STEPS.length && !seen[s]) {
      seen[s] = 1;
      var to = projectedTo(s);
      if (to === '_end' || to === '_reject') break;
      var ni = (to && stepOfKey[to] != null) ? stepOfKey[to] : (s + 1 < STEPS.length ? s + 1 : -1);
      if (ni < 0) break;
      if (!isInsightStep(ni)) n++;
      s = ni;
    }
    return n;
  }

  // Total do caminho: o que já foi andado + o que ainda vem. Na tela de
  // boas-vindas (cur = -1) é a projeção do começo.
  function realTotal() {
    if (cur < 0) return (STEPS.length && !isInsightStep(0) ? 1 : 0) + stepsAhead(0);
    return realVisited() + stepsAhead(cur);
  }
`;

// Tag do Google Ads da página de conversão. Como o Pixel, é POR PRODUTO
// (product.googleAdsSendTo, "AW-<conta>/<rótulo>"); sem ele, o default do SaaS
// abaixo. A conta "Lever" (565-381-7872) roda a campanha de Pesquisa do Lever
// Price desde 08/12/2026 e a ação "Enviar formulário de lead" conta UMA por
// clique. O config grava o gclid no cookie _gcl_aw (o lead chega direto do
// anúncio); a conversão dispara no submit, nas mesmas regras do Pixel "Lead".
export const GOOGLE_ADS_SEND_TO_BY_SAAS = {
  leverads: "AW-18622446826/9xG_CP2K58cdEOr5769F",
};

const googleAdsHead = (sendTo) => {
  const m = /^(AW-\d+)\/[A-Za-z0-9_-]+$/.exec(String(sendTo || "").trim());
  if (!m) return "";
  return `<!-- Google Ads (não dispara pra equipe — __INTERNAL__) -->
<script>
window.__GADS__ = '${m[0]}';
if (!window.__INTERNAL__) {
  (function () {
    var s = document.createElement('script'); s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=${m[1]}';
    document.head.appendChild(s);
  })();
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', '${m[1]}');
}
</script>
<!-- End Google Ads -->`;
};

export function formPageHtml(form, { embed = false, preview = false, pixelId = "", pain = "", googleAds = "" } = {}) {
  const t = form.theme || {};
  // Defaults no design system Lever Premium: paper claro, ink navy, teal com
  // parcimônia, botão primário NAVY. Sem glow/gradiente. Um tema salvo no
  // builder ainda sobrescreve (a UniqueKids tem o dela).
  // Cores EXATAS dos tokens do cockpit (packages/web/src/tokens.css, Lever
  // Premium): paper frio, ink navy, teal do hue 183. Batem com a plataforma.
  const bg = t.bg || "#f7f8fa";
  const surface = t.surface || "#ffffff";
  const fg = t.fg || "#0c1d2b";
  const accent = t.accent || "#0F766E";
  const accentFg = t.accentFg || "#ffffff";
  // Botão primário do DS: navy (o ink), não o accent. Deriva do fg, mas o tema
  // pode definir `btn`/`btnFg` pra casos especiais.
  const btn = t.btn || fg;
  const btnFg = t.btnFg || "#FFFFFF";
  const font = t.font || "'Instrument Sans', system-ui, -apple-system, sans-serif";
  const radius = t.radius != null ? Number(t.radius) : 12;
  const logoH = Math.min(240, Math.max(12, Number(t.logoHeight) || 40));
  // Logo do form: se o tema define logoUrl próprio, usa-o no tamanho do tema.
  // Caso contrário, o ícone Lever padrão num tamanho fixo (durável, vale pra
  // todo form e imune a saves do builder).
  const brandIcon = isLightBg(bg) ? BRAND_ICON_LIGHT : BRAND_ICON;
  const logo = t.logoUrl
    ? `<img class="logo" src="${escAttr(t.logoUrl)}" alt="">`
    : `<img class="logo" src="${brandIcon}" alt="" style="height:${BRAND_ICON_H}px">`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${String(form.name || "Formulário").replace(/</g, "&lt;")}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="${fontHref(font)}" rel="stylesheet">
${internalHead}
${metaPixelHead(pixelId)}
${googleAdsHead(googleAds)}
<style>
  :root {
    --bg: ${bg}; --surface: ${surface}; --fg: ${fg};
    --accent: ${accent}; --accent-fg: ${accentFg}; --radius: ${radius}px;
    --btn: ${btn}; --btn-fg: ${btnFg};
    --font-display: ${font};
    --font-mono: 'JetBrains Mono', ui-monospace, monospace;
    /* Ink em degraus, batendo com os --fg-* do cockpit (soft/muted/faint). */
    --ink-2: color-mix(in oklab, var(--fg) 72%, var(--surface));
    --ink-3: color-mix(in oklab, var(--fg) 56%, var(--surface));
    --ink-4: color-mix(in oklab, var(--fg) 40%, var(--surface));
    --ink-5: color-mix(in oklab, var(--fg) 28%, var(--surface));
    /* Linhas e superfícies do design system: finas, sem sombra/gradiente. */
    --line: color-mix(in oklab, var(--fg) 12%, var(--surface));
    --line-2: color-mix(in oklab, var(--fg) 24%, var(--surface));
    --raised: var(--surface);
    --accent-soft: color-mix(in oklab, var(--accent) 9%, var(--surface));
    --accent-line: color-mix(in oklab, var(--accent) 38%, var(--surface));
    --btn-hover: color-mix(in oklab, var(--btn) 82%, #ffffff);
    --ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);
    --error: #c0392b;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  /* O embed também usa o fundo do tema: as cores da marca assumem o próprio bg
     (fundo transparente quebraria o contraste em sites claros). */
  html, body { background: var(--bg); }
  body {
    font-family: var(--font-display); color: var(--fg);
    ${embed ? "" : "min-height: 100dvh; display: flex; flex-direction: column;"}
    -webkit-font-smoothing: antialiased; overflow-x: hidden; position: relative;
  }
  button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
  ::selection { background: color-mix(in oklab, var(--accent) 22%, var(--surface)); color: var(--fg); }
  /* Design system: fundo papel liso, sem atmosfera/glow. Mantido vazio pra não
     mexer no HTML/JS que referencia o elemento. */
  .atmos { display: none; }
  .shell {
    flex: 1; display: flex; flex-direction: column; width: 100%; max-width: 580px;
    margin: 0 auto; padding: ${embed ? "28px 24px 40px" : "48px 24px 72px"};
    position: relative; z-index: 1;
  }
  /* 3 colunas: voltar (esq) | logo (centro) | progresso (dir). Mantém a logo
     centralizada mesmo com os controles laterais. */
  .top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; margin-bottom: 28px; min-height: 32px; }
  .top-left { justify-self: start; display: flex; align-items: center; }
  .top-right { justify-self: end; display: flex; align-items: center; }
  .brand { justify-self: center; display: flex; align-items: center; }
  .logo { height: ${logoH}px; width: auto; display: block; object-fit: contain; }
  .brand-name { font-weight: 600; font-size: 15px; letter-spacing: -0.01em; }
  .pill { font-family: var(--font-mono); font-size: 11px; color: var(--ink-4); letter-spacing: .08em; }
  .backbtn { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 11px; letter-spacing: .06em; color: var(--ink-4); padding: 6px 4px; transition: color .12s; }
  .backbtn:hover { color: var(--accent); }
  .progress { display: flex; gap: 6px; margin-bottom: 32px; }
  .progress i { flex: 1; height: 3px; background: var(--line); border-radius: 999px; overflow: hidden; position: relative; }
  .progress i.done { background: var(--accent); }
  .progress i.active::after { content: ''; position: absolute; inset: 0; background: var(--accent); transform-origin: left; animation: barfill 1.4s var(--ease-out) forwards; }
  @keyframes barfill { from { transform: scaleX(0); } to { transform: scaleX(.6); } }
  .eyebrow { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-mono); font-size: 11px; color: var(--accent); letter-spacing: .1em; text-transform: uppercase; margin-bottom: 16px; }
  .eyebrow::before { content: ''; width: 6px; height: 6px; border-radius: 999px; background: var(--accent); }
  h1.q { font-weight: 500; font-size: clamp(26px, 5vw, 38px); line-height: 1.08; letter-spacing: -0.025em; text-wrap: balance; }
  h1.q .req { color: var(--accent); }
  h1.q em, .sub em, .load-title em { font-style: italic; color: var(--accent); font-weight: 400; }
  .sub { font-size: 16px; line-height: 1.6; color: var(--ink-3); margin-top: 12px; text-wrap: pretty; }
  .answer { margin-top: 32px; }
  .opts { display: flex; flex-direction: column; gap: 8px; }
  .opt {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 15px 18px; background: var(--surface); border: 1px solid var(--line);
    border-radius: var(--radius); text-align: left; color: var(--ink-2); font-size: 16px;
    transition: border-color .12s, background-color .12s; -webkit-tap-highlight-color: transparent;
    width: 100%; position: relative;
  }
  .opt:hover { border-color: var(--line-2); }
  .opt.sel { border-color: var(--accent); color: var(--fg); background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent); }
  .opt-left { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; }
  .bullet { width: 18px; height: 18px; border-radius: 999px; border: 1.5px solid var(--line-2); flex-shrink: 0; display: flex; align-items: center; justify-content: center; transition: border-color .12s, background-color .12s; }
  .bullet.sq { border-radius: 5px; }
  .opt.sel .bullet { border-color: var(--accent); background: var(--accent); }
  .opt.sel .bullet::after { content: ''; width: 6px; height: 6px; border-radius: 999px; background: var(--surface); }
  .opt-key { font-family: var(--font-mono); font-size: 11px; color: var(--ink-4); letter-spacing: .06em; }
  input.text, textarea.text {
    width: 100%; padding: 15px 18px; background: var(--surface); border: 1px solid var(--line-2);
    border-radius: var(--radius); color: var(--fg); font: inherit; font-size: 17px;
    outline: none; transition: border-color .12s;
  }
  input.text:focus, textarea.text:focus { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  input.text::placeholder, textarea.text::placeholder { color: var(--ink-4); }
  textarea.text { resize: none; min-height: 110px; line-height: 1.5; }
  .fgroup { display: flex; flex-direction: column; gap: 8px; margin-top: 18px; }
  .fgroup > label { font-family: var(--font-mono); font-size: 11px; color: var(--ink-3); letter-spacing: .08em; text-transform: uppercase; }
  .fgroup > label .req { color: var(--accent); }
  .fhelp { font-size: 12.5px; color: var(--ink-4); line-height: 1.5; }
  .cta-row { margin-top: 32px; display: flex; flex-direction: column; gap: 10px; }
  .cta {
    display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
    padding: 15px 20px; background: var(--btn); color: var(--btn-fg);
    border-radius: var(--radius); font-weight: 600; font-size: 16px; letter-spacing: -.005em;
    transition: background-color .12s; -webkit-tap-highlight-color: transparent;
  }
  .cta:hover:not(:disabled) { background: var(--btn-hover); }
  .cta:disabled { opacity: .4; cursor: not-allowed; }
  .hint { font-size: 13px; color: var(--ink-4); text-align: center; }
  .hint b { font-weight: 600; color: var(--ink-2); }
  .err { margin-top: 12px; font-size: 14px; color: var(--error); min-height: 18px; display: flex; align-items: center; gap: 6px; }
  .fade { animation: fadein .55s var(--ease-out) both; }
  @keyframes fadein { from { opacity: .0001; } to { opacity: 1; } }
  @keyframes slideup { from { opacity: .0001; transform: translateY(16px); } to { opacity: 1; transform: none; } }
  .stagger > * { animation: slideup .5s var(--ease-out) both; }
  .stagger > *:nth-child(1) { animation-delay: .05s; }
  .stagger > *:nth-child(2) { animation-delay: .12s; }
  .stagger > *:nth-child(3) { animation-delay: .19s; }
  .stagger > *:nth-child(4) { animation-delay: .26s; }
  .stagger > *:nth-child(5) { animation-delay: .33s; }
  .stagger > *:nth-child(6) { animation-delay: .40s; }
  .stagger > *:nth-child(7) { animation-delay: .47s; }
  .stagger > *:nth-child(8) { animation-delay: .54s; }
  .load-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; text-align: center; padding: 64px 8px; gap: 28px; }
  .spinner { width: 52px; height: 52px; border-radius: 999px; border: 2px solid var(--line); border-top-color: var(--accent); animation: spin .9s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .load-title { font-weight: 500; font-size: clamp(22px, 4.5vw, 32px); line-height: 1.18; max-width: 460px; text-wrap: balance; letter-spacing: -0.015em; }
  .load-sub { font-size: 14px; color: var(--ink-3); max-width: 400px; line-height: 1.6; }
  .stat { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 24px 32px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); max-width: 400px; }
  .stat-num { font-variant-numeric: tabular-nums; font-weight: 600; font-size: 52px; line-height: 1; color: var(--accent); letter-spacing: -.03em; }
  .stat-lbl { font-size: 14px; color: var(--ink-3); text-align: center; line-height: 1.55; }
  .load-progress { width: 220px; height: 2px; background: var(--line); border-radius: 999px; overflow: hidden; position: relative; }
  .load-progress::after { content: ''; position: absolute; inset: 0; background: var(--accent); transform-origin: left; animation: loadbar var(--load-duration, 2.4s) linear forwards; }
  @keyframes loadbar { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  .done-wrap { display: flex; flex-direction: column; align-items: center; text-align: center; padding-top: 24px; }
  .success-icon {
    width: 72px; height: 72px; border-radius: 999px; background: var(--accent-soft);
    border: 1px solid var(--accent-line); display: flex; align-items: center; justify-content: center;
    margin-bottom: 24px; color: var(--accent);
  }
  /* Tela de NÃO-qualificado: ícone neutro. */
  .success-icon.neg { background: var(--surface); border-color: var(--line); color: var(--ink-3); }
  /* CTA WhatsApp na tela final — "fale com o time". Verde da marca, plano. */
  .wa-cta { display: inline-flex; align-items: center; justify-content: center; gap: 8px; margin-top: 20px; padding: 13px 22px; border-radius: var(--radius); background: #1FA855; color: #ffffff; font-weight: 600; font-size: 15px; text-decoration: none; transition: background-color .12s; }
  .wa-cta:hover { background: #178c46; }
  .wa-cta svg { width: 20px; height: 20px; }
  /* Ligação em 1 minuto: contagem num anel, aviso de número desconhecido e o
     WhatsApp como segunda ação (contorno) até o minuto acabar. */
  .call-wrap { display: flex; flex-direction: column; align-items: center; text-align: center; padding-top: 8px; }
  .call-wrap .eyebrow { margin-bottom: 14px; }
  .ring { position: relative; width: 168px; height: 168px; margin: 28px 0 22px; }
  .ring svg.track { position: absolute; inset: 0; transform: rotate(-90deg); }
  .ring circle { fill: none; stroke-width: 6; }
  .ring .bg { stroke: var(--line); }
  .ring .fg { stroke: var(--accent); stroke-linecap: round; transition: stroke-dashoffset 1s linear; }
  .ring-in { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
  .ring-num { font-variant-numeric: tabular-nums; font-weight: 600; font-size: 44px; line-height: 1; letter-spacing: -.03em; color: var(--fg); }
  .ring-lbl { font-family: var(--font-mono); font-size: 10.5px; letter-spacing: .1em; text-transform: uppercase; color: var(--ink-4); }
  .ring-phone { color: var(--accent); animation: ringshake 1.6s ease-in-out infinite; }
  @keyframes ringshake { 0%,60%,100% { transform: rotate(0); } 10%,30%,50% { transform: rotate(-12deg); } 20%,40% { transform: rotate(12deg); } }
  .ring.over .fg { stroke: var(--line-2); }
  .ring.over .ring-num { font-size: 28px; color: var(--ink-3); }
  .call-tip { display: flex; gap: 10px; align-items: flex-start; text-align: left; max-width: 400px; padding: 14px 16px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); font-size: 14px; line-height: 1.5; color: var(--ink-2); }
  .call-tip svg { flex-shrink: 0; margin-top: 2px; color: var(--accent); }
  .call-sep { width: 100%; max-width: 400px; height: 1px; background: var(--line); margin: 28px 0 4px; }
  .call-wa-lbl { font-size: 14px; color: var(--ink-3); margin-top: 16px; max-width: 400px; line-height: 1.55; }
  .wa-cta.big { width: 100%; max-width: 400px; }
  .wa-cta.ghost { background: transparent; color: #178c46; box-shadow: inset 0 0 0 1.5px #1FA855; margin-top: 12px; }
  .wa-cta.ghost:hover { background: rgba(31,168,85,.08); }
  @media (prefers-reduced-motion: reduce) { .ring-phone { animation: none; } .ring .fg { transition: none; } }
  .hp { position: absolute; left: -9999px; opacity: 0; height: 0; width: 0; pointer-events: none; }
</style>
</head>
<body>
<div class="atmos"></div>
<div class="shell"><div id="root"></div></div>
<input class="hp" id="hp" name="website" tabindex="-1" autocomplete="off">
<script>window.__FORM__ = ${escJson(form)}; window.__EMBED__ = ${embed ? "true" : "false"}; window.__PREVIEW__ = ${preview ? "true" : "false"}; window.__LOGO__ = ${escJson(logo)}; window.__PAIN__ = ${escJson(pain || "")};</script>
<script>
(function () {
  var F = window.__FORM__;
  var QS = F.questions || [];

  // Telas: nova tela quando não tem stack, é insight, ou vem depois de insight.
  // Espelha buildSteps do servidor.
  var STEPS = [];
  QS.forEach(function (q, i) {
    var isInsight = (q.type || 'text') === 'insight';
    var prev = STEPS[STEPS.length - 1];
    var prevIsInsight = prev && (QS[prev[0]].type || 'text') === 'insight';
    if (!prev || isInsight || prevIsInsight || !q.stack) STEPS.push([i]);
    else prev.push(i);
  });
  var stepOfKey = {};
  var QBYKEY = {};
  STEPS.forEach(function (idxs, si) { idxs.forEach(function (qi) { stepOfKey[QS[qi].key] = si; QBYKEY[QS[qi].key] = QS[qi]; }); });
  var isInsightStep = function (si) { return (QS[STEPS[si][0]].type || 'text') === 'insight'; };

  // Pergunta que a SAÍDA lateral não faz (hideOnExit). Espelha hiddenOnExit do
  // servidor, que é quem decide de verdade o caminho do envio.
  function hiddenQ(q, ex) {
    if (!ex || !q || !q.hideOnExit) return false;
    for (var i = 0; i < q.hideOnExit.length; i++) if (q.hideOnExit[i] === ex) return true;
    return false;
  }
  // Perguntas visíveis de uma tela, já descontada a saída que o caminho carrega.
  function visibleOf(si) {
    var ex = exitOfTrail();
    var out = [];
    var idxs = STEPS[si] || [];
    for (var k = 0; k < idxs.length; k++) if (!hiddenQ(QS[idxs[k]], ex)) out.push(QS[idxs[k]]);
    return out;
  }
${PROGRESS_JS}
${CALL_NOW_JS}

  // Telemetria de funil (drop-off por etapa): eventos anônimos por sessão de
  // visita, deduplicados no client (voltar não recontam) e enviados via
  // sendBeacon (sobrevive à aba fechando). Best-effort: nunca afeta o form.
  var SID = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : 's-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  // UTM/click-ids/referrer da URL de entrada: vai junto do submit pra atribuição
  // por origem no cockpit (CAC/CPL por campanha). Só chaves conhecidas.
  var UTM = (function () {
    try {
      var p = new URLSearchParams(location.search);
      var o = {};
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_placement'].forEach(function (k) {
        var v = p.get(k);
        if (v) o[k.slice(4)] = v.slice(0, 200);
      });
      ['fbclid', 'gclid', 'ttclid'].forEach(function (k) {
        var v = p.get(k);
        if (v) o[k] = v.slice(0, 200);
      });
      // Referrer: o site da LeverAds repassa o do FIRST-TOUCH via ?referrer=
      // (cross-domain — document.referrer aqui seria sempre o próprio site).
      // Sem o parâmetro, cai no referrer externo do navegador (orgânico, bio).
      var ref = p.get('referrer')
        || (document.referrer && document.referrer.indexOf(location.origin) !== 0 ? document.referrer : '');
      if (ref) o.referrer = ref.slice(0, 300);
      // INDICAÇÃO: ?ref=<id do cliente> é o link que o cliente encaminha pros
      // lojistas que ele conhece; ?refby=<id do usuário> vem da fila de
      // colheita e diz quem colheu (sem ele, o servidor credita o dono do
      // cliente). O servidor valida os dois: aqui é só transporte.
      ['ref', 'refby'].forEach(function (k) {
        var v = p.get(k);
        if (v) o[k] = v.slice(0, 60);
      });
      return Object.keys(o).length ? o : null;
    } catch (e) { return null; }
  })();
  // Teste A/B da tela de boas-vindas: welcome.variants = [{ id, title,
  // subtitle, button }]. Sorteio uniforme PERSISTENTE por navegador
  // (localStorage): quem volta vê a mesma versão, e a variante vai carimbada
  // nos eventos do funil e no submit (lead.formVariant). Campo ausente na
  // variante herda o da welcome base. Preview do builder mostra a base.
  var VARIANT = '';
  (function () {
    var vs = F.welcome && F.welcome.variants;
    if (!vs || !vs.length || window.__PREVIEW__) return;
    var lsKey = 'fv_' + F.id;
    var saved = null;
    try { saved = localStorage.getItem(lsKey); } catch (e) {}
    var pick = null;
    for (var i = 0; i < vs.length; i++) if (String(vs[i].id) === saved) pick = vs[i];
    if (!pick) {
      pick = vs[Math.floor(Math.random() * vs.length)];
      try { localStorage.setItem(lsKey, String(pick.id)); } catch (e) {}
    }
    VARIANT = String(pick.id);
    F.welcome = Object.assign({}, F.welcome, pick);
  })();

  var trackSent = {};
  function track(event, key) {
    if (window.__PREVIEW__ || window.__INTERNAL__) return; // preview/equipe não poluem o funil
    var mark = event + ':' + (key || '');
    if (trackSent[mark]) return;
    trackSent[mark] = true;
    try {
      // UTM junto: o funil de drop-off segmenta por campanha, não só por variante/dor.
      var body = JSON.stringify({ session: SID, event: event, key: key || '', variant: VARIANT, pain: window.__PAIN__ || '', utm: UTM || undefined });
      var url = '/public/forms/' + encodeURIComponent(F.id) + '/events';
      if (navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
      else fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, keepalive: true });
    } catch (e) {}
  }

  if (window.__INTERNAL__ && !window.__PREVIEW__) {
    try {
      var tag = document.createElement('div');
      tag.textContent = 'modo equipe · sem rastreio';
      tag.style.cssText = 'position:fixed;bottom:10px;right:12px;z-index:99;font:600 10px/1 monospace;letter-spacing:.06em;padding:5px 9px;border-radius:999px;background:rgba(0,0,0,.55);color:#9ff;opacity:.75;pointer-events:none';
      document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(tag); });
      if (document.body) document.body.appendChild(tag);
    } catch (e) {}
  }

  var answers = {};
  var mode = F.welcome ? 'welcome' : (STEPS.length ? 'step' : 'done');
  var trail = mode === 'step' ? [0] : [];
  var cur = mode === 'step' ? 0 : -1;
  var root = document.getElementById('root');
  var insightTimer = null;
  var rejected = false; // caiu numa saída de NÃO-qualificado (branch _reject)
  var exitKey = '';     // saída lateral carregada por uma opção do caminho

  function isBlank(v) { return v == null || (Array.isArray(v) ? v.length === 0 : String(v).trim() === ''); }
  function realVisited() {
    var n = 0;
    for (var i = 0; i < trail.length; i++) if (!isInsightStep(trail[i])) n++;
    return n;
  }

  // Destino da tela: primeiro 'to' definido entre as perguntas (opção do select
  // respondido, senão o 'to' da pergunta). '' = sem destino explícito.
  function toOf(si) {
    var qs = visibleOf(si);
    for (var k = 0; k < qs.length; k++) {
      var q = qs[k];
      if (q.type === 'select') {
        var a = answers[q.key];
        for (var j = 0; j < (q.options || []).length; j++) {
          if (q.options[j].value === a && q.options[j].to) return q.options[j].to;
        }
      }
      if (q.to) return q.to;
    }
    return '';
  }

  // Saída lateral do caminho: a última marcada pelas opções respondidas. Vale a
  // pena calcular do zero (e não acumular numa variável) porque a pessoa pode
  // voltar e trocar a resposta — acumulado, "ainda não vendo" ficaria grudado.
  function exitOfTrail() {
    var out = '';
    for (var i = 0; i < trail.length; i++) {
      var idxs = STEPS[trail[i]] || [];
      for (var k = 0; k < idxs.length; k++) {
        var q = QS[idxs[k]];
        if (q.type !== 'select') continue;
        for (var j = 0; j < (q.options || []).length; j++) {
          if (q.options[j].value === answers[q.key] && q.options[j].exit) out = q.options[j].exit;
        }
      }
    }
    return out;
  }

  // Próxima tela a partir de si. -1 = fim do form (terminal _end/_reject ou
  // acabaram as telas). Sem destino, vai pra próxima tela.
  function nextStep(si) {
    var to = toOf(si);
    if (to === '_end' || to === '_reject') return -1;
    var ni = (to && stepOfKey[to] != null) ? stepOfKey[to] : (si + 1 < STEPS.length ? si + 1 : -1);
    // Tela cujas perguntas todas somem nesta saída não tem o que mostrar.
    var guard = 0;
    while (ni >= 0 && !visibleOf(ni).length && guard++ < STEPS.length) {
      var t2 = toOf(ni);
      if (t2 === '_end' || t2 === '_reject') return -1;
      ni = (t2 && stepOfKey[t2] != null) ? stepOfKey[t2] : (ni + 1 < STEPS.length ? ni + 1 : -1);
    }
    return ni;
  }

  function validateQ(q, v) {
    if (q.required && isBlank(v)) return 'Essa pergunta é obrigatória';
    if (isBlank(v)) return '';
    if (q.key === F.nameKey) {
      var nm = String(v).trim();
      if (nm.replace(/[^\\p{L}]/gu, '').length !== nm.length) return 'Use só letras, sem espaços ou símbolos';
      if (nm.length < 3) return 'Digite pelo menos 3 letras';
      if (nm.length > 15) return 'No máximo 15 letras';
      if (/^(.)\\1*$/u.test(nm)) return 'Digite um nome de verdade';
      return '';
    }
    if (q.key === F.companyKey && String(v).trim().length > 24) return 'No máximo 24 caracteres';
    if (q.type === 'phone' && String(v).replace(/[^0-9]/g, '').length !== 11) return 'Digite os 11 dígitos: DDD + celular';
    if (q.type === 'email' && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(String(v).trim())) return 'Digite um e-mail válido';
    if (q.type === 'number' && !isFinite(Number(v))) return 'Digite um número';
    return '';
  }

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // *palavra* vira <em> (itálico na cor da marca) — depois do escape, seguro.
  function fmt(s) { return esc(s).replace(/\\*([^*]+)\\*/g, '<em>$1</em>'); }
  function pad(n) { return String(n).padStart(2, '0'); }
  // Telefone livre -> dígitos do wa.me. Número local BR (<=11 díg, com DDD) ganha o DDI 55.
  function waDigits(p) { if (!p) return ''; var d = String(p).replace(/\\D/g, ''); if (!d) return ''; if (d.length <= 11) d = '55' + d; return d; }
  // Rótulo legível de uma resposta: opção de select vira o texto que a pessoa viu;
  // texto/número ficam como estão; multiselect junta com vírgula.
  function answerLabel(q, val) {
    if (val == null || val === '') return '';
    if ((q.type === 'select' || q.type === 'multiselect') && q.options) {
      return [].concat(val).map(function (v) {
        var hit = q.options.filter(function (o) { return o.value === v; })[0];
        return hit ? hit.label : v;
      }).join(', ');
    }
    return String(val);
  }
  // Interpola {{chave}} na mensagem do WhatsApp com o que o lead respondeu. SEM
  // regex de propósito: este arquivo é template literal e o escape do \\ atrapalha.
  function interpWa(tpl) {
    var out = String(tpl || '');
    (F.questions || []).forEach(function (q) {
      var token = '{{' + q.key + '}}';
      if (out.indexOf(token) !== -1) out = out.split(token).join(answerLabel(q, answers[q.key]));
    });
    return out;
  }

  function topBar(showBack, showPill) {
    var top = el('div', 'top');
    // Esquerda: botão voltar (quando há pra onde voltar).
    var left = el('div', 'top-left');
    if (showBack && trail.length > 1) {
      var back = el('button', 'backbtn', '← voltar');
      back.onclick = goBack;
      left.appendChild(back);
    }
    // Centro: a logo (ícone da marca) — sempre centralizada.
    var brand = el('div', 'brand', window.__LOGO__ || '<span class="brand-name">' + esc(F.name) + '</span>');
    // Direita: progresso (NN / NN).
    var right = el('div', 'top-right');
    if (showPill) right.appendChild(el('span', 'pill', pad(realVisited()) + ' / ' + pad(realTotal())));
    top.appendChild(left);
    top.appendChild(brand);
    top.appendChild(right);
    return top;
  }

  function progressBars() {
    var wrap = el('div', 'progress');
    wrap.setAttribute('aria-hidden', 'true');
    var r = realVisited();
    var total = realTotal();
    for (var i = 0; i < total; i++) {
      wrap.appendChild(el('i', i < r - 1 ? 'done' : i === r - 1 ? 'active' : ''));
    }
    return wrap;
  }

  function render() {
    if (insightTimer) { clearTimeout(insightTimer); insightTimer = null; }
    if (mode === 'step') track('step', QS[STEPS[cur][0]].key);
    root.innerHTML = '';
    if (mode === 'welcome') renderWelcome();
    else if (mode === 'step') (isInsightStep(cur) ? renderInsight : renderStep)();
    else renderDone();
    if (window.__EMBED__) postHeight();
  }

  function renderWelcome() {
    var w = F.welcome;
    var s = el('div', 'fade');
    s.appendChild(topBar(false, false));
    s.appendChild(el('div', 'eyebrow', esc(F.name)));
    s.appendChild(el('h1', 'q', fmt(w.title || F.name)));
    if (w.subtitle) s.appendChild(el('div', 'sub', fmt(w.subtitle)));
    var row = el('div', 'cta-row stagger');
    var b = el('button', 'cta', esc(w.button || 'Começar') + ' →');
    b.onclick = start;
    row.appendChild(b);
    // Custo percebido baixinho: relógio + "~30 segundos" vende melhor que a
    // promessa de minutos (e o "pressione Enter" só fazia sentido em desktop).
    var clock = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="vertical-align:-1px;margin-right:5px"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
    var etapas = realTotal();
    row.appendChild(el('p', 'hint', clock + 'leva <b>~30 segundos</b> · ' + etapas + (etapas === 1 ? ' etapa rápida' : ' etapas rápidas')));
    s.appendChild(row);
    root.appendChild(s);
  }

  function start() { track('start'); mode = 'step'; cur = 0; trail = [0]; render(); }

  // Tela de insight: copy persuasiva + stat + barra com duração, auto-avança.
  function renderInsight() {
    var q = QS[STEPS[cur][0]];
    var dur = Number(q.durationMs) > 0 ? Number(q.durationMs) : 2400;
    var s = el('div', 'fade');
    s.appendChild(topBar(false, false));
    var wrap = el('div', 'load-wrap');
    wrap.appendChild(el('div', 'spinner'));
    wrap.appendChild(el('h2', 'load-title', fmt(q.label)));
    if (q.stat) {
      var st = el('div', 'stat');
      st.appendChild(el('span', 'stat-num', esc(q.stat)));
      if (q.statLabel) st.appendChild(el('span', 'stat-lbl', esc(q.statLabel)));
      wrap.appendChild(st);
    }
    if (q.help) wrap.appendChild(el('p', 'load-sub', fmt(q.help)));
    var bar = el('div', 'load-progress');
    bar.style.setProperty('--load-duration', dur + 'ms');
    wrap.appendChild(bar);
    s.appendChild(wrap);
    root.appendChild(s);
    insightTimer = setTimeout(function () { jumpFrom(cur); }, dur);
  }

  // Campo de uma pergunta (telas com 1 ou várias). 'single' = tela de pergunta
  // única: select avança sozinho ao escolher.
  function makeField(q, single, errBox) {
    if (q.type === 'select' || q.type === 'multiselect') {
      var multi = q.type === 'multiselect';
      var sel = answers[q.key] != null ? answers[q.key] : (multi ? [] : '');
      var opts = el('div', 'opts' + (single ? ' stagger' : ''));
      (q.options || []).forEach(function (o, i) {
        var letter = String.fromCharCode(65 + i);
        var b = el('button', 'opt',
          '<span class="opt-left"><span class="bullet' + (multi ? ' sq' : '') + '"></span><span>' + esc(o.label || o.value) + '</span></span>' +
          (single ? '<span class="opt-key">' + letter + '</span>' : ''));
        b.type = 'button';
        var isSel = multi ? sel.indexOf(o.value) >= 0 : sel === o.value;
        if (isSel) b.classList.add('sel');
        b.onclick = function () {
          errBox.textContent = '';
          if (multi) {
            var arr = (answers[q.key] || []).slice();
            var at = arr.indexOf(o.value);
            if (at >= 0) arr.splice(at, 1); else arr.push(o.value);
            answers[q.key] = arr;
            b.classList.toggle('sel');
          } else {
            answers[q.key] = o.value;
            var all = opts.querySelectorAll('.opt');
            for (var k = 0; k < all.length; k++) all[k].classList.remove('sel');
            b.classList.add('sel');
            if (single) setTimeout(advance, 260);
          }
        };
        opts.appendChild(b);
      });
      return opts;
    }
    var isName = q.key === F.nameKey;   // campo mapeado como nome: regra de nome
    var isCompany = q.key === F.companyKey; // empresa: nome fantasia, 24 no máx.
    var isPhone = q.type === 'phone';    // WhatsApp: só dígitos, 11 no total
    var input;
    if (q.type === 'textarea') {
      input = el('textarea', 'text');
      input.rows = single ? 4 : 3;
    } else {
      input = el('input', 'text');
      input.type = q.type === 'number' ? 'number' : q.type === 'email' ? 'email' : isPhone ? 'tel' : 'text';
      if (isPhone) { input.inputMode = 'numeric'; input.maxLength = 11; }
      if (isName) input.maxLength = 15;
      if (isCompany) input.maxLength = 24;
    }
    input.dataset.qkey = q.key;
    input.placeholder = q.placeholder || (isPhone ? 'DDD + número (11 dígitos)' : isName ? 'Seu primeiro nome' : 'Digite sua resposta…');
    input.value = answers[q.key] != null ? answers[q.key] : '';
    input.oninput = function () {
      var v = input.value;
      // Filtra ao digitar/colar: nome só letras (sem espaço, no máx. 15);
      // WhatsApp só dígitos (no máx. 11); empresa corta em 24 (aceita número,
      // espaço e símbolo). Reposiciona o valor limpo.
      if (isName) v = v.replace(/[^\\p{L}]/gu, '').slice(0, 15);
      else if (isPhone) v = v.replace(/[^0-9]/g, '').slice(0, 11);
      else if (isCompany) v = v.slice(0, 24);
      if (v !== input.value) input.value = v;
      answers[q.key] = input.value;
      errBox.textContent = '';
    };
    return input;
  }

  function renderStep() {
    var qs = visibleOf(cur);
    // Tela sem nenhuma pergunta nesta saída não tem o que desenhar: segue em
    // frente (nextStep já pula essas telas; isto é o cinto de segurança).
    if (!qs.length) return jumpFrom(cur);
    var first = qs[0];
    var single = qs.length === 1;
    var s = el('div', 'fade');
    s.appendChild(topBar(true, true));
    s.appendChild(progressBars());
    s.appendChild(el('div', 'eyebrow', 'Etapa ' + pad(realVisited()) + ' de ' + pad(realTotal())));
    s.appendChild(el('h1', 'q', fmt(first.label) + (single && first.required ? ' <span class="req">*</span>' : '')));
    if (first.help) s.appendChild(el('div', 'sub', fmt(first.help)));

    var errBox = el('div', 'err');
    errBox.id = 'err';
    var box = el('div', 'answer');

    if (single) {
      box.appendChild(makeField(first, true, errBox));
    } else {
      // Tela com várias perguntas: 1ª pergunta logo abaixo do título; as demais
      // como grupos com label mono (padrão da tela de contato do funil Lever).
      box.appendChild(makeField(first, false, errBox));
      qs.slice(1).forEach(function (q) {
        var g = el('div', 'fgroup');
        // fmt e não esc: a pergunta empilhada usa a mesma ênfase *palavra* das
        // outras (a do nome da empresa aparecia com os asteriscos crus no ar).
        g.appendChild(el('label', null, fmt(q.label) + (q.required ? ' <span class="req">*</span>' : '')));
        g.appendChild(makeField(q, false, errBox));
        if (q.help) g.appendChild(el('div', 'fhelp', fmt(q.help)));
        box.appendChild(g);
      });
    }

    var onlySelect = single && (first.type === 'select');
    if (!onlySelect) {
      var row = el('div', 'cta-row');
      var ok = el('button', 'cta', (nextStep(cur) === -1 ? (F.submitLabel || 'Enviar') : single && first.type === 'multiselect' ? 'Continuar' : 'OK') + ' →');
      ok.onclick = advance;
      row.appendChild(ok);
      var hint = single
        ? (first.type === 'multiselect' ? 'escolha quantas quiser e confirme'
          : first.type === 'textarea' ? '<b>Shift ⇧ + Enter ↵</b> quebra linha' : 'pressione <b>Enter ↵</b>')
        : 'pressione <b>Enter ↵</b> pra continuar';
      row.appendChild(el('p', 'hint', hint));
      box.appendChild(row);
    }

    s.appendChild(box);
    s.appendChild(errBox);
    root.appendChild(s);
    var inp = root.querySelector('input.text, textarea.text');
    if (inp) setTimeout(function () { inp.focus(); }, 80);
  }

  function advance() {
    var qs = visibleOf(cur);
    var errBox = document.getElementById('err');
    for (var i = 0; i < qs.length; i++) {
      var err = validateQ(qs[i], answers[qs[i].key]);
      if (err) {
        if (errBox) errBox.textContent = '⚠ ' + (qs.length > 1 ? qs[i].label + ': ' : '') + err;
        return;
      }
    }
    jumpFrom(cur);
  }

  function jumpFrom(si) {
    var ni = nextStep(si);
    if (ni === -1) { rejected = (toOf(si) === '_reject'); exitKey = exitOfTrail(); return submit(); }
    cur = ni;
    trail.push(ni);
    render();
  }

  function goBack() {
    if (trail.length <= 1) return;
    trail.pop();
    // Voltar pula telas de insight (replay de loading não ajuda ninguém).
    while (trail.length > 1 && isInsightStep(trail[trail.length - 1])) trail.pop();
    cur = trail[trail.length - 1];
    render();
  }

  function readCookie(name) {
    var prefix = name + '=';
    var parts = document.cookie.split(';');
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i].trim();
      if (t.indexOf(prefix) === 0) return decodeURIComponent(t.slice(prefix.length));
    }
    return null;
  }

  function submit() {
    var btns = root.querySelectorAll('.cta');
    for (var i = 0; i < btns.length; i++) { btns[i].disabled = true; btns[i].textContent = 'Enviando…'; }
    // event_id compartilhado entre o Pixel (client) e o CAPI (server) pra a Meta
    // deduplicar a conversão (event_name + event_id, janela de 48h).
    var eventId = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'lead-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    // Pixel "Lead" dispara JÁ AQUI (antes do POST) com o eventID — assim o ping
    // acontece mesmo se a aba fechar antes da rede responder. No-op sem pixel.
    // NÃO dispara pra desqualificado (espelha o skip do CAPI no servidor).
    // Saída lateral também NÃO dispara: contar como conversão ensina a Meta a
    // buscar mais gente fora do perfil (o problema que a pergunta veio resolver).
    if (!rejected && !exitKey) {
      try { if (window.fbq) window.fbq('track', 'Lead', { content_name: F.name || '' }, { eventID: eventId }); } catch (e) {}
      // Conversão do Google Ads (no-op sem a tag): mesmo momento e mesma regra.
      try { if (window.gtag && window.__GADS__) window.gtag('event', 'conversion', { send_to: window.__GADS__, value: 1.0, currency: 'BRL', transaction_id: eventId }); } catch (e) {}
    }
    // Resposta de pergunta que esta saída NÃO faz fica fora do envio: quem volta
    // uma tela e troca a resposta deixaria para trás o dado do outro caminho.
    var enviadas = {};
    for (var k in answers) {
      if (!Object.prototype.hasOwnProperty.call(answers, k)) continue;
      if (hiddenQ(QBYKEY[k], exitKey)) continue;
      enviadas[k] = answers[k];
    }
    var payload = {
      answers: enviadas,
      _hp: document.getElementById('hp').value || '',
      // Atribuição p/ o CAPI server-side casar com o Pixel e com o clique do anúncio.
      eventId: eventId,
      fbp: readCookie('_fbp'),
      fbc: readCookie('_fbc'),
      sourceUrl: location.href,
      utm: UTM,
      variant: VARIANT || undefined,
      pain: window.__PAIN__ || undefined,
      internal: window.__INTERNAL__ || undefined,
    };
    fetch('/public/forms/' + encodeURIComponent(F.id) + '/submissions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (!r.ok) throw new Error((b && b.error) || ('Erro ' + r.status));
        return b || {};
      });
    }).then(function (b) {
      track('submit');
      // Ligação em 1 minuto: o servidor diz se é horário das SDRs (b.callNow).
      // Só na tela positiva e com WhatsApp pra oferecer como segunda ação.
      var tk = (!rejected && !exitKey && F.thanks) || null;
      var waNum = tk ? waDigits(tk.whatsapp) : '';
      callNow = !!(b.callNow && tk && waNum);
      if (callNow) callDeadline = Date.now() + CALL_SECONDS * 1000;
      mode = 'done'; cur = -1; render();
      if (callNow) return; // a pessoa fica na contagem; o WhatsApp é botão
      // Encaminhamento só na tela positiva (desqualificado não vai). O WhatsApp
      // com o resumo do lead tem prioridade sobre o redirect de URL.
      var waText = waNum && tk.whatsappPrefill ? interpWa(tk.whatsappPrefill) : '';
      if (waText && tk.whatsappAuto) {
        setTimeout(function () { window.top.location.href = 'https://wa.me/' + waNum + '?text=' + encodeURIComponent(waText); }, 1200);
      } else if (tk && tk.redirectUrl) {
        setTimeout(function () { window.top.location.href = tk.redirectUrl; }, 1600);
      }
    }).catch(function (e) {
      for (var i = 0; i < btns.length; i++) { btns[i].disabled = false; btns[i].textContent = (F.submitLabel || 'Enviar') + ' →'; }
      var errBox = document.getElementById('err');
      if (errBox) errBox.textContent = '⚠ ' + (e.message || 'Falha ao enviar. Tente de novo.');
    });
  }

  // ===== Ligação em 1 minuto (helpers puros em CALL_NOW_JS) =====
  var callNow = false;
  var callDeadline = 0;
  var callTick = null;
  var WA_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.05h-.01a8.2 8.2 0 0 1-4.18-1.15l-.3-.18-3.11.82.83-3.04-.2-.31a8.18 8.18 0 0 1-1.26-4.36c0-4.54 3.7-8.23 8.24-8.23 2.2 0 4.27.86 5.82 2.42a8.19 8.19 0 0 1 2.41 5.82c0 4.54-3.69 8.23-8.21 8.23zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.16.25-.64.81-.79.98-.14.16-.29.18-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.5.11-.11.25-.29.37-.43.13-.14.17-.25.25-.41.08-.16.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.4-.42-.56-.43-.14-.01-.31-.01-.47-.01-.16 0-.43.06-.65.31-.22.25-.86.84-.86 2.05 0 1.21.88 2.38 1 2.54.12.16 1.73 2.64 4.2 3.7.59.25 1.04.4 1.4.52.59.19 1.12.16 1.54.1.47-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.11-.22-.17-.47-.29z"/></svg>';
  var PHONE_ICON = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  function renderCallNow() {
    var t = F.thanks || {};
    var waNum = waDigits(t.whatsapp);
    var waText = callPrefill(interpWa(t.whatsappPrefill));
    var nome = String(answers[F.nameKey || 'nome'] || '').trim().split(' ')[0];
    var left = callLeft(callDeadline, Date.now());
    var over = left <= 0;
    var s = el('div', 'fade');
    s.appendChild(topBar(false, false));
    var wrap = el('div', 'call-wrap');
    wrap.appendChild(el('div', 'eyebrow', 'Perfil aprovado'));
    wrap.appendChild(el('h1', 'q', over
      ? fmt((nome ? nome + ', já' : 'Já') + ' já a gente *te liga*.')
      : fmt((nome ? nome + ', alguém' : 'Alguém') + ' do nosso time vai te *ligar agora*.')));
    var C = 2 * Math.PI * 76;
    var ring = el('div', over ? 'ring over' : 'ring',
      '<svg class="track" width="168" height="168" viewBox="0 0 168 168" aria-hidden="true"><circle class="bg" cx="84" cy="84" r="76"/>'
      + '<circle class="fg" cx="84" cy="84" r="76" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + (C * (1 - left / CALL_SECONDS)).toFixed(1) + '"/></svg>'
      + '<div class="ring-in"><span class="ring-phone">' + PHONE_ICON + '</span>'
      + '<span class="ring-num">' + (over ? 'Na fila' : mmss(left)) + '</span>'
      + '<span class="ring-lbl">' + (over ? 'você é o próximo' : 'ligando em') + '</span></div>');
    wrap.appendChild(ring);
    wrap.appendChild(el('div', 'call-tip',
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>'
      + '<span>' + (over
        ? 'Nosso time está terminando outra ligação e você é o próximo. Deixe o celular por perto.'
        : 'Deixe o celular por perto e <b>atenda mesmo se o número for desconhecido</b>. É a gente.') + '</span>'));
    if (!over) wrap.appendChild(el('div', 'call-sep'));
    wrap.appendChild(el('div', 'call-wa-lbl', over
      ? 'Se preferir, chama a gente no WhatsApp. A mensagem já vai pronta com o resumo do seu perfil.'
      : 'Enquanto isso, manda um oi no WhatsApp. A mensagem já vai pronta com o resumo do seu perfil.'));
    var wa = el('a', over ? 'wa-cta big' : 'wa-cta ghost big', WA_ICON + (over ? ' Chamar no WhatsApp' : ' Mandar oi no WhatsApp'));
    wa.href = 'https://wa.me/' + waNum + (waText ? '?text=' + encodeURIComponent(waText) : '');
    wa.target = '_blank';
    wa.rel = 'noopener noreferrer';
    wrap.appendChild(wa);
    s.appendChild(wrap);
    root.appendChild(s);
    // A cada segundo muda só o número e o anel: redesenhar a tela repetiria a
    // animação de entrada e a tela piscaria. Ela só é refeita ao zerar.
    clearTimeout(callTick);
    if (over) return;
    var numEl = ring.querySelector('.ring-num');
    var fgEl = ring.querySelector('.fg');
    function tick() {
      if (mode !== 'done' || !callNow || !numEl.isConnected) return;
      var l = callLeft(callDeadline, Date.now());
      if (l <= 0) { render(); return; }
      numEl.textContent = mmss(l);
      fgEl.setAttribute('stroke-dashoffset', (C * (1 - l / CALL_SECONDS)).toFixed(1));
      if (window.__EMBED__) postHeight();
      callTick = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    }
    callTick = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
  }

  function renderDone() {
    if (callNow && !rejected && !exitKey) { renderCallNow(); return; }
    // Desqualificado: usa a tela reject (copy de descarte, ícone neutro, sem
    // redirect). Caso contrário, a tela thanks positiva de sempre.
    var saida = exitKey && F.exits ? F.exits[exitKey] : null;
    var t = (saida || (rejected ? F.reject : F.thanks)) || {};
    var s = el('div', 'fade');
    s.appendChild(topBar(false, false));
    var wrap = el('div', 'done-wrap');
    // Check verde no sucesso; traço neutro no descarte.
    var icon = (rejected || exitKey)
      ? '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg>'
      : '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';
    wrap.appendChild(el('div', rejected ? 'success-icon neg' : 'success-icon', icon));
    var defTitle = (rejected || exitKey) ? 'Obrigado pelo seu interesse!' : 'Recebido! Obrigado.';
    wrap.appendChild(el('h1', 'q', fmt(t.title || defTitle)));
    if (t.subtitle) wrap.appendChild(el('div', 'sub', fmt(t.subtitle)));
    // CTA WhatsApp opcional: "fale com o time agora". Mostra quando o form tem número.
    var waNum = waDigits(t.whatsapp);
    if (waNum) {
      // Mensagem que o LEAD manda pro time (resumo da operação dele), pré-preenchida
      // no wa.me. Sem template configurado, mantém o botão "falar com o time" antigo.
      var waText = (!rejected && !exitKey && t.whatsappPrefill) ? interpWa(t.whatsappPrefill) : '';
      var waMsg = t.whatsappMsg || (waText
        ? 'Toque pra falar com o nosso time no WhatsApp, já com o resumo do seu perfil.'
        : 'Caso tenha ficado com alguma dúvida, você pode falar com nosso time agora.');
      wrap.appendChild(el('div', 'sub', fmt(waMsg)));
      var wa = el('a', 'wa-cta',
        '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.05h-.01a8.2 8.2 0 0 1-4.18-1.15l-.3-.18-3.11.82.83-3.04-.2-.31a8.18 8.18 0 0 1-1.26-4.36c0-4.54 3.7-8.23 8.24-8.23 2.2 0 4.27.86 5.82 2.42a8.19 8.19 0 0 1 2.41 5.82c0 4.54-3.69 8.23-8.21 8.23zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.16.25-.64.81-.79.98-.14.16-.29.18-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.5.11-.11.25-.29.37-.43.13-.14.17-.25.25-.41.08-.16.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.4-.42-.56-.43-.14-.01-.31-.01-.47-.01-.16 0-.43.06-.65.31-.22.25-.86.84-.86 2.05 0 1.21.88 2.38 1 2.54.12.16 1.73 2.64 4.2 3.7.59.25 1.04.4 1.4.52.59.19 1.12.16 1.54.1.47-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.11-.22-.17-.47-.29z"/></svg>'
        + (waText ? ' Continuar no WhatsApp' : ' Falar no WhatsApp'));
      wa.href = 'https://wa.me/' + waNum + (waText ? '?text=' + encodeURIComponent(waText) : '');
      wa.target = '_blank';
      wa.rel = 'noopener noreferrer';
      wrap.appendChild(wa);
    }
    if (!rejected && !exitKey && t.redirectUrl) wrap.appendChild(el('div', 'sub', 'Redirecionando…'));
    s.appendChild(wrap);
    root.appendChild(s);
  }

  document.addEventListener('keydown', function (e) {
    if (mode === 'welcome' && e.key === 'Enter') { e.preventDefault(); start(); return; }
    if (mode !== 'step' || isInsightStep(cur)) return;
    var qs = visibleOf(cur);
    var first = qs[0];
    var single = qs.length === 1;
    if (e.key === 'Enter') {
      if (e.target && e.target.tagName === 'TEXTAREA' && e.shiftKey) return;
      e.preventDefault();
      advance();
    } else if (single && (first.type === 'select' || first.type === 'multiselect') && /^[a-zA-Z]$/.test(e.key)) {
      var i = e.key.toUpperCase().charCodeAt(0) - 65;
      var opts = root.querySelectorAll('.opt');
      if (opts[i]) opts[i].click();
    }
  });

  function postHeight() {
    var h = document.documentElement.scrollHeight;
    window.parent.postMessage({ type: 'cockpit-form-height', id: F.id, height: h }, '*');
  }
  if (window.__EMBED__) {
    new ResizeObserver(postHeight).observe(document.body);
    window.addEventListener('load', postHeight);
  }

  track('view');
  render();
})();
</script>
</body>
</html>`;
}

// Script de embed: <script src="https://host/embed.js"></script> +
// <div data-cockpit-form="fo_x"></div>. Iframe com altura automática via postMessage.
export const EMBED_JS = `(function () {
  var script = document.currentScript;
  var base = new URL(script.src).origin;
  function mount(node) {
    var id = node.getAttribute('data-cockpit-form');
    if (!id || node.__mounted) return;
    node.__mounted = true;
    var iframe = document.createElement('iframe');
    iframe.src = base + '/f/' + encodeURIComponent(id) + '?embed=1';
    iframe.style.width = '100%';
    iframe.style.border = '0';
    iframe.style.minHeight = '420px';
    iframe.setAttribute('title', 'Formulário');
    iframe.setAttribute('loading', 'lazy');
    node.appendChild(iframe);
    window.addEventListener('message', function (e) {
      var d = e.data || {};
      if (d.type === 'cockpit-form-height' && d.id === id) iframe.style.height = d.height + 'px';
    });
  }
  function scan() {
    var nodes = document.querySelectorAll('[data-cockpit-form]');
    for (var i = 0; i < nodes.length; i++) mount(nodes[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  else scan();
})();`;
