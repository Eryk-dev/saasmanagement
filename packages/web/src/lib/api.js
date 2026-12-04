// Thin API client for the cockpit web app. In dev, VITE_API_BASE is empty and
// Vite proxies /api -> the Fastify server. For a remote build, set VITE_API_BASE.
//
// Auth (lib/identity.js): o JWT da identidade central vai em
// `Authorization: Bearer`; o token de sessão antigo e a key, em `x-api-key`.
// VITE_API_KEY é o fallback de build (conveniência de dev local).

import { beginPageRequest } from "./navigation-loading.js";
import { authHeaders, clearCredentials, currentToken, freshToken, hasIdentitySession, refreshIdentity, setLegacyToken } from "./identity.js";

const BASE = import.meta.env.VITE_API_BASE || "";

export const getKey = currentToken;
export const setKey = setLegacyToken;

// Sessão perdida no meio do uso (o hook da API responde 401 "Unauthorized"):
// apaga as credenciais e avisa o app, que volta ao login. No boot não há
// ouvinte e o 401 cai na tela de login do main.jsx.
async function sessionLost() {
  await clearCredentials();
  try { window.dispatchEvent(new Event("cockpit:session-lost")); } catch { /* fora do browser */ }
}

// Nossa API não responde 5xx de propósito (o proxy engoliria o corpo, ver
// http-status.js), então 5xx aqui é sempre infraestrutura: proxy, container
// reiniciando ou bug não tratado.
function proxyMessage(status) {
  if (status === 413) return "arquivo grande demais pro servidor (limite 512 MB) — comprima o vídeo e tente de novo";
  if (status === 502 || status === 503 || status === 504) return "o servidor não respondeu (deploy rodando ou container reiniciando) — espere uns segundos e tente de novo";
  return `HTTP ${status} (resposta do proxy, não da API)`;
}

async function req(method, path, body, retried = false) {
  const finish = beginPageRequest(method);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...authHeaders(await freshToken()) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // Erro nosso vem em JSON com `error`. Quando não vem, quem respondeu foi o
      // proxy com uma página HTML inteira — despejar isso na tela (já aconteceu)
      // esconde o problema em vez de mostrar.
      let msg = "";
      try {
        const body = JSON.parse(text);
        msg = body.error || "";
        // `detail` é o motivo que o serviço externo deu (ex.: o que o Mercado Pago
        // respondeu). Sem ele a tela dizia só "MP recusou a criação do link" e
        // ninguém sabia o que consertar.
        if (msg && body.detail) msg += ` · ${String(body.detail).slice(0, 220)}`;
      } catch { /* HTML do proxy */ }
      // 401 do hook de auth ("Unauthorized"), não de uma regra da rota (ex.:
      // senha atual errada): com sessão da identidade, renova e tenta uma vez;
      // sem ela, ou se ainda falhar, a sessão acabou.
      if (res.status === 401 && msg === "Unauthorized" && path !== "/api/auth/login") {
        if (!retried && hasIdentitySession() && await refreshIdentity()) return req(method, path, body, true);
        await sessionLost();
      }
      const err = new Error(msg || proxyMessage(res.status));
      err.status = res.status;
      err.path = path;
      // Corpo inteiro pra quem precisa de mais que a mensagem (ex.: o blog devolve
      // a lista do lint junto com a 422).
      try { err.body = JSON.parse(text); } catch { err.body = null; }
      throw err;
    }
    return res.status === 204 ? null : await res.json();
  } finally {
    finish();
  }
}

// POST multipart (vídeo/áudio/imagem) via XHR — não é preciosismo: fetch não
// expõe progresso de upload, e mandar 150 MB com o botão travado e nenhum sinal
// na tela é indistinguível de travado. `onProgress` recebe 0..1.
async function upload(path, formData, onProgress) {
  const headers = authHeaders(await freshToken());
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${BASE}${path}`);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    if (onProgress) {
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    }
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* veio do proxy, não da API */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (body) return resolve(body);
        return reject(new Error("resposta inesperada do servidor (não veio JSON)"));
      }
      const err = new Error(body?.error || proxyMessage(xhr.status));
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => reject(new Error("a conexão caiu durante o upload — tente de novo"));
    xhr.onabort = () => reject(new Error("upload cancelado"));
    xhr.send(formData);
  });
}

// Foto de perfil: o servidor guarda o caminho relativo (/public/users/:id?v=…);
// com VITE_API_BASE apontando pra outra origem, a <img> precisa do prefixo.
export function assetUrl(path) {
  if (!path) return "";
  return /^(https?:|data:|blob:)/.test(path) ? path : `${BASE}${path}`;
}

// URL do stream de mudanças (SSE). EventSource não manda headers — a key/token
// vai em ?key= (o servidor só aceita query key nessa rota).
export function eventsUrl() {
  return `${BASE}/api/events?key=${encodeURIComponent(currentToken())}`;
}

// Prints dos guias: a rota exige sessão (a tag <img> não manda o header), então
// baixa uma vez com a credencial e guarda a URL de blob por id durante a sessão.
const guideAssetUrls = new Map();

export const api = {
  integrationFormQuestions: (kind) => req("GET", `/api/integration-forms/questions?kind=${encodeURIComponent(kind)}`),
  bootstrap: () => req("GET", "/api/bootstrap"),
  // Orgs do produto LeverAds pro select de vínculo do sync de acesso
  // (424 quando a credencial LEVERADS_* não está configurada na API).
  leveradsOrgs: () => req("GET", "/api/leverads-access/orgs"),
  // Contas do LeverId por org (badge da tela Clientes).
  // Contas do LeverAds (espelho): aba Gratuitas e o vínculo da ficha.
  leveradsOrgs: () => req("GET", "/api/customers/leverads-orgs"),
  refreshLeveradsOrgs: () => req("POST", "/api/customers/leverads-orgs/refresh"),
  linkLeveradsOrg: (customerId, orgId) => req("POST", `/api/customers/${encodeURIComponent(customerId)}/leverads-org`, { orgId }),
  unlinkLeveradsOrg: (customerId) => req("DELETE", `/api/customers/${encodeURIComponent(customerId)}/leverads-org`),
  // { token, url, createdAt, links: [{ product, label, url }] } — um link por produto do negócio.
  signupInvite: (customerId, rotate = false) => req("POST", `/api/customers/${encodeURIComponent(customerId)}/signup-invite`, { rotate }),
  // Versões e novidades (só admin).
  appVersions: () => req("GET", "/api/releases/apps"),
  productUpdates: (saas = "") => req("GET", `/api/releases/updates${saas ? `?saas=${encodeURIComponent(saas)}` : ""}`),
  productUpdateCreate: (doc) => req("POST", "/api/releases/updates", doc),
  productUpdateUpdate: (id, patch) => req("PATCH", `/api/releases/updates/${encodeURIComponent(id)}`, patch),
  productUpdateDelete: (id) => req("DELETE", `/api/releases/updates/${encodeURIComponent(id)}`),
  productUpdateAsset: (file) => { const fd = new FormData(); fd.append("file", file, file.name || "print.png"); return upload("/api/releases/assets", fd); },
  leveridOrgs: (orgIds) => req("GET", `/api/customers/leverid?orgs=${encodeURIComponent(orgIds.join(","))}`),
  // Auth do time: o token de sessão entra no MESMO slot da key (localStorage +
  // header x-api-key) — o resto do client não muda.
  login: (username, password) => req("POST", "/api/auth/login", { username, password }),
  me: () => req("GET", "/api/auth/me"),
  logout: () => req("POST", "/api/auth/logout", {}),
  changePassword: (current, password) => req("POST", "/api/auth/password", { current, password }),
  // Meu perfil: nome e foto do PRÓPRIO usuário (o cargo continua sendo gestão,
  // em Ajustes → Equipe). Todas devolvem o usuário atualizado.
  updateMe: (name) => req("PATCH", "/api/auth/me", { name }),
  updateMyBookingUrl: (bookingUrl) => req("PATCH", "/api/auth/me", { bookingUrl }),
  uploadMyPhoto: async (blob, name = "foto.jpg") => {
    const fd = new FormData();
    fd.append("file", blob, name);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/auth/me/photo`, {
      method: "POST",
      headers: auth,
      body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = "";
      try { msg = JSON.parse(text).error || ""; } catch { /* HTML do proxy */ }
      const err = new Error(msg || proxyMessage(res.status));
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  removeMyPhoto: () => req("DELETE", "/api/auth/me/photo"),
  // Usuários do time (lista sanitizada) — responsáveis do kanban de tarefas.
  listUsers: () => req("GET", "/api/auth/users"),
  list: (collection, query = {}) => {
    const qs = new URLSearchParams(query).toString();
    return req("GET", `/api/${collection}${qs ? `?${qs}` : ""}`);
  },
  get: (collection, id) => req("GET", `/api/${collection}/${id}`),
  // Análises do Elo App (produto B2C) + beacon das landing pages (elo.js).
  eloOverview: (days) => req("GET", `/api/elo/overview${days ? `?days=${days}` : ""}`),
  // Funil de instalação ao vivo: janela em horas ("0" = hoje, desde a meia-noite).
  eloInstallFunnel: (hours) => req("GET", `/api/elo/install-funnel?hours=${encodeURIComponent(hours ?? "0")}`),
  lpSummary: (saas, days) => req("GET", `/api/lp/summary?saas=${encodeURIComponent(saas || "elo")}${days ? `&days=${days}` : ""}`),
  create: (collection, obj) => req("POST", `/api/${collection}`, obj),
  update: (collection, id, patch) => req("PATCH", `/api/${collection}/${id}`, patch),
  remove: (collection, id) => req("DELETE", `/api/${collection}/${id}`),
  // Convenience used by the pipeline drag-and-drop to persist a stage move.
  // Leads ARE the pipeline cards now, so a move patches the lead's stage.
  moveLead: (id, stage) => req("PATCH", `/api/leads/${id}`, { stage }),
  // Cockpit → Levercopy: gera/re-gera a proposta de um lead. `auto` = gatilho
  // automático (best-effort, respeita idempotência); `force` = re-gerar manual.
  generateProposal: (id, { auto = false, force = false, template = "", unpin = false } = {}) => {
    const q = [auto && "auto=1", force && "force=1", unpin && "unpin=1", template && `template=${encodeURIComponent(template)}`].filter(Boolean).join("&");
    return req("POST", `/api/leads/${id}/proposal${q ? `?${q}` : ""}`);
  },
  // Ofertas do deck do lead (a principal + as secretas da escada) e o link
  // pronto pro cliente de UMA delas — o que vai no WhatsApp.
  proposalOffers: (id) => req("GET", `/api/leads/${id}/proposal-offers`),
  // Tela zero do deck de slides no card de Atividades (planos de hoje).
  proposalConfig: (id) => req("GET", `/api/leads/${id}/proposal-config`),
  saveProposalConfig: (id, deckC) => req("PUT", `/api/leads/${id}/proposal-config`, { deckC }),
  // Produtos da proposta pelo card: { lote } troca pro deck de criação de
  // anúncios; { plataforma, price, oem } troca pro deck de slides com a marcação.
  setProposalProducts: (id, products) => req("PUT", `/api/leads/${id}/proposal-products`, products),
  shareProposal: (id, offer) => req("POST", `/api/leads/${id}/proposal-share`, { offer }),
  // Proposta personalizada (objetiva): capa + combinado+valor. `preview:true`
  // devolve { html } sem salvar; senão faz upsert e devolve { id, url }.
  customProposal: (id, spec) => req("POST", `/api/leads/${id}/proposal/custom`, spec),
  // Builders: preview server-side do rascunho (mesmo HTML da página pública).
  formPreview: (draft) => req("POST", "/api/forms/preview", draft),
  // Funil de drop-off do form: sessões únicas por etapa. `since` (ISO) filtra o período.
  formFunnel: (id, { since, until } = {}) => {
    const q = new URLSearchParams();
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    return req("GET", `/api/forms/${id}/funnel${q.toString() ? `?${q}` : ""}`);
  },
  // Lista de forms do produto + contagem de respostas por form + 6 recentes,
  // numa ida só (antes baixava todas as respostas pra isso).
  formsOverview: (saas) => req("GET", `/api/forms/overview?saas=${encodeURIComponent(saas)}`),
  // Funil de todos os forms publicados do produto na janela: { [formId]: funnel }.
  formFunnels: (saas, { since, until } = {}) => {
    const q = new URLSearchParams({ saas });
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    return req("GET", `/api/forms/funnels?${q}`);
  },
  // Gerenciamento de campanha Meta (status/orçamento direto do cockpit).
  metaAdsets: (campaignId) => req("GET", `/api/marketing/campaigns/${campaignId}/adsets`),
  adObjects: (saas) => req("GET", `/api/marketing/${saas}/adobjects`),
  // Mídia do criativo de um anúncio (vídeo/imagem) pra pré-visualizar.
  adCreative: (saas, adId) => req("GET", `/api/marketing/${saas}/ad/${adId}/creative`),
  metaObjectStatus: (id, status) => req("POST", `/api/marketing/objects/${id}/status`, { status }),
  metaObjectBudget: (id, dailyBudget) => req("POST", `/api/marketing/objects/${id}/budget`, { dailyBudget }),
  // Regras de veiculação (agenda cheia pausa, janela de fim de semana, sexta
  // curta, orçamento alvo): config + estado + log, e o tick manual do runner.
  deliveryRules: (saas) => req("GET", `/api/marketing/${saas}/delivery-rules`),
  saveDeliveryRules: (saas, rules) => req("PUT", `/api/marketing/${saas}/delivery-rules`, { rules }),
  runDeliveryRules: (saas) => req("POST", `/api/marketing/${saas}/delivery-rules/tick`),
  creativeDefaults: (saas) => req("GET", `/api/marketing/${saas}/creative-defaults`),
  // Google Meet: URL de consentimento (Ajustes) + criar a call do lead na agenda.
  googleAuthUrl: () => req("GET", "/api/google/auth-url"),
  // Conexão Google PESSOAL (por usuário): status, link de consentimento e desconectar.
  // Cada pessoa conecta a própria conta pra receber calls/integrações na agenda.
  googleUserStatus: () => req("GET", "/api/google/user/status"),
  googleUserAuthUrl: () => req("GET", "/api/google/user/auth-url"),
  googleUserDisconnect: () => req("POST", "/api/google/user/disconnect"),
  // Horários ocupados na agenda do Google de quem vai atender (só intervalos).
  // Liga à mão a marcação pelo link de convite (sem card) ao card escolhido.
  linkBooking: (eventId, body) => req("POST", `/api/google/bookings/${encodeURIComponent(eventId)}/link`, body),
  googleBusy: (user, from, to = from, exclude = "") => req("GET", `/api/google/busy?${new URLSearchParams({ user, from, to, ...(exclude ? { exclude } : {}) })}`),
  // body opcional: { guests: [emails] } ou { email } — convidados extras da call.
  createMeet: (leadId, body) => req("POST", `/api/leads/${leadId}/meet`, body),
  // Encerra a conferência aberta da sala (sala esquecida trava a transcrição).
  endMeet: (leadId, kind = "call") => req("POST", `/api/leads/${leadId}/meet/end`, { kind }),
  // WhatsApp (Cloud API): envia mensagem pelo drawer do lead.
  sendWhatsapp: (leadId, text) => req("POST", `/api/leads/${leadId}/whatsapp`, { text }),
  // Inbox de WhatsApp: lista de conversas, mensagens de uma conversa, marcar
  // lida e enviar pela conversa (id = número em dígitos, com ou sem lead).
  waNumber: (saas) => req("GET", `/api/whatsapp/number${saas ? `?saas=${encodeURIComponent(saas)}` : ""}`),
  // Números do inbox (esperando resposta, tempo de resposta, janela de 24h) +
  // saúde do número, pro painel no topo da tela.
  waInsights: (days) => req("GET", `/api/whatsapp/insights${days ? `?days=${days}` : ""}`),
  waThreads: () => req("GET", "/api/whatsapp/threads"),
  waThread: (id) => req("GET", `/api/whatsapp/threads/${id}`),
  waThreadRead: (id) => req("POST", `/api/whatsapp/threads/${id}/read`, {}),
  // Encerrar/reabrir a conversa (status do inbox; mensagem nova reabre sozinha).
  waThreadClose: (id, closed = true) => req("POST", `/api/whatsapp/threads/${id}/close`, { closed }),
  // Vincula (ou desvincula, com leadId vazio) uma conversa órfã a um lead.
  waLinkThread: (id, leadId) => req("POST", `/api/whatsapp/threads/${id}/link`, { leadId }),
  waThreadSend: (id, text) => req("POST", `/api/whatsapp/threads/${id}/send`, { text }),
  // Enviar mídia (áudio de voz, imagem, documento) pela conversa: sobe o
  // arquivo, o servidor manda pelo WhatsApp e devolve o id da mensagem.
  waSendMedia: async (threadId, blob, { filename = "audio.ogg", caption = "" } = {}) => {
    const fd = new FormData();
    fd.append("file", blob, filename);
    if (caption) fd.append("caption", caption);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/whatsapp/threads/${encodeURIComponent(threadId)}/media`, {
      method: "POST", headers: auth, body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = text; try { msg = JSON.parse(text).error || text; } catch { /* texto cru */ }
      const err = new Error(String(msg).slice(0, 240) || `envio de mídia -> ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  // Mídia recebida (áudio/imagem/…): baixa o binário autenticado (a Graph só
  // entrega com token) e devolve um Blob pra tocar/exibir via object URL.
  waMedia: async (msgId) => {
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/whatsapp/media/${encodeURIComponent(msgId)}`, { headers: auth });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(text.slice(0, 200) || `mídia -> ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.blob();
  },
  // Transcreve um áudio da conversa (recebido ou enviado) e grava o texto na
  // mensagem: { transcript } ("" = sem fala reconhecida).
  waTranscribe: (msgId) => req("POST", `/api/whatsapp/messages/${encodeURIComponent(msgId)}/transcribe`),
  // Templates APROVADOS na Meta + envio de um deles (o único jeito de reabrir
  // conversa fora da janela de 24h). params = valores das variáveis {{1}}…{{N}}.
  waMetaTemplates: () => req("GET", "/api/whatsapp/templates"),
  // Cria/submete um template pra aprovação da Meta (nasce PENDING; aprovado,
  // entra no composer sozinho). { name, category, language, body, example[] }.
  waCreateTemplate: (payload) => req("POST", "/api/whatsapp/templates", payload),
  // Gestão: todos os modelos (qualquer status) e apagar pelo nome.
  waTemplatesAll: () => req("GET", "/api/whatsapp/templates/all"),
  waDeleteTemplate: (name) => req("DELETE", `/api/whatsapp/templates/${encodeURIComponent(name)}`),
  waThreadSendTemplate: (id, { name, language, params, headerMediaId }) => req("POST", `/api/whatsapp/threads/${id}/send-template`, { name, language, params, headerMediaId }),
  // Foto PADRÃO do template (header de imagem): o composer preenche sozinho e
  // o servidor sobe ela a cada envio. Sem foto salva devolve null (não é erro).
  waTemplateDefaultMedia: async (name) => {
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/whatsapp/template-media/${encodeURIComponent(name)}`, { headers: auth });
    if (!res.ok) return null;
    return res.blob();
  },
  waTemplateDefaultMediaSave: async (name, file) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "foto.jpg");
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/whatsapp/template-media/${encodeURIComponent(name)}`, {
      method: "PUT", headers: auth, body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = text; try { msg = JSON.parse(text).error || text; } catch { /* texto cru */ }
      const err = new Error(String(msg).slice(0, 240) || `upload da foto -> ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  // Ligação pelo cockpit (Calling API): inicia com a oferta SDP do browser,
  // faz poll do estado (o answer chega via webhook) e encerra.
  waCallStart: (id, sdp) => req("POST", `/api/whatsapp/threads/${id}/call`, { sdp }),
  waCallState: (callId) => req("GET", `/api/whatsapp/calls/${encodeURIComponent(callId)}`),
  // Gravação da ligação (os dois lados, estéreo): o servidor transcreve e, com
  // lead na conversa, resume igual às calls de Meet.
  waCallRecording: async (callId, blob, secs = 0) => {
    const fd = new FormData();
    fd.append("file", blob, `call-${callId}.webm`);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/whatsapp/calls/${encodeURIComponent(callId)}/recording?secs=${Math.round(secs)}`, {
      method: "POST", headers: auth, body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(text.slice(0, 200) || `API POST recording -> ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  waCallEnd: (callId) => req("POST", `/api/whatsapp/calls/${encodeURIComponent(callId)}/end`, {}),
  // Fluxo de permissão de ligação: alertas quentes (lead respondeu → pop-up),
  // resolver alerta e pedido manual de permissão numa conversa.
  waAlerts: () => req("GET", "/api/whatsapp/alerts"),
  waAlertDone: (id) => req("POST", `/api/whatsapp/alerts/${id}/done`, {}),
  // (waCallPermission saiu em 22/08/2026: o pedido de permissão de ligação foi
  // removido pra proteger o número — violação USER_INITIATED_CALLS_LOW_PICKUP_RATE.)
  callSummary: (leadId, force = false, kind = "call") => req("POST", `/api/leads/${leadId}/call-summary`, { force, kind }),
  // Reunião com o cliente (Clientes): marca no lead dele, com Meet novo quando
  // a anterior já aconteceu, e resume a última pela permissão da tela Clientes.
  customerMeeting: (customerId, body) => req("POST", `/api/customers/${customerId}/meeting`, body),
  customerMeetingLink: (customerId, body) => req("POST", `/api/customers/${customerId}/meeting-link`, body),
  // Remarcar da atividade de Integração: solta a sala usada e o Meet acompanha.
  integrationMeeting: (leadId, body) => req("POST", `/api/leads/${leadId}/integration-meeting`, body),
  customerMeetingSummary: (customerId, force = false) => req("POST", `/api/customers/${customerId}/meeting-summary`, { force }),
  // Lever CRM: perfil (empresa, contatos, estágio de vida, status financeiro,
  // workspaces), timeline única e as integrações do cliente (Fase 1B).
  customerProfile: (customerId) => req("GET", `/api/customers/${customerId}/profile`),
  customerContacts: (customerId, contacts) => req("PUT", `/api/customers/${customerId}/contacts`, { contacts }),
  customerTimeline: (customerId, limit = 200) => req("GET", `/api/customers/${customerId}/timeline?limit=${limit}`),
  leadTimeline: (leadId, limit = 200) => req("GET", `/api/leads/${leadId}/timeline?limit=${limit}`),
  customerOnboardings: (customerId) => req("GET", `/api/customers/${customerId}/onboardings`),
  createOnboarding: (customerId, body) => req("POST", `/api/customers/${customerId}/onboardings`, body),
  onboarding: (id) => req("GET", `/api/customers/onboardings/${id}`),
  updateOnboarding: (id, patch) => req("PATCH", `/api/customers/onboardings/${id}`, patch),
  // Modo integração: cliente, formulário, resumo da venda, pendências e guias do checklist.
  onboardingKit: (id) => req("GET", `/api/customers/onboardings/${encodeURIComponent(id)}/kit`),
  openOnboardings: () => req("GET", "/api/customers/onboardings?open=1"),
  // Pesquisa de satisfação da integração (recurso de CS): a do card e o pedido
  // manual ({ channel: link|whatsapp|email }; e-mail sai pela conta conectada).
  onboardingSurvey: (id) => req("GET", `/api/customers/onboardings/${encodeURIComponent(id)}/survey`),
  askOnboardingSurvey: (id, channel) => req("POST", `/api/customers/onboardings/${encodeURIComponent(id)}/survey`, { channel }),
  // Reunião com Meet próprio num registro do cliente (host = "onboardings" | "followups").
  // Versões da proposta do lead, com o estado de cada uma.
  // Calls de venda como registro: as do lead e o placar de comparecimento.
  leadMeetings: (leadId) => req("GET", `/api/leads/${leadId}/meetings`),
  meetingsReport: ({ from = "", to = "", saas = "" } = {}) => req("GET", `/api/meetings/report?from=${from}&to=${to}&saas=${encodeURIComponent(saas)}`),
  // Pacotes (vários planos por um preço) e o pedido do fechamento.
  bundles: (saas) => req("GET", `/api/bundles?saas=${encodeURIComponent(saas)}`),
  createBundle: (body) => req("POST", "/api/bundles", body),
  updateBundle: (id, patch) => req("PATCH", `/api/bundles/${id}`, patch),
  applyLeadBundle: (leadId, bundleId) => req("POST", `/api/leads/${leadId}/bundle`, { bundleId }),
  customerOrders: (customerId) => req("GET", `/api/customers/${customerId}/orders`),
  // Times: pessoas de um produto por função, com gestor (escrita só admin).
  teams: (saas = "") => req("GET", `/api/teams?saas=${encodeURIComponent(saas)}`),
  createTeam: (body) => req("POST", "/api/teams", body),
  updateTeam: (id, patch) => req("PATCH", `/api/teams/${encodeURIComponent(id)}`, patch),
  leadProposalVersions: (leadId) => req("GET", `/api/leads/${leadId}/proposals`),
  // Views salvas por usuário (filtros com nome) de uma tela.
  savedViews: (screen) => req("GET", `/api/views?screen=${encodeURIComponent(screen)}`),
  saveView: (screen, name, filters) => req("POST", "/api/views", { screen, name, filters }),
  deleteView: (id) => req("DELETE", `/api/views/${id}`),
  // Conversa do WhatsApp: dono manual ("" devolve pra regra) e virar ticket.
  waThreadOwner: (threadId, owner) => req("POST", `/api/whatsapp/threads/${encodeURIComponent(threadId)}/owner`, { owner }),
  waThreadTicket: (threadId) => req("POST", `/api/whatsapp/threads/${encodeURIComponent(threadId)}/ticket`, {}),
  customerRecordMeetings: (customerId) => req("GET", `/api/customers/${customerId}/record-meetings`),
  scheduleRecordMeeting: (host, id, body) => req("POST", `/api/customers/${host}/${id}/meetings`, body),
  rescheduleRecordMeeting: (host, id, mid, at) => req("PATCH", `/api/customers/${host}/${id}/meetings/${mid}`, { at }),
  agendaRecordMeetings: (from = "") => req("GET", `/api/agenda/record-meetings${from ? `?from=${encodeURIComponent(from)}` : ""}`),
  cancelRecordMeeting: (host, id, mid) => req("DELETE", `/api/customers/${host}/${id}/meetings/${mid}`),
  summarizeRecordMeeting: (host, id, mid, force = false) => req("POST", `/api/customers/${host}/${id}/meetings/${mid}/summary`, { force }),
  // Acompanhamento de CS (check-in, QBR, renovação, risco).
  customerFollowups: (customerId) => req("GET", `/api/customers/${customerId}/followups`),
  createFollowup: (customerId, body) => req("POST", `/api/customers/${customerId}/followups`, body),
  followup: (id) => req("GET", `/api/customers/followups/${id}`),
  updateFollowup: (id, patch) => req("PATCH", `/api/customers/followups/${id}`, patch),
  openFollowups: () => req("GET", "/api/customers/followups?open=1"),
  // Receita da carteira: movimentos de MRR, renovações 7/15/30/60 e aging.
  customerRevenue: ({ from = "", to = "", saas = "" } = {}) => req("GET", `/api/customers/revenue?from=${from}&to=${to}&saas=${encodeURIComponent(saas)}`),
  // Carteira: uma linha por cliente com ciclo, saúde, pagamento, assinatura, produtos e próximo passo.
  customerStatus: (saas) => req("GET", `/api/customers/status?saas=${encodeURIComponent(saas || "")}`),
  // Guias (base de conhecimento interna com prints) e os modelos de checklist
  // da integração, cujos itens apontam para os passos dos guias.
  guides: (saas) => req("GET", `/api/guides?saas=${encodeURIComponent(saas || "")}`),
  guide: (id) => req("GET", `/api/guides/${encodeURIComponent(id)}`),
  createGuide: (body) => req("POST", "/api/guides", body),
  updateGuide: (id, patch) => req("PATCH", `/api/guides/${encodeURIComponent(id)}`, patch),
  deleteGuide: (id) => req("DELETE", `/api/guides/${encodeURIComponent(id)}`),
  guideStarter: (saas) => req("POST", "/api/guides/starter", { saas }),
  // Pacote de guias da Lever (escritos no código): o que falta e instalar.
  guidePack: (saas) => req("GET", `/api/guides/pack?saas=${encodeURIComponent(saas || "")}`),
  installGuidePack: (saas) => req("POST", "/api/guides/pack", { saas }),
  guideAsset: (saas, file, onProgress) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "print.png");
    return upload(`/api/guides/assets?saas=${encodeURIComponent(saas)}`, fd, onProgress);
  },
  guideAssetUrl: (id) => {
    if (!guideAssetUrls.has(id)) {
      const p = (async () => {
        const auth = authHeaders(await freshToken());
        const res = await fetch(`${BASE}/api/guides/assets/${encodeURIComponent(id)}`, { headers: auth });
        if (!res.ok) throw new Error(res.status === 404 ? "print não encontrado" : proxyMessage(res.status));
        return URL.createObjectURL(await res.blob());
      })();
      p.catch(() => guideAssetUrls.delete(id));
      guideAssetUrls.set(id, p);
    }
    return guideAssetUrls.get(id);
  },
  onboardingTemplates: (saas) => req("GET", `/api/customers/onboarding-templates/${encodeURIComponent(saas)}`),
  saveOnboardingTemplates: (saas, templates) => req("PUT", `/api/customers/onboarding-templates/${encodeURIComponent(saas)}`, { templates }),
  // Briefing de passagem pro integrador (lê a transcrição da call de VENDA).
  integrationBrief: (leadId, force = false) => req("POST", `/api/leads/${leadId}/integration-brief`, { force }),
  // Insight de pitch: analisa os resumos das calls do produto e sugere uma
  // versão melhor de um roteiro. body: { scriptKey, scriptLabel, currentScript }.
  improvePitch: (saas, body) => req("POST", `/api/pitch/${saas}/improve`, body),
  // UniqueKids: gera a sugestão de solução da rotina (IA, método R.O.T.I.N.A).
  routineSuggestion: (leadId) => req("POST", `/api/leads/${leadId}/routine-suggestion`, {}),
  // Consultas 1:1 (mentoria UniqueKids): Meet da consulta (transcrição automática),
  // resumo manual por IA e compor o Manual da Família a partir das consultas.
  consultationMeet: (id) => req("POST", `/api/consultations/${id}/meet`, {}),
  consultationSummary: (id, force = false) => req("POST", `/api/consultations/${id}/summary`, { force }),
  composeManual: (id) => req("POST", `/api/deliverables/${id}/compose`, {}),
  // Análise de pitch: estatísticas agregadas das calls resumidas + calls recentes.
  // closer opcional (undefined = todos; "" = sem closer) separa a análise por closer.
  pitchCalls: (saas, closer, group) => {
    const q = [group ? `group=${encodeURIComponent(group)}` : "", closer != null ? `closer=${encodeURIComponent(closer)}` : ""].filter(Boolean).join("&");
    return req("GET", `/api/pitch/${saas}/calls${q ? `?${q}` : ""}`);
  },
  // Análise de integração: sentimento, pendências recorrentes e integrações recentes.
  // integrator opcional (undefined = todos; "" = sem integrador) separa por integrador.
  integrationAnalysis: (saas, integrator) => req("GET", `/api/integrations/${saas}/summary${integrator != null ? `?integrator=${encodeURIComponent(integrator)}` : ""}`),
  // Upload de vídeo → { jobId }: a API responde assim que o arquivo chega e
  // toca a Meta em background (subir + processar + clonar leva minutos, e
  // requisição aberta esse tempo todo morre no proxy). O acompanhamento é o
  // adVideoJob abaixo.
  // Criar anúncio clonando um conjunto e trocando o vídeo (mesmo padrão).
  adFromVideo: (saas, formData, onProgress) => upload(`/api/marketing/${saas}/ad-from-video`, formData, onProgress),
  metaAdsetAddPlacement: (saas, adsetId, hint) => req("POST", `/api/marketing/${saas}/adsets/${adsetId}/placement`, { hint }),
  adVideoJob: (jobId) => req("GET", `/api/marketing/job/${jobId}`),
  // Gasto com IA (OpenRouter/OpenAI/Anthropic), agregado em USD.
  aiCosts: (days) => req("GET", `/api/ai-costs${days ? `?days=${days}` : ""}`),
  // Custos operacionais do mês (ads + IA automáticos + lançamentos manuais).
  expensesSummary: (saas, month) => req("GET", `/api/expenses/summary/${saas}${month ? `?month=${month}` : ""}`),
  // Financeiro completo: a leitura do mês (contas a pagar + receber, fluxo, DRE, conciliação).
  fin: (saas, month) => req("GET", `/api/fin/${saas}${month ? `?month=${month}` : ""}`),
  // Importa as SAÍDAS da conta MP (settlement report) pra conciliação.
  finMpOutSync: (saas) => req("POST", `/api/fin/${saas}/mp-out/sync`, {}),
  // UM sincronizar: entradas + saídas + regras (12/10/2026).
  finSyncAll: (saas, { reclassify } = {}) => req("POST", `/api/fin/${saas}/sync${reclassify ? "?reclassify=1" : ""}`, {}),
  // Materializa as contas a pagar recorrentes do mês (o GET não cria nada).
  finMaterialize: (saas, month) => req("POST", `/api/fin/${saas}/materialize${month ? `?month=${month}` : ""}`, {}),
  // Folha do mês pela Remuneração: cálculo por pessoa e geração das contas a pagar.
  payrollPreview: (saas, month) => req("GET", `/api/comp/payroll/${saas}/${month}`),
  payrollGenerate: (saas, month) => req("POST", `/api/comp/payroll/${saas}/${month}/generate`, {}),
  // Aplica as regras de conciliação aprendidas nas pendências.
  finRulesApply: (saas) => req("POST", `/api/fin/${saas}/rules/apply`, {}),
  // Caixa por conta: saldo lançado à mão de uma conta da casa.
  finAccountBalance: (saas, account, body) => req("PUT", `/api/fin/${saas}/bank/accounts/${account}`, body),
  // Mídia social: métricas do perfil, histórico e publicação orgânica (IG/FB).
  socialSummary: (saas, days) => req("GET", `/api/social/summary?saas=${encodeURIComponent(saas)}${days ? `&days=${days}` : ""}`),
  // Só a contagem líquida de novos seguidores (~24h) + o @ do perfil, pro aviso
  // de social selling do Meu dia (o IG não expõe a lista de quem seguiu).
  newFollowers: (saas) => req("GET", `/api/social/new-followers/${encodeURIComponent(saas)}`),
  socialAudience: (saas) => req("GET", `/api/social/audience?saas=${encodeURIComponent(saas)}`),
  socialStories: (saas) => req("GET", `/api/social/stories?saas=${encodeURIComponent(saas)}`),
  socialDiscovery: (saas) => req("GET", `/api/social/discovery?saas=${encodeURIComponent(saas)}`),
  // "Conectar" das telas Publicidade/Redes sociais: o que o token Meta alcança.
  metaAdAccounts: () => req("GET", "/api/marketing/meta/adaccounts"),
  socialPages: () => req("GET", "/api/social/pages"),
  socialDms: (saas, network) => req("GET", `/api/social/dms?saas=${encodeURIComponent(saas)}&network=${encodeURIComponent(network)}`),
  socialDmMessages: (saas, id) => req("GET", `/api/social/dms/messages?saas=${encodeURIComponent(saas)}&id=${encodeURIComponent(id)}`),
  socialDmSend: (saas, body) => req("POST", `/api/social/dms/send?saas=${encodeURIComponent(saas)}`, body),
  socialPosts: (saas) => req("GET", `/api/social/posts?saas=${encodeURIComponent(saas)}`),
  // Disparos (ferramenta): CRUD da campanha via api.list/create/update("campaigns").
  // `mark` grava um envio feito (fila assistida) + loga o toque na timeline; `aiCopy`
  // sugere a copy do disparo por IA.
  campaignMark: (id, body) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/mark`, body),
  campaignAiCopy: (body) => req("POST", "/api/campaigns/ai-copy", body),
  // Envio nativo de e-mail em massa pela conta Google conectada.
  campaignSendEmail: (id, leadIds) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/send-email`, { leadIds }),
  // Broadcast de WhatsApp pela API oficial: enfileira (o servidor envia em lotes), pausa/retoma e progresso.
  campaignSendWhatsapp: (id, leadIds) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/send-whatsapp`, { leadIds }),
  campaignPause: (id) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/pause`, {}),
  campaignResume: (id) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/resume`, {}),
  // Broadcast pausado editado: tira da fila quem saiu do público (`keep` = quem fica).
  campaignUnqueue: (id, keep) => req("POST", `/api/campaigns/${encodeURIComponent(id)}/unqueue`, { keep }),
  campaignProgress: (id) => req("GET", `/api/campaigns/${encodeURIComponent(id)}/progress`),
  // Métricas de conversão no funil por campanha do produto.
  campaignMetrics: (saas) => req("GET", `/api/campaigns/metrics/${encodeURIComponent(saas)}`),
  // Sequências (drip): CRUD via api.list/create/update("sequences"/"drip_templates").
  sequenceEnroll: (id, leadIds) => req("POST", `/api/sequences/${encodeURIComponent(id)}/enroll`, { leadIds }),
  sequenceWaSent: (enrollmentId) => req("POST", "/api/sequences/wa-sent", { enrollmentId }),
  sequenceMetrics: (saas) => req("GET", `/api/sequences/metrics/${encodeURIComponent(saas)}`),
  sequenceRun: () => req("POST", "/api/sequences/run", {}),
  // SDR automatizado: status do robô + templates dele, submissão pra Meta e os
  // horários livres calculados no servidor (régua de roteamento por nível).
  sdrStatus: (saas) => req("GET", `/api/sdr/status?saas=${encodeURIComponent(saas)}`),
  sdrTemplateSetup: () => req("POST", "/api/whatsapp/templates/sdr-setup", {}),
  sdrReplayStart: (saas, opts = {}) => req("POST", "/api/sdr/replay", { saas, ...opts }),
  sdrReplayStatus: (tag = "") => req("GET", `/api/sdr/replay${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`),
  sdrReplayRuns: () => req("GET", "/api/sdr/replay/runs"),
  // Aba Robô da Inbox (só admin): IA do robô, ajustes avançados, catálogo de
  // modelos do provedor, uso da IA e auditoria das regras.
  sdrConfig: (saas) => req("GET", `/api/sdr/config?saas=${encodeURIComponent(saas)}`),
  sdrConfigSave: (saas, patch) => req("PATCH", `/api/sdr/config/${encodeURIComponent(saas)}`, patch),
  sdrModels: (provider) => req("GET", `/api/sdr/models?provider=${encodeURIComponent(provider)}`),
  sdrAiUsage: (saas, days = 14) => req("GET", `/api/sdr/ai-usage?saas=${encodeURIComponent(saas)}&days=${days}`),
  sdrAudit: (saas, days = 7) => req("GET", `/api/sdr/audit?saas=${encodeURIComponent(saas)}&days=${days}`),
  freeSlots: (saas, { lead, grade, days, limit } = {}) => {
    const q = new URLSearchParams({ saas });
    if (lead) q.set("lead", lead);
    if (grade) q.set("grade", grade);
    if (days) q.set("days", String(days));
    if (limit) q.set("limit", String(limit));
    return req("GET", `/api/agenda/free-slots?${q.toString()}`);
  },
  // Metas de desempenho por vaga/pessoa (ferramenta; escreve na collection goals).
  // `company` (opcional): meta da empresa — { cashTarget } vai pro
  // product.monthlyCashTarget (a meta que a Visão geral e a Análise perseguem).
  metas: (saas) => req("GET", `/api/metas/${encodeURIComponent(saas)}`),
  saveMetas: (saas, goals, company) => req("PUT", `/api/metas/${encodeURIComponent(saas)}`, company ? { goals, company } : { goals }),
  // Histórico meta × realizado mês a mês (a mesma conta do /window por mês).
  metasHistory: (saas) => req("GET", `/api/metas/${encodeURIComponent(saas)}/history`),
  // Treinamentos: base de flashcards por vaga + fila FSRS individual (Anki).
  flashcards: (saas) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}`),
  saveFlashcards: (saas, cards, settings) => req("PUT", `/api/flashcards/${encodeURIComponent(saas)}`, settings ? { cards, settings } : { cards }),
  trainingQueue: (saas) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}/queue`),
  trainingReview: (saas, cardId, rating, ms) => req("POST", `/api/flashcards/${encodeURIComponent(saas)}/review`, { cardId, rating, ms }),
  trainingTeam: (saas) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}/team`),
  // 4fun: estudo livre além da cota do dia (não mexe no FSRS, só no log próprio)
  trainingFun: (saas, n = 20) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}/fun?n=${n}`),
  trainingFunReview: (saas, cardId, rating, ms) => req("POST", `/api/flashcards/${encodeURIComponent(saas)}/fun/review`, { cardId, rating, ms }),
  trainingStats: (saas) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}/stats`),
  // Raio-x de uma prova respondida (questões, resposta dada, gabarito, feedback)
  trainingExamDetail: (saas, id) => req("GET", `/api/flashcards/${encodeURIComponent(saas)}/exam/${encodeURIComponent(id)}`),
  trainingExamStart: (saas, id) => req("POST", `/api/flashcards/${encodeURIComponent(saas)}/exam/${encodeURIComponent(id)}/start`, {}),
  trainingExamSubmit: (saas, id, answers) => req("POST", `/api/flashcards/${encodeURIComponent(saas)}/exam/${encodeURIComponent(id)}/submit`, { answers }),
  // Imagem de flashcard (colada/enviada no editor) → asset servido em /public/training/:id.
  trainingAsset: async (saas, blob, name = "card.png") => {
    const fd = new FormData();
    fd.append("file", blob, name);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/flashcards/${encodeURIComponent(saas)}/asset`, {
      method: "POST",
      headers: auth,
      body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`API POST asset -> ${res.status} ${text}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  // Copiloto da call: transcrição ao vivo + cues (áudio nunca fica salvo)
  copilotStart: (leadId, checklist) => req("POST", `/api/leads/${encodeURIComponent(leadId)}/copilot/start`, { checklist }),
  copilotStatus: (leadId) => req("GET", `/api/leads/${encodeURIComponent(leadId)}/copilot`),
  copilotStop: (leadId) => req("POST", `/api/leads/${encodeURIComponent(leadId)}/copilot/stop`, {}),
  copilotFrame: async (leadId, blob) => {
    const fd = new FormData();
    fd.append("file", blob, "frame.jpg");
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/leads/${encodeURIComponent(leadId)}/copilot/frame`, { method: "POST", body: fd, headers: auth });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `frame falhou (${res.status})`);
    return body;
  },
  copilotChunk: async (leadId, blob) => {
    const fd = new FormData();
    fd.append("file", blob, "chunk.webm");
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/leads/${encodeURIComponent(leadId)}/copilot/chunk`, { method: "POST", body: fd, headers: auth });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `chunk falhou (${res.status})`);
    return body;
  },
  trainingAssetUrl: (id) => `${BASE}/public/training/${encodeURIComponent(id)}`,
  // Comentários de IG/página do FB: fila + ações. `sync` força a varredura na
  // Meta (o padrão tem throttle de 1 min no servidor); o webhook já faz o
  // comentário novo cair no banco sozinho.
  socialComments: (saas, status = "pending", sync = false) =>
    req("GET", `/api/social/comments?saas=${encodeURIComponent(saas)}&status=${encodeURIComponent(status)}${sync ? "&sync=1" : ""}`),
  socialCommentReply: (id, text) => req("POST", `/api/social/comments/${encodeURIComponent(id)}/reply`, { text }),
  socialCommentHide: (id, hide) => req("POST", `/api/social/comments/${encodeURIComponent(id)}/hide`, { hide }),
  socialCommentDone: (id, done) => req("POST", `/api/social/comments/${encodeURIComponent(id)}/done`, { done }),
  socialPublish: (payload) => req("POST", "/api/social/publish", payload),
  // Copy do post por IA: preenche os campos do template + legenda a partir da dor.
  socialAiCopy: (payload) => req("POST", "/api/social/ai-copy", payload),
  // Upload de mídia (PNG do editor / vídeo) → asset com URL pública que a Meta baixa.
  socialUpload: async (blob, name, saas) => {
    const fd = new FormData();
    fd.append("saas", saas || "");
    fd.append("file", blob, name);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/social/assets`, {
      method: "POST",
      headers: auth,
      body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`API POST /api/social/assets -> ${res.status} ${text}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  // CAC/LTV + série mensal (fase 4). days = janela do CAC; months = série.
  metrics: (saas, { days, months } = {}) => {
    const q = new URLSearchParams();
    if (days) q.set("days", days);
    if (months) q.set("months", months);
    return req("GET", `/api/metrics/${saas}${q.toString() ? `?${q}` : ""}`);
  },
  proposalPreview: (payload) => req("POST", "/api/proposals/preview", payload),
  // Link avulso pro cliente a partir de um deck com tela zero (sem lead).
  proposalLink: (templateId, payload) => req("POST", `/api/proposal_templates/${templateId}/link`, payload),
  // Ajustes (fase 3): grava o funil migrando estágios renomeados (lead/deal.stage
  // não têm FK — o servidor reaponta os cards junto).
  saveFunnel: (productId, funnel, renames) => req("PUT", `/api/products/${productId}/funnel`, { funnel, renames }),
  // Régua de nota/ICP do produto (Ajustes → ICP): ler é aberto; prever e
  // gravar exigem a etiqueta admin ou Editor de ICP.
  icp: (productId) => req("GET", `/api/products/${encodeURIComponent(productId)}/icp`),
  icpVersions: (productId) => req("GET", `/api/products/${encodeURIComponent(productId)}/icp/versions`),
  // E-mail (Configurações → Integrações): a chave nunca volta (só last4).
  emailConfig: () => req("GET", "/api/email/config"),
  saveEmailConfig: (body) => req("PUT", "/api/email/config", body),
  removeEmailConfig: () => req("DELETE", "/api/email/config"),
  testEmail: (to) => req("POST", "/api/email/test", { to }),
  icpTrend: (productId) => req("GET", `/api/products/${encodeURIComponent(productId)}/icp/trend`),
  icpPreview: (productId, rules) => req("POST", `/api/products/${encodeURIComponent(productId)}/icp/preview`, { rules }),
  saveIcp: (productId, body) => req("PUT", `/api/products/${encodeURIComponent(productId)}/icp`, body),
  // Billing (fase 5).
  changeSubscription: (id, body) => req("POST", `/api/subscriptions/${id}/change`, body),
  // Baixa manual COM PROVA: { at, method, note, amount? } (12/10/2026).
  payInvoice: (id, body = {}) => req("POST", `/api/invoices/${id}/pay`, body),
  // Confirma a fatura presumida (nasceu paga no fechamento) com a mesma prova.
  confirmInvoice: (id, body = {}) => req("POST", `/api/invoices/${id}/confirm`, body),
  // Dinheiro real recebido por cliente ({ customerId: total }) — Status pgto.
  // Plano do cliente: histórico de mudanças e o direito de acesso/limites por produto.
  // Produto novo pra um cliente que já existe: nasce a assinatura do plano escolhido.
  addCustomerSubscription: (customerId, body) => req("POST", `/api/customers/${encodeURIComponent(customerId)}/subscriptions`, body),
  planStats: (saas) => req("GET", `/api/plans/stats/${encodeURIComponent(saas)}`),
  planHistory: (customerId) => req("GET", `/api/customers/${encodeURIComponent(customerId)}/plan-history`),
  customerEntitlements: (customerId) => req("GET", `/api/entitlements/customers/${encodeURIComponent(customerId)}`),
  billingReceived: (saas) => req("GET", `/api/billing/received/${encodeURIComponent(saas)}`),
  billingCash: (saas, { since, until }) => req("GET", `/api/billing/cash/${encodeURIComponent(saas)}?${new URLSearchParams({ since, until })}`),
  unpayInvoice: (id) => req("POST", `/api/invoices/${id}/unpay`),
  runBilling: () => req("POST", "/api/billing/run", {}),
  // Mercado Pago: devolve o link de autorização de uma assinatura ANTIGA
  // (recorrência não é mais vendida; sem preapproval o servidor responde 410).
  mpLink: (subId, payerEmail) => req("POST", `/api/subscriptions/${subId}/mp/link`, payerEmail ? { payerEmail } : {}),
  // Financeiro MP: espelho de pagamentos da conta + cobrança avulsa no cliente.
  mpPayments: (query = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(query).filter(([, v]) => v))).toString();
    return req("GET", `/api/mp/payments${qs ? `?${qs}` : ""}`);
  },
  mpSyncNow: () => req("POST", "/api/mp/sync", {}),
  mpLinkPayment: (id, customer) => req("POST", `/api/mp/payments/${id}/link`, { customer }),
  // Assinaturas recorrentes da conta MP (preapprovals) ↔ clientes do cockpit.
  mpPreapprovals: (query = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(query).filter(([, v]) => v))).toString();
    return req("GET", `/api/mp/preapprovals${qs ? `?${qs}` : ""}`);
  },
  mpSyncPreapprovals: () => req("POST", "/api/mp/preapprovals/sync", {}),
  mpLinkPreapproval: (id, body = {}) => req("POST", `/api/mp/preapprovals/${id}/link`, body),
  createCharge: (customerId, body) => req("POST", `/api/customers/${customerId}/charge`, body),
  // Link de pagamento pelo card do lead (external_reference = lead: pagamento
  // entra no Financeiro já casado com a origem).
  mpLeadLink: (leadId, body) => req("POST", `/api/leads/${leadId}/mp/link`, body),
  // Histórico dos links gerados (tela Links de pagamento), AGRUPADO por cliente
  // no servidor com o saldo pago × em aberto: cada recibo já cruzado com o
  // espelho do MP. query = { saas, since, until, by, status }.
  // Com `{ saas, lead }` ou `{ saas, customer }` devolve o histórico de UM alvo
  // ({ links, totals, counts, target }), sem período nem filtro de vendedor —
  // é o que o modal do link de pagamento mostra antes de gerar outro.
  paymentLinks: (query = {}) => {
    const q = typeof query === "string" ? { saas: query } : query;
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(q).filter(([, v]) => v))).toString();
    return req("GET", `/api/payment-links${qs ? `?${qs}` : ""}`);
  },
  // Baixa manual de um link (dinheiro que entrou por fora) e o desfazer.
  payPaymentLink: (id, body) => req("POST", `/api/payment-links/${id}/pay`, body),
  unpayPaymentLink: (id) => req("POST", `/api/payment-links/${id}/unpay`, {}),
  invoiceMpLink: (id, body = {}) => req("POST", `/api/invoices/${id}/mp/link`, body),
  // Marketing (Meta Ads): sync de insights + métricas cruzadas com o funil.
  marketingSync: (body = {}) => req("POST", "/api/marketing/sync", body),
  marketingMetrics: (saas, { since, until } = {}) => {
    const q = new URLSearchParams();
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    return req("GET", `/api/marketing/${saas}${q.toString() ? `?${q}` : ""}`);
  },
  // CRM: timeline do lead (pontos de contato + eventos automáticos).
  listActivities: (leadId) => req("GET", `/api/activities?lead=${encodeURIComponent(leadId)}`),
  logActivity: (a) => req("POST", "/api/activities", a),
  // Follow-up em 4 contatos: mensagens e prazos (config global, Configurações).
  followupContacts: () => req("GET", "/api/followup-contacts"),
  saveFollowupContacts: (contacts) => req("PUT", "/api/followup-contacts", { contacts }),
  // Imagem de um contato do follow-up → { id, url }; vale ao salvar a configuração com ela.
  followupImage: (file) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "imagem.png");
    return upload("/api/followup-contacts/image", fd);
  },
  // Widget de feedback (FAB em toda tela): rotas próprias, abertas a qualquer
  // sessão — /api/tasks é guardado pela tela "tasks" e o widget não pode
  // depender dela. O POST cria o card no quadro; o GET traz o recorte do painel
  // (últimos reportes + colunas); o asset é o mesmo das tarefas por outra porta.
  feedbackList: () => req("GET", "/api/feedback"),
  feedbackSend: (body) => req("POST", "/api/feedback", body),
  feedbackAsset: (blob, name = "print.png") => {
    const fd = new FormData();
    fd.append("file", blob, name);
    return upload("/api/feedback/asset", fd);
  },
  // Quadro de Tarefas (rotas dedicadas de routes.tasks.js): o servidor calcula
  // ordem, regras de coluna, carimbos, eventos e avisos. O CRUD genérico
  // (api.update("tasks", …)) segue valendo pra campo simples.
  taskMove: (id, body) => req("POST", `/api/tasks/${encodeURIComponent(id)}/move`, body),
  taskComplete: (id, completed = true) => req("POST", `/api/tasks/${encodeURIComponent(id)}/complete`, { completed }),
  taskComment: (id, text) => req("POST", `/api/tasks/${encodeURIComponent(id)}/comments`, { text }),
  taskCommentEdit: (id, cid, text) => req("PATCH", `/api/tasks/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}`, { text }),
  taskCommentDelete: (id, cid) => req("DELETE", `/api/tasks/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}`),
  taskCommentLike: (id, cid) => req("POST", `/api/tasks/${encodeURIComponent(id)}/comments/${encodeURIComponent(cid)}/like`, {}),
  taskLike: (id) => req("POST", `/api/tasks/${encodeURIComponent(id)}/like`, {}),
  taskFollow: (id, user) => req("POST", `/api/tasks/${encodeURIComponent(id)}/followers`, user ? { user } : {}),
  taskUnfollow: (id, user) => req("DELETE", `/api/tasks/${encodeURIComponent(id)}/followers/${encodeURIComponent(user)}`),
  taskSubtask: (id, body) => req("POST", `/api/tasks/${encodeURIComponent(id)}/subtasks`, body),
  taskConvert: (id, body) => req("POST", `/api/tasks/${encodeURIComponent(id)}/convert`, body),
  taskDuplicate: (id, body = {}) => req("POST", `/api/tasks/${encodeURIComponent(id)}/duplicate`, body),
  taskFollowUp: (id, body = {}) => req("POST", `/api/tasks/${encodeURIComponent(id)}/follow-up`, body),
  taskBlocker: (id, taskId) => req("POST", `/api/tasks/${encodeURIComponent(id)}/blockers`, { taskId }),
  taskUnblock: (id, blockerId) => req("DELETE", `/api/tasks/${encodeURIComponent(id)}/blockers/${encodeURIComponent(blockerId)}`),
  taskAttachment: (id, file, onProgress) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "anexo");
    return upload(`/api/tasks/${encodeURIComponent(id)}/attachments`, fd, onProgress);
  },
  taskAttachmentDelete: (id, aid) => req("DELETE", `/api/tasks/${encodeURIComponent(id)}/attachments/${encodeURIComponent(aid)}`),
  taskCover: (id, attachmentId) => req("POST", `/api/tasks/${encodeURIComponent(id)}/cover`, { attachmentId }),
  taskActivity: (id) => req("GET", `/api/tasks/${encodeURIComponent(id)}/activity`),
  tasksBulk: (ids, action, value) => req("POST", "/api/tasks/bulk", { ids, action, value }),
  // Suporte (routes.tickets.js): o servidor aplica o escopo de produto de cada
  // atendente (404 fora dele), calcula SLA, eventos e avisos.
  tickets: (query = {}) => {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== "")).toString();
    return req("GET", `/api/tickets${qs ? `?${qs}` : ""}`);
  },
  ticket: (id) => req("GET", `/api/tickets/${encodeURIComponent(id)}`),
  ticketCreate: (body) => req("POST", "/api/tickets", body),
  ticketUpdate: (id, patch) => req("PATCH", `/api/tickets/${encodeURIComponent(id)}`, patch),
  ticketDelete: (id) => req("DELETE", `/api/tickets/${encodeURIComponent(id)}`),
  ticketMessage: (id, body) => req("POST", `/api/tickets/${encodeURIComponent(id)}/messages`, body),
  ticketActivity: (id) => req("GET", `/api/tickets/${encodeURIComponent(id)}/activity`),
  ticketsBulk: (ids, action, value) => req("POST", "/api/tickets/bulk", { ids, action, value }),
  // Histórico de suporte da EMPRESA (cadastros da mesma org nos produtos que a
  // pessoa atende) com o resumo calculado no servidor; 404 fora do escopo.
  ticketsByCustomer: (id) => req("GET", `/api/tickets/by-customer/${encodeURIComponent(id)}`),
  ticketAttachment: (id, file, { isPublic = false } = {}, onProgress) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "anexo");
    return upload(`/api/tickets/${encodeURIComponent(id)}/attachments${isPublic ? "?public=1" : ""}`, fd, onProgress);
  },
  ticketAttachmentDelete: (id, aid) => req("DELETE", `/api/tickets/${encodeURIComponent(id)}/attachments/${encodeURIComponent(aid)}`),
  // O anexo do ticket não é público (escopo de produto): <a>/<img> não mandam
  // o header, então baixa com a chave e devolve uma URL de blob local.
  ticketAttachmentUrl: async (id, aid) => {
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/tickets/${encodeURIComponent(id)}/attachments/${encodeURIComponent(aid)}`, { headers: auth });
    if (!res.ok) throw new Error(res.status === 404 ? "arquivo não encontrado" : proxyMessage(res.status));
    return URL.createObjectURL(await res.blob());
  },
  // Respostas rápidas (da equipe e pessoais) + variáveis. O servidor resolve o
  // texto: `ticketQuickReply` com os dados do ticket, `quickReplyPreview` com exemplo.
  quickReplies: (saas) => req("GET", `/api/support/quick-replies?saas=${encodeURIComponent(saas)}`),
  quickReplyCreate: (body) => req("POST", "/api/support/quick-replies", body),
  quickReplyUpdate: (id, patch) => req("PATCH", `/api/support/quick-replies/${encodeURIComponent(id)}`, patch),
  quickReplyDelete: (id) => req("DELETE", `/api/support/quick-replies/${encodeURIComponent(id)}`),
  quickReplyPreview: (saas, body) => req("POST", "/api/support/quick-replies/preview", { saas, body }),
  ticketQuickReply: (ticketId, qrId) => req("POST", `/api/tickets/${encodeURIComponent(ticketId)}/quick-replies/${encodeURIComponent(qrId)}/render`, {}),
  supportSettings: (saas) => req("GET", `/api/support/settings/${encodeURIComponent(saas)}`),
  supportSettingsSave: (saas, body) => req("PUT", `/api/support/settings/${encodeURIComponent(saas)}`, body),
  supportHermesReread: (saas) => req("POST", `/api/support/settings/${encodeURIComponent(saas)}/hermes/reread`),
  // Espelho com o Linear: catálogo pra tela de configuração (times, projetos e
  // colunas do fluxo) e as ações de um ticket (mandar agora, vincular a uma
  // issue que já existe, desvincular).
  linearCatalog: () => req("GET", "/api/support/linear/catalog"),
  ticketLinear: (id) => req("GET", `/api/tickets/${encodeURIComponent(id)}/linear`),
  ticketLinearSync: (id, issue = "") => req("POST", `/api/tickets/${encodeURIComponent(id)}/linear`, issue ? { issue } : {}),
  ticketLinearUnlink: (id) => req("DELETE", `/api/tickets/${encodeURIComponent(id)}/linear`),
  // Hermes no ticket: retrato + permissões (sem chamar o Linear) e as ações do
  // guia (aprovar, ajuste, recusar, responder, desistir, reverter, passar para
  // o time, entregar ao Hermes).
  ticketHermes: (id) => req("GET", `/api/tickets/${encodeURIComponent(id)}/hermes`),
  ticketHermesAction: (id, body) => req("POST", `/api/tickets/${encodeURIComponent(id)}/hermes`, body),
  supportAgents: () => req("GET", "/api/support/agents"),
  supportAgentSave: (id, body) => req("PUT", `/api/support/agents/${encodeURIComponent(id)}`, body),
  notifications: (unread = false) => req("GET", `/api/notifications${unread ? "?unread=1" : ""}`),
  notificationsRead: (body) => req("POST", "/api/notifications/read", body),
  notificationsClear: (body) => req("POST", "/api/notifications/clear", body),
  // Foto anexada a uma TAREFA → asset servido em /public/tasks/:id; a URL vai
  // no campo task.photo. Mesmo desenho do activityAsset abaixo.
  taskAsset: async (blob, name = "anexo.png") => {
    const fd = new FormData();
    fd.append("file", blob, name);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/tasks/asset`, {
      method: "POST", headers: auth, body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = "";
      try { msg = JSON.parse(text).error || ""; } catch { /* HTML do proxy */ }
      throw new Error(msg || `upload falhou (${res.status})`);
    }
    return res.json();
  },
  // Foto anexada ao toque (print da conversa) → asset servido em
  // /public/activities/:id; a URL vai em activity.meta.photo.
  activityAsset: async (blob, name = "anexo.png") => {
    const fd = new FormData();
    fd.append("file", blob, name);
    const auth = authHeaders(await freshToken());
    const res = await fetch(`${BASE}/api/activities/asset`, {
      method: "POST", headers: auth, body: fd,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let msg = "";
      try { msg = JSON.parse(text).error || ""; } catch { /* HTML do proxy */ }
      const err = new Error(msg || proxyMessage(res.status));
      err.status = res.status;
      throw err;
    }
    return res.json();
  },
  // Métricas reais de funil (conversão/tempo por etapa, perdas, SLA de 1º toque).
  funnelAnalytics: (saas, { since, until } = {}) => {
    const q = new URLSearchParams();
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    return req("GET", `/api/funnel/${saas}${q.toString() ? `?${q}` : ""}`);
  },
  // Pace mensal de caixa: faturas pagas → meta diária por papel do funil.
  pipelinePace: (saas) => req("GET", `/api/pipeline-pace/${encodeURIComponent(saas)}`),
  // Meta de uma JANELA qualquer (mês passado, semana, dia) — a faixa da Visão
  // geral seguindo o filtro do topo; meta repartida pelos dias úteis.
  paceWindow: (saas, { since, until }) =>
    req("GET", `/api/pipeline-pace/${encodeURIComponent(saas)}/window?since=${since}&until=${until}`),
  // Placar por pessoa/papel (SDR/closer/CS) — cockpit de gestão da Visão geral.
  scoreboard: (saas, { since, until, prevSince, prevUntil } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ since, until, prevSince, prevUntil })) if (v) q.set(k, v);
    return req("GET", `/api/scoreboard/${saas}${q.toString() ? `?${q}` : ""}`);
  },
  // Fila de colheita de indicação (aba Indicações da tela Clientes): a quem
  // pedir hoje, ordenado pelo que a Lever vendeu na conta do cliente nos
  // últimos 30 dias. `referralAsk` registra o pedido (tarefa + carimbo).
  referralQueue: (saas) => req("GET", `/api/referrals/queue?saas=${encodeURIComponent(saas || "")}`),
  referralAsk: (body) => req("POST", "/api/referrals/ask", body),
  // NPS: pede a nota agora (e-mail sozinho, WhatsApp dentro da janela de 24h,
  // senão vira tarefa com o texto pronto pro dono da conta).
  npsAsk: (id) => req("POST", `/api/customers/${id}/nps/ask`, {}),
  // Resultados do cliente (bloco da ficha): o número vivo do banco do produto
  // (R$ que os anúncios da Lever venderam em 30 dias) + os últimos relatórios.
  customerResults: (id) => req("GET", `/api/customers/${id}/results`),
  customerReportSend: (id) => req("POST", `/api/customers/${id}/report/send`, {}),
  // Cases (prova social): rascunho a partir do cliente, edição pelo CRUD
  // genérico e o gate de publicação (422 devolve o que falta).
  caseFromCustomer: (customer) => req("POST", "/api/cases/from-customer", { customer }),
  casePublish: (id, pub = true) => req("POST", `/api/cases/${id}/publish`, { public: pub }),
  // Extrato mensal da remuneração (admin): o que cada mês fechado registrou.
  compMonths: (saas, months = 6) => req("GET", `/api/comp/months/${encodeURIComponent(saas)}?months=${months}`),
  compMonthClose: (saas, month) => req("POST", `/api/comp/months/${encodeURIComponent(saas)}/${month}/close`, {}),
  // Análise de Desempenho: objeções por closer na janela, produção do social
  // (feed/stories) e os registros manuais do dia (social selling/criativos).
  desempenho: (saas, { since, until } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ since, until })) if (v) q.set(k, v);
    return req("GET", `/api/desempenho/${encodeURIComponent(saas)}${q.toString() ? `?${q}` : ""}`);
  },
  // Registro do dia: { user?, day?, socialSelling?, creatives?, inc: { socialSelling?, creatives? }, note? }
  desempenhoLog: (saas, body = {}) => req("POST", `/api/desempenho/${encodeURIComponent(saas)}/log`, body),
  // Catálogo id → nome (campanha/conjunto/anúncio) pro bloco de atribuição.
  marketingAttribution: (saas) => req("GET", `/api/marketing/${saas}/attribution`),
  // Variante de welcome por IA (insight "welcome fraca" → aplicar).
  suggestWelcome: (formId, body = {}) => req("POST", `/api/forms/${formId}/suggest-welcome`, body),
  // Breakdown por placement (plataforma × posição), ao vivo da Meta.
  marketingPlacements: (saas, { since, until } = {}) => {
    const q = new URLSearchParams();
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    return req("GET", `/api/marketing/${saas}/placements${q.toString() ? `?${q}` : ""}`);
  },
  // Equipe: etiquetas de papel (sdr/closer/integrator), criação e reset de senha.
  updateUser: (id, patch) => req("PATCH", `/api/auth/users/${id}`, patch),
  // LeverId (identidade central): liga pelo e-mail de trabalho (usa a conta
  // que já existe ou cria uma) e desliga (tira o staff; a conta continua).
  linkIdentity: (id, email) => req("POST", `/api/auth/users/${id}/identity`, { email }),
  unlinkIdentity: (id) => req("DELETE", `/api/auth/users/${id}/identity`),
  // E-mail "defina sua senha" do LeverId; o link volta a este cockpit.
  sendIdentityPasswordEmail: (id) => req("POST", `/api/auth/users/${id}/identity/password-email`, { redirectTo: `${location.origin}/` }),
  // Desfaz um fechamento errado: remove cliente/assinatura/faturas automáticas
  // e devolve o card pro funil (409 se houver dinheiro real do Mercado Pago).
  customerRevertWin: (id) => req("POST", `/api/customers/${id}/revert-win`),
  // Cancela a VENDA de um negócio (perda sozinha mantém a venda, é churn):
  // { stage, lostReason, lostNote } move junto; sem stage, só cancela.
  cancelLeadSale: (id, body = {}) => req("POST", `/api/leads/${id}/cancel-sale`, body),
  // Churn: registra a SAÍDA do cliente (endedAt + motivo; cancela as
  // assinaturas em aberto, espelhando no MP) e o desfazer da marcação.
  customerChurn: (id, body = {}) => req("POST", `/api/customers/${id}/churn`, body),
  customerUnchurn: (id) => req("POST", `/api/customers/${id}/unchurn`),
  // Upsell: venda extra pra cliente atual (item, valor, avulso ou acréscimo na
  // mensalidade, pago / a receber / link do MP, quem vendeu). Devolve a fatura,
  // o cliente atualizado e o link quando gerado.
  customerUpsell: (id, body = {}) => req("POST", `/api/customers/${id}/upsell`, body),
  // Blog SEO (routes.blog.js): redação por produto. Lista sem body + contagens +
  // regras/estado do motor; o post inteiro vem por id.
  blog: (saas, status) => req("GET", `/api/blog/${encodeURIComponent(saas)}${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  blogPost: (saas, id) => req("GET", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}`),
  blogSettings: (saas) => req("GET", `/api/blog/${encodeURIComponent(saas)}/settings`),
  blogSaveRules: (saas, rules) => req("PATCH", `/api/blog/${encodeURIComponent(saas)}/settings`, { rules }),
  blogMine: (saas, body = {}) => req("POST", `/api/blog/${encodeURIComponent(saas)}/pautas`, body),
  blogNewPauta: (saas, body) => req("POST", `/api/blog/${encodeURIComponent(saas)}/posts`, body),
  blogDraft: (saas, id, force = false) => req("POST", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}/draft${force ? "?force=1" : ""}`, {}),
  blogUpdate: (saas, id, patch) => req("PATCH", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}`, patch),
  // action: approve | unschedule | publish | unpublish | archive | restore
  blogAction: (saas, id, action, body = {}) => req("POST", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}/${action}`, body),
  blogRevise: (saas, id, instruction) => req("POST", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}/revise`, { instruction }),
  blogDelete: (saas, id) => req("DELETE", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}`),
  blogTick: (saas) => req("POST", `/api/blog/${encodeURIComponent(saas)}/tick`, {}),
  blogDigest: (saas) => req("GET", `/api/blog/${encodeURIComponent(saas)}/digest`),
  blogPreviewUrl: (saas, id) => req("GET", `/api/blog/${encodeURIComponent(saas)}/posts/${encodeURIComponent(id)}/preview-url`),
  createUser: ({ name, password, roles }) => req("POST", "/api/auth/users", { name, password, ...(roles ? { roles } : {}) }),
  // Remove um usuário do time. force=true remove mesmo com leads atribuídos (409 sem force).
  removeUser: (id, force = false) => req("DELETE", `/api/auth/users/${id}${force ? "?force=1" : ""}`),
};
