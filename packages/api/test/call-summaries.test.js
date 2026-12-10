// Resumo de call — cliente Claude (structured output), leitura de transcrição
// do Meet, orquestrador (activity + GPS + dedup) e rota. Tudo offline.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";

const { registerRoutes } = await import("../src/routes.js");
const { makeGoogle } = await import("../src/google/google.js");
const { makeAnthropic } = await import("../src/integrations/anthropic.js");
const { makeCallSummarizer, formatSummaryText, markAttendance, NO_SHOW_MARK } = await import("../src/calls/call-summaries.js");
// system pode vir como string ou como blocos (cache de prompt, 17/09)
const sysOf = (b) => (typeof b?.system === "string" ? b.system : (Array.isArray(b?.system) ? b.system.map((x) => x?.text || "").join("\n") : ""));


const SUMMARY = {
  resumo: "Ana quer operar 3 contas no ML sem risco de banimento e curtiu a demo.",
  temperatura: "quente",
  temperaturaPorque: "pediu proposta na própria call",
  retomada: { combinado: "Enviar proposta até sexta.", objecoes: "Preço, tratado com economia operacional.", beneficios: "Economizar na operação das três contas." },
  dores: ["medo de banimento por vincular contas"],
  objecoes: [{ objecao: "preço acima do esperado", comoFoiTratada: "mostrou economia vs contratar operador", resolvida: true }],
  compromissos: ["enviar proposta até sexta"],
  followup: { quando: "2099-01-05T10:00", nota: "cobrar leitura da proposta", whatsapp: "Oi Ana! Te mandei a proposta com o plano de 3 contas. Consegue olhar até amanhã?" },
};

function makeAnthropicFetch(summary = SUMMARY) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return {
      status: 200,
      json: async () => ({
        model: "claude-opus-4-8",
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(summary) }],
        usage: { input_tokens: 1000, output_tokens: 300 },
      }),
    };
  };
  f.calls = calls;
  return f;
}

// Google fake pro orquestrador (o client real é testado à parte, abaixo)
const fakeGoogle = (transcript) => ({
  connected: async () => true,
  fetchTranscript: async () => transcript,
});
const TRANSCRIPT = {
  text: "Leo: Oi Ana, tudo bem?\nAna: Tudo! Queria entender o multi-contas.",
  startTime: "2026-07-12T15:00:00Z",
  endTime: "2026-07-12T15:40:00Z",
  recordingUrl: "https://drive.google.com/file/d/f123/view",
};

test("anthropic client: manda opus-4-8 + structured output e devolve o resumo parseado", async () => {
  const f = makeAnthropicFetch();
  const a = makeAnthropic({ fetch: f, apiKey: "sk-test" });
  assert.equal(a.configured(), true);

  const { summary } = await a.summarizeCall({ transcript: "Leo: oi\nAna: oi", lead: { name: "Ana" }, today: "12/07/2026 20:00" });
  assert.equal(summary.temperatura, "quente");
  assert.deepEqual(summary.retomada, SUMMARY.retomada);

  const req = f.calls[0];
  assert.equal(req.init.headers["x-api-key"], "sk-test");
  assert.equal(req.body.model, "claude-opus-4-8");
  assert.deepEqual(req.body.thinking, { type: "adaptive" });
  assert.equal(req.body.output_config.format.type, "json_schema");
  assert.equal(req.body.output_config.format.schema.properties.temperatura.enum.length, 3);
  assert.ok(req.body.output_config.format.schema.required.includes("retomada"));
  assert.deepEqual(req.body.output_config.format.schema.properties.retomada.required, ["combinado", "objecoes", "beneficios"]);
  assert.ok(sysOf(req.body).includes("travessão")); // regra de copy do Leo no prompt
  assert.ok(req.body.messages[0].content.includes("Transcrição da call"));

  assert.equal(makeAnthropic({}).configured(), false);
});

test("openrouter: chave sk-or-* muda endpoint/formato sozinha e parseia (até com cerca de código)", async () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return {
      status: 200,
      json: async () => ({
        model: "openai/gpt-5.6-luna",
        choices: [{ message: { content: "```json\n" + JSON.stringify(SUMMARY) + "\n```" } }],
        usage: { prompt_tokens: 1000, completion_tokens: 300 },
      }),
    };
  };
  const a = makeAnthropic({ fetch: f, apiKey: "sk-or-v1-teste" });
  assert.equal(a.provider, "openrouter");
  assert.equal(a.model, "openai/gpt-5.6-luna");

  const { summary } = await a.summarizeCall({ transcript: "Leo: oi", lead: { name: "Ana" } });
  assert.equal(summary.temperatura, "quente");
  assert.deepEqual(summary.retomada, SUMMARY.retomada);

  const req = calls[0];
  assert.ok(req.url.includes("openrouter.ai/api/v1/chat/completions"));
  assert.equal(req.init.headers.authorization, "Bearer sk-or-v1-teste");
  assert.equal(req.body.response_format.type, "json_schema");
  assert.equal(req.body.response_format.json_schema.strict, true);
  assert.equal(req.body.messages[0].role, "system");
  assert.ok(req.body.messages[0].content.includes("SOMENTE com o JSON"));
  assert.equal(req.body.thinking, undefined); // formato OpenAI, sem campos da Anthropic

  // erro do OpenRouter vira mensagem legível
  const fErr = async () => ({ status: 402, json: async () => ({ error: { message: "Insufficient credits" } }) });
  await assert.rejects(
    () => makeAnthropic({ fetch: fErr, apiKey: "sk-or-v1-x" }).summarizeCall({ transcript: "x" }),
    /OpenRouter -> 402: Insufficient credits/,
  );
});

test("google.fetchTranscript: monta o texto com nomes + link da gravação; null enquanto processa", async () => {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    const ok = (body) => ({ status: 200, json: async () => body });
    if (u.includes("oauth2.googleapis.com/token")) return ok({ access_token: "at", expires_in: 3600 });
    if (u.includes("/v2/spaces/abc-defg-hij")) return ok({ name: "spaces/sp123" });
    if (u.includes("/v2/conferenceRecords?")) {
      return ok({ conferenceRecords: [
        { name: "conferenceRecords/cr0", startTime: "2026-07-10T10:00:00Z", endTime: "2026-07-10T10:30:00Z" },
        { name: "conferenceRecords/cr1", startTime: "2026-07-12T15:00:00Z", endTime: "2026-07-12T15:40:00Z" },
      ] });
    }
    if (u.includes("conferenceRecords/cr1/transcripts/t1/entries")) {
      return ok({ transcriptEntries: [
        { participant: "conferenceRecords/cr1/participants/p1", text: "Oi Ana, tudo bem?" },
        { participant: "conferenceRecords/cr1/participants/p2", text: "Tudo! Queria entender o multi-contas." },
      ] });
    }
    if (u.includes("conferenceRecords/cr1/transcripts")) return ok({ transcripts: [{ name: "conferenceRecords/cr1/transcripts/t1", state: "ENDED" }] });
    if (u.includes("conferenceRecords/cr1/participants")) {
      return ok({ participants: [
        { name: "conferenceRecords/cr1/participants/p1", signedinUser: { displayName: "Leo" } },
        { name: "conferenceRecords/cr1/participants/p2", anonymousUser: { displayName: "Ana" } },
      ] });
    }
    if (u.includes("conferenceRecords/cr1/recordings")) return ok({ recordings: [{ driveDestination: { file: "f123" } }] });
    return ok({});
  };
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "x@y.z" });
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });

  const t = await g.fetchTranscript("abc-defg-hij");
  assert.equal(t.text, "Leo: Oi Ana, tudo bem?\nAna: Tudo! Queria entender o multi-contas.");
  assert.equal(t.recordingUrl, "https://drive.google.com/file/d/f123/view");
  assert.equal(t.endTime, "2026-07-12T15:40:00Z"); // pegou o record MAIS RECENTE encerrado

  // transcrição ainda processando -> null (sem erro)
  const f2 = async (url) => {
    const u = String(url);
    const ok = (body) => ({ status: 200, json: async () => body });
    if (u.includes("token")) return ok({ access_token: "at", expires_in: 3600 });
    if (u.includes("/v2/spaces/")) return ok({ name: "spaces/sp123" });
    if (u.includes("/v2/conferenceRecords?")) return ok({ conferenceRecords: [{ name: "conferenceRecords/cr1", endTime: "2026-07-12T15:40:00Z" }] });
    if (u.includes("/transcripts")) return ok({ transcripts: [{ name: "t1", state: "STARTED" }] });
    return ok({});
  };
  const g2 = makeGoogle({ fetch: f2, clientId: "cid", clientSecret: "sec", repo });
  assert.equal(await g2.fetchTranscript("abc-defg-hij"), null);
});

test("summarizer: activity na timeline, follow-up no GPS, dedup e force", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  await repo.create("leads", {
    id: "le1", saas: "leverads", name: "Ana", stage: "Call agendada",
    callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1", meetScheduledAt: "2026-07-12T18:00:00.000Z",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { info() {}, warn() {} } });

  const r = await w.summarizeLead("le1");
  assert.equal(r.ok, true);
  assert.equal(r.summary.temperatura, "quente");

  const lead = await repo.get("leads", "le1");
  assert.equal(lead.callSummaryFor, "ev1");
  assert.equal(lead.nextActionAt, new Date("2099-01-05T10:00:00-03:00").toISOString());
  assert.equal(lead.nextActionNote, "cobrar leitura da proposta");

  const act = (await repo.list("activities")).find((a) => a.meta?.event === "call_summary");
  assert.ok(act, "activity do resumo existe");
  assert.ok(act.text.includes("temperatura: quente"));
  assert.ok(act.text.includes("preço acima do esperado"));
  assert.ok(!act.text.includes("—"), "resumo sem travessão");
  assert.equal(act.meta.recordingUrl, TRANSCRIPT.recordingUrl);

  // dedup: mesma call não resume duas vezes; force re-roda
  assert.deepEqual(await w.summarizeLead("le1"), { ok: false, reason: "already_done" });
  assert.equal((await w.summarizeLead("le1", { force: true })).ok, true);

  // transcrição indisponível -> reason estável (poller re-tenta depois)
  const w2 = makeCallSummarizer({ repo: repo, google: fakeGoogle(null), anthropic, log: { warn() {} } });
  await repo.create("leads", { id: "le2", saas: "leverads", name: "Bia", callUrl: "https://meet.google.com/zzz-zzzz-zzz" });
  assert.deepEqual(await w2.summarizeLead("le2"), { ok: false, reason: "transcript_not_ready" });
});

test("tick: pega só call encerrada e ainda sem resumo; rota POST /call-summary responde", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  const past = new Date(Date.now() - 2 * 3600_000).toISOString();
  const future = new Date(Date.now() + 2 * 3600_000).toISOString();
  await repo.create("leads", { id: "l-done", saas: "leverads", name: "A", callUrl: "https://meet.google.com/aaa-aaaa-aaa", meetEventId: "e1", meetScheduledAt: past, callSummaryFor: "e1" });
  await repo.create("leads", { id: "l-fresh", saas: "leverads", name: "B", callUrl: "https://meet.google.com/bbb-bbbb-bbb", meetEventId: "e2", meetScheduledAt: past });
  await repo.create("leads", { id: "l-futura", saas: "leverads", name: "C", callUrl: "https://meet.google.com/ccc-cccc-ccc", meetEventId: "e3", meetScheduledAt: future });

  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { info() {}, warn() {} } });
  const res = await w.tick();
  assert.deepEqual(res, { scanned: 1, summarized: 1 }); // só a l-fresh
  assert.equal((await repo.get("leads", "l-fresh")).callSummaryFor, "e2");
  assert.equal((await repo.get("leads", "l-futura")).callSummaryFor, undefined);

  // rota completa (guards + sucesso)
  const app = Fastify();
  registerRoutes(app, repo, {
    google: { ...fakeGoogle(TRANSCRIPT), configured: () => true, account: async () => "x@y.z" },
    anthropic,
  });
  await repo.create("leads", { id: "l-rota", saas: "leverads", name: "D", callUrl: "https://meet.google.com/ddd-dddd-ddd", meetEventId: "e4" });
  const ok = (await app.inject({ method: "POST", url: "/api/leads/l-rota/call-summary" })).json();
  assert.equal(ok.ok, true);
  const semMeet = await repo.create("leads", { id: "l-sem", saas: "leverads", name: "E" });
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/l-sem/call-summary" })).json().reason, "no_meet");
  assert.equal((await app.inject({ method: "POST", url: "/api/leads/nao-existe/call-summary" })).statusCode, 404);
  await app.close();
  void semMeet;
  void formatSummaryText;
});

// A Meet API LANÇA em 4xx (API desabilitada no Cloud, sala de outra conta,
// escopo faltando). Antes a exceção subia e matava o fallback do Drive: a call
// ficava pra sempre sem resumo (aconteceu com a integração do Cristiano em
// 20/07). Agora o erro dela vira diagnóstico e o Drive segue sendo tentado.
test("transcrição: Meet API lançando não mata o fallback do Drive", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  await repo.create("leads", {
    id: "le9", saas: "leverads", name: "Cristiano", stage: "Integração",
    integrationCallUrl: "https://meet.google.com/sxj-tzvx-hud",
    integrationMeetEventId: "ev9", integrationScheduledAt: "2026-07-20T14:00:00.000Z",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const boom = () => { throw new Error("Meet API spaces/sxj-tzvx-hud -> 403: SERVICE_DISABLED"); };

  // Drive salva o dia: mesmo com a Meet API explodindo, o resumo sai.
  const w = makeCallSummarizer({
    repo, anthropic, log: { info() {}, warn() {} },
    google: { connected: async () => true, fetchTranscript: boom, fetchTranscriptFromDrive: async () => TRANSCRIPT },
  });
  const ok = await w.summarizeLead("le9", { kind: "integracao" });
  assert.equal(ok.ok, true, "fallback do Drive rodou mesmo com a Meet API lançando");
  assert.equal((await repo.get("leads", "le9")).integrationSummaryFor, "ev9");

  // Nenhum caminho traz a transcrição: os DOIS motivos aparecem no detail.
  await repo.create("leads", {
    id: "le10", saas: "leverads", name: "Outro", stage: "Integração",
    integrationCallUrl: "https://meet.google.com/aaa-bbbb-ccc",
    integrationMeetEventId: "ev10", integrationScheduledAt: "2026-07-20T14:00:00.000Z",
  });
  const w2 = makeCallSummarizer({
    repo, anthropic, log: { info() {}, warn() {} },
    google: { connected: async () => true, fetchTranscript: boom, fetchTranscriptFromDrive: async () => null },
  });
  const no = await w2.summarizeLead("le10", { kind: "integracao" });
  assert.equal(no.reason, "transcript_not_ready");
  assert.match(no.detail, /meet: .*SERVICE_DISABLED/);
  assert.match(no.detail, /drive: /);
});

// Sala ESQUECIDA ABERTA: o Google só fecha gravação/transcrição quando o último
// participante sai, então enquanto houver conferência ativa não existe
// transcrição pra buscar. Foi o que segurou a integração do Cristiano (20/07):
// a tela dizia "não está pronta" quando o certo era "encerre a sala".
test("sala aberta vira reason próprio (call_in_progress), não transcript_not_ready", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  await repo.create("leads", {
    id: "le11", saas: "leverads", name: "Cristiano", stage: "Integração",
    integrationCallUrl: "https://meet.google.com/sxj-tzvx-hud",
    integrationMeetEventId: "ev11", integrationScheduledAt: "2026-07-20T14:00:00.000Z",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({
    repo, anthropic, log: { info() {}, warn() {} },
    google: {
      connected: async () => true,
      fetchTranscript: async () => ({ live: true, startTime: "2026-07-20T14:00:00Z" }),
      fetchTranscriptFromDrive: async () => null, // Doc só nasce quando a call fecha
    },
  });
  const r = await w.summarizeLead("le11", { kind: "integracao" });
  assert.equal(r.reason, "call_in_progress");
  assert.match(r.detail, /sala do Meet ainda está aberta/i);
  // Nada é gravado no lead: quando a sala fechar, o poller resume de verdade.
  assert.equal((await repo.get("leads", "le11")).integrationSummaryFor, undefined);
});

// Sala aberta com a conta conectada FORA da call: ela organiza mas não
// participa, e a Meet API só lista conferenceRecords pra quem participou (PR
// #206) — a lista vem vazia mesmo com gente na sala. O sinal confiável é o
// `activeConference` do SPACE, que a conta lê por ser dona.
test("google.fetchTranscript: activeConference no space marca sala aberta mesmo sem conferenceRecords", async () => {
  const { makeGoogle } = await import("../src/google/google.js");
  const f = async (url) => {
    const u = String(url);
    const ok = (body) => ({ status: 200, json: async () => body });
    if (u.includes("oauth2.googleapis.com/token")) return ok({ access_token: "at", expires_in: 3600 });
    if (u.includes("/v2/spaces/sxj-tzvx-hud")) {
      return ok({ name: "spaces/sp9", activeConference: { conferenceRecord: "conferenceRecords/live1" } });
    }
    if (u.includes("/v2/conferenceRecords?")) return ok({ conferenceRecords: [] }); // vazio: a conta não participou
    return ok({});
  };
  const repo = { get: async () => ({ id: "google_oauth", refreshToken: "rt" }), update: async () => {}, create: async () => {} };
  const g = makeGoogle({ fetch: f, repo, clientId: "cid", clientSecret: "cs", redirectUri: "https://x/cb" });
  const t = await g.fetchTranscript("sxj-tzvx-hud");
  assert.equal(t?.live, true, "sala aberta detectada pelo activeConference");
});

// endActiveConference: sala já fechada devolve 400 FAILED_PRECONDITION (não
// 404). Antes isso virava throw -> a rota respondia 502 e o proxy da
// hospedagem trocava o corpo pela página de erro dele (HTML "Not Found"), como
// o Leo viu no lead do Cristiano. Agora vira diagnóstico "sem conferência ativa".
test("google.endActiveConference: 400 FAILED_PRECONDITION vira no_active_conference, não erro", async () => {
  const { makeGoogle } = await import("../src/google/google.js");
  const f = async (url) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) return { status: 200, json: async () => ({ access_token: "at", expires_in: 3600 }) };
    if (u.includes(":endActiveConference")) return {
      status: 400,
      text: async () => JSON.stringify({ error: { code: 400, status: "FAILED_PRECONDITION", message: "There is no active conference." } }),
    };
    return { status: 200, json: async () => ({}) };
  };
  const repo = { get: async () => ({ id: "google_oauth", refreshToken: "rt" }), update: async () => {}, create: async () => {} };
  const g = makeGoogle({ fetch: f, repo, clientId: "cid", clientSecret: "cs", redirectUri: "https://x/cb" });
  const r = await g.endActiveConference("sxj-tzvx-hud");
  assert.deepEqual(r, { ended: false, reason: "no_active_conference" });
});

// ── Follow-up marcado manda no GPS (Leo, 25/08/2026) ────────────────────────
// A agenda desenhava DUAS pílulas de follow-up pro mesmo lead: o closer marcava
// o horário (followupAt + nextActionAt iguais) e o resumo por IA sobrescrevia o
// nextActionAt com a hora SUGERIDA, desalinhando os dois. `appointmentAt` não
// conhecia a etapa de follow-up e devolvia "" ali, então a sugestão sempre
// vencia. Casos reais em produção: Wanderley, Rood e Yuri.
const FUNIL_FUP = [
  { stage: "Call agendada", kind: "call", conv: 1 },
  { stage: "Follow-up", kind: "followup", conv: 1 },
];

test("follow-up JÁ marcado pelo closer vence a sugestão da IA (só a nota entra)", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNIL_FUP });
  await repo.create("leads", {
    id: "le1", saas: "leverads", name: "Wanderley", stage: "Follow-up",
    callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1",
    followupAt: "2099-01-09", nextActionAt: "2099-01-09T03:00:00.000Z",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { info() {}, warn() {} } });
  assert.equal((await w.summarizeLead("le1")).ok, true);

  const lead = await repo.get("leads", "le1");
  // O GPS ficou no dia marcado (09/01, follow-up é só dia desde 05/10/2026),
  // não na sugestão da IA (05/01).
  assert.equal(lead.nextActionAt, "2099-01-09T03:00:00.000Z");
  assert.equal(lead.followupAt, "2099-01-09");
  // A nota da IA entra do mesmo jeito: é onde está o valor.
  assert.equal(lead.nextActionNote, "cobrar leitura da proposta");
});

test("sem follow-up marcado, o DIA sugerido pela IA vira o do próximo contato", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNIL_FUP });
  await repo.create("leads", {
    id: "le1", saas: "leverads", name: "Sem horário", stage: "Follow-up",
    callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1", followupAt: "",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { info() {}, warn() {} } });
  assert.equal((await w.summarizeLead("le1")).ok, true);
  const lead = await repo.get("leads", "le1");
  assert.equal(lead.followupAt, "2099-01-05");
  assert.equal(lead.nextActionAt, "2099-01-05T03:00:00.000Z");
});

test("follow-up de um dia que JÁ PASSOU não segura o GPS (o dia sugerido volta a valer)", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNIL_FUP });
  await repo.create("leads", {
    id: "le1", saas: "leverads", name: "Passado", stage: "Follow-up",
    callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1",
    followupAt: "2020-01-02", nextActionAt: "2020-01-02T03:00:00.000Z",
  });
  const anthropic = makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { info() {}, warn() {} } });
  assert.equal((await w.summarizeLead("le1")).ok, true);
  const lead = await repo.get("leads", "le1");
  assert.equal(lead.followupAt, "2099-01-05");
  assert.equal(lead.nextActionAt, "2099-01-05T03:00:00.000Z");
});

// ── O vídeo da call chega depois do resumo (03/12/2026) ──
const DOC = "https://docs.google.com/document/d/doc1/view";
const VIDEO = "https://drive.google.com/file/d/rec1/view";
async function recordingRepo() {
  const repo = makeMemRepo();
  await repo.create("leads", { id: "le1", saas: "leverads", name: "Ana", callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1", integrationCallUrl: "https://meet.google.com/int-egra-cao", integrationMeetEventId: "evInt" });
  const act = (id, at, meta) => repo.create("activities", { id, saas: "leverads", lead: "le1", type: "system", at, text: "Resumo", meta: { event: "call_summary", summary: { resumo: "x" }, ...meta } });
  return { repo, act };
}
const recordingGoogle = (videos) => {
  const asked = [];
  return { asked, connected: async () => true, findRecording: async (args) => { asked.push(args); return videos[args.eventId] || ""; } };
};
const NOW = Date.parse("2026-12-03T15:00:00Z");

test("refreshRecordings: troca o Doc pelo vídeo quando o Google termina a gravação e guarda o Doc em transcriptUrl", async () => {
  const { repo, act } = await recordingRepo();
  await act("a-doc", "2026-12-03T13:00:00.000Z", { kind: "call", meetEventId: "ev1", recordingUrl: DOC });
  await act("a-sem-link", "2026-12-02T20:00:00.000Z", { kind: "integracao", meetEventId: "evInt", recordingUrl: "" });
  await act("a-ja-video", "2026-12-03T12:00:00.000Z", { kind: "call", meetEventId: "evOutro", recordingUrl: "https://drive.google.com/file/d/ok/view" });
  await act("a-velha", "2026-11-20T12:00:00.000Z", { kind: "call", meetEventId: "evVelho", recordingUrl: DOC });
  await repo.create("activities", { id: "a-etapa", saas: "leverads", lead: "le1", type: "stage", at: "2026-12-03T13:00:00.000Z", meta: {} });
  const google = recordingGoogle({ ev1: VIDEO, evInt: "https://drive.google.com/file/d/recInt/view" });
  const w = makeCallSummarizer({ repo, google, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });

  assert.deepEqual(await w.refreshRecordings({ now: NOW }), { pending: 2, checked: 2, found: 2 });
  const doc = await repo.get("activities", "a-doc");
  assert.equal(doc.meta.recordingUrl, VIDEO);
  assert.equal(doc.meta.transcriptUrl, DOC);
  assert.deepEqual(doc.meta.summary, { resumo: "x" }); // o resto do resumo fica como estava
  const semLink = await repo.get("activities", "a-sem-link");
  assert.equal(semLink.meta.recordingUrl, "https://drive.google.com/file/d/recInt/view");
  assert.equal(semLink.meta.transcriptUrl, undefined);
  // a sala só entra como pista quando o resumo é da call atual do lead
  assert.deepEqual(google.asked.find((a) => a.eventId === "ev1"), { eventId: "ev1", code: "abc-defg-hij" });
  assert.deepEqual(google.asked.find((a) => a.eventId === "evInt"), { eventId: "evInt", code: "int-egra-cao" });
  // fora da janela de 3 dias e quem já aponta para um vídeo não são tocados
  assert.equal((await repo.get("activities", "a-velha")).meta.recordingUrl, DOC);
  assert.equal(google.asked.length, 2);
  // nada mais a fazer no passe seguinte
  assert.deepEqual(await w.refreshRecordings({ now: NOW + 600_000 }), { pending: 0, checked: 0, found: 0 });
});

test("refreshRecordings: vídeo que ainda não existe é conferido de novo só depois de meia hora", async () => {
  const { repo, act } = await recordingRepo();
  await act("a-doc", "2026-12-03T13:00:00.000Z", { kind: "call", meetEventId: "ev1", recordingUrl: DOC });
  const videos = {};
  const google = recordingGoogle(videos);
  const w = makeCallSummarizer({ repo, google, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });

  assert.deepEqual(await w.refreshRecordings({ now: NOW }), { pending: 1, checked: 1, found: 0 });
  assert.equal((await repo.get("activities", "a-doc")).meta.recordingUrl, DOC); // sem vídeo, o link de antes fica
  videos.ev1 = VIDEO;
  assert.deepEqual(await w.refreshRecordings({ now: NOW + 10 * 60_000 }), { pending: 1, checked: 0, found: 0 });
  assert.deepEqual(await w.refreshRecordings({ now: NOW + 31 * 60_000 }), { pending: 1, checked: 1, found: 1 });
  assert.equal((await repo.get("activities", "a-doc")).meta.recordingUrl, VIDEO);
});

test("refreshRecording: tenta a conta de quem organizou e depois a do time; o ensaio não grava; link que não é vídeo do Drive é recusado", async () => {
  const { repo, act } = await recordingRepo();
  await repo.update("leads", "le1", { meetOrganizer: "u-vini" });
  const a = await act("a-doc", "2026-12-03T13:00:00.000Z", { kind: "call", meetEventId: "ev1", recordingUrl: DOC });
  const order = [];
  const team = { connected: async () => true, findRecording: async () => { order.push("time"); return VIDEO; }, forUser: () => ({ findRecording: async () => { order.push("organizador"); return ""; } }) };
  const googleUser = { connectedFor: async (id) => id === "u-vini" };
  const w = makeCallSummarizer({ repo, google: team, googleUser, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });

  assert.deepEqual(await w.refreshRecording(a, { dryRun: true }), { found: true, url: VIDEO });
  assert.deepEqual(order, ["organizador", "time"]);
  assert.equal((await repo.get("activities", "a-doc")).meta.recordingUrl, DOC); // ensaio
  assert.deepEqual(await w.refreshRecording(a), { found: true, url: VIDEO });
  assert.equal((await repo.get("activities", "a-doc")).meta.recordingUrl, VIDEO);

  // um Doc devolvido no lugar do vídeo não substitui nada
  const b = await act("a-doc2", "2026-12-03T13:10:00.000Z", { kind: "call", meetEventId: "ev1", recordingUrl: "" });
  const soDoc = makeCallSummarizer({ repo, google: { connected: async () => true, findRecording: async () => DOC }, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });
  assert.deepEqual(await soDoc.refreshRecording(b), { found: false, reason: "no_video" });
  // sem conta do Google conectada
  const semConta = makeCallSummarizer({ repo, google: { connected: async () => false }, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });
  assert.deepEqual(await semConta.refreshRecording(b), { found: false, reason: "not_connected" });
});

test("resumo pelo Drive: guarda o vídeo como gravação e o Doc como transcrição", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  await repo.create("leads", { id: "le1", saas: "leverads", name: "Ana", stage: "Follow-up", callUrl: "https://meet.google.com/abc-defg-hij", meetEventId: "ev1", meetScheduledAt: "2026-07-12T15:00:00.000Z" });
  const google = { connected: async () => true, fetchTranscript: async () => null, fetchTranscriptFromDrive: async () => ({ ...TRANSCRIPT, endTime: "", source: "drive", recordingUrl: VIDEO, transcriptUrl: DOC }) };
  const w = makeCallSummarizer({ repo, google, anthropic: makeAnthropic({ fetch: makeAnthropicFetch(), apiKey: "sk-test" }), log: { info() {}, warn() {} } });
  assert.equal((await w.summarizeLead("le1")).ok, true);
  const act = (await repo.list("activities")).find((x) => x.meta?.event === "call_summary");
  assert.equal(act.meta.recordingUrl, VIDEO);
  assert.equal(act.meta.transcriptUrl, DOC);
});

// ── Presença separada da temperatura (Leo, 10/12/2026) ──────────────────────
test("o resumo pede `compareceu` à IA, e a falta vai escrita na frente do porquê da temperatura", async () => {
  const frio = { ...SUMMARY, compareceu: false, temperatura: "frio", temperaturaPorque: "O lead não entrou na reunião." };
  const f = makeAnthropicFetch(frio);
  const a = makeAnthropic({ fetch: f, apiKey: "sk-test" });
  await a.summarizeCall({ transcript: "Leo: alô? alguém aí?", lead: { name: "Ana" } });
  const schema = f.calls[0].body.output_config.format.schema;
  assert.equal(schema.properties.compareceu.type, "boolean");
  assert.ok(schema.required.includes("compareceu"), "a presença é obrigatória no resumo");
  assert.match(sysOf(f.calls[0].body), /PRESENÇA e TEMPERATURA são perguntas diferentes/);

  // a marca que o CRM novo lê no texto copiado pelo Espelho ("Temperatura: frio — Não compareceu. …")
  assert.equal(markAttendance(frio).temperaturaPorque, `${NO_SHOW_MARK}. O lead não entrou na reunião.`);
  assert.equal(markAttendance(markAttendance(frio)).temperaturaPorque, `${NO_SHOW_MARK}. O lead não entrou na reunião.`, "não repete a marca");
  assert.equal(markAttendance({ ...frio, temperaturaPorque: "" }).temperaturaPorque, `${NO_SHOW_MARK}.`);
  // quem veio e não se interessou fica como a IA escreveu: frio, sem a marca
  const veio = { ...frio, compareceu: true, temperaturaPorque: "Disse que a ferramenta não serve para o estoque dele." };
  assert.equal(markAttendance(veio), veio);
  // a frase é reservada: no lead que compareceu ela não abre o porquê
  assert.equal(markAttendance({ ...veio, temperaturaPorque: "Não compareceu no horário, mas entrou depois e conversou." }).temperaturaPorque.startsWith(NO_SHOW_MARK), false);
  // resumo de antes da marca passa intacto
  const antigo = { ...SUMMARY, temperatura: "frio" };
  assert.equal(markAttendance(antigo), antigo);
});

test("o resumo gravado pelo cockpit leva a marca da falta no campo e no texto da timeline", async () => {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds" });
  await repo.create("leads", { id: "l-furo", saas: "leverads", name: "Furo", stage: "Call agendada", callUrl: "https://meet.google.com/fff-ffff-fff", meetEventId: "ev-furo" });
  const summary = { ...SUMMARY, compareceu: false, temperatura: "frio", temperaturaPorque: "Só a equipe falou na call.", followup: { quando: "", nota: "", whatsapp: "" } };
  const anthropic = { configured: () => true, summarizeCall: async () => ({ summary }) };
  const s = makeCallSummarizer({ repo, google: fakeGoogle(TRANSCRIPT), anthropic, log: { warn() {}, info() {}, error() {} } });
  const r = await s.summarizeLead("l-furo");
  assert.equal(r.ok, true);
  const act = (await repo.list("activities")).find((a) => a.lead === "l-furo" && a.meta?.event === "call_summary");
  assert.equal(act.meta.summary.compareceu, false);
  assert.equal(act.meta.summary.temperaturaPorque, `${NO_SHOW_MARK}. Só a equipe falou na call.`);
  assert.match(act.text, /temperatura: frio \(Não compareceu\. Só a equipe falou na call\.\)/);
});

test("retroativo: a IA diz a presença a partir de um resumo que já existe", async () => {
  const f = makeAnthropicFetch({ compareceu: true });
  const a = makeAnthropic({ fetch: f, apiKey: "sk-test" });
  const r = await a.attendanceOfSummary({ resumo: "Rafael achou o plano caro e disse que não serve para estoque usado.", porque: "Declarou baixo interesse.", temperatura: "frio" });
  assert.equal(r.compareceu, true);
  const body = f.calls[0].body;
  assert.deepEqual(body.output_config.format.schema.required, ["compareceu"]);
  assert.match(body.messages[0].content, /Declarou baixo interesse/);
  // resposta sem a presença não vira "compareceu" por omissão
  const ruim = makeAnthropic({ fetch: makeAnthropicFetch({ outra: 1 }), apiKey: "sk-test" });
  await assert.rejects(() => ruim.attendanceOfSummary({ resumo: "x" }), /sem a presença/);
});
