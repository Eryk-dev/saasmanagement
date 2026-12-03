// Fallback de transcrição pelo Drive: quando a Meet API não devolve o
// conferenceRecord (quem hospeda a call é outra conta), o cockpit lê o Doc de
// transcrição direto do Drive do organizador. Offline (fetch fake).

import test from "node:test";
import assert from "node:assert/strict";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { makeGoogle } from "../src/google/google.js";
import { makeAnthropic } from "../src/integrations/anthropic.js";
import { makeCallSummarizer } from "../src/calls/call-summaries.js";

// fetch fake do Google: token ok, space ok, conferenceRecords VAZIO (= Meet API
// não vê a call), evento do Calendar com título+horário, busca no Drive acha o
// Doc e o export devolve o texto da transcrição.
function googleFetch({ transcriptText = "Leo: Oi Tania!\nTania: Oi, tudo bem?", records = [] } = {}) {
  const calls = [];
  const f = async (url) => {
    const u = String(url);
    calls.push(u);
    const okJson = (body) => ({ status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.includes("oauth2.googleapis.com/token")) return okJson({ access_token: "at", expires_in: 3600 });
    if (u.includes("/v2/spaces/")) return okJson({ name: "spaces/sp1" });
    if (u.includes("/v2/conferenceRecords")) return okJson({ conferenceRecords: records });
    if (u.includes("/calendar/v3/calendars/") && u.includes("/events/")) {
      return okJson({ summary: "Call LeverAds · Tania", start: { dateTime: "2026-07-13T15:00:00-03:00" }, attachments: [] });
    }
    if (u.includes("/drive/v3/files/") && u.includes("/export")) return { status: 200, text: async () => transcriptText };
    if (u.includes("/drive/v3/files")) return okJson({ files: [{ id: "doc1", name: "Call LeverAds · Tania (2026-07-13) - Transcrição", createdTime: "2026-07-13T16:10:00Z" }] });
    return okJson({});
  };
  f.calls = calls;
  return f;
}

test("fetchTranscriptFromDrive: acha o Doc pelo título/horário e exporta como texto", async () => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  const f = googleFetch();
  const g = makeGoogle({ fetch: f, clientId: "cid", clientSecret: "sec", repo });

  const t = await g.fetchTranscriptFromDrive({ eventId: "ev1", leadName: "Tania", since: "2026-07-13T18:00:00Z" });
  assert.ok(t, "achou a transcrição");
  assert.ok(t.text.includes("Tania"));
  assert.equal(t.source, "drive");
  // evento sem vídeo anexado (o Google ainda processa a gravação): o link segue sendo o Doc, e o Doc fica à parte
  assert.ok(t.recordingUrl.includes("doc1"));
  assert.equal(t.transcriptUrl, "https://docs.google.com/document/d/doc1/view");

  const search = decodeURIComponent((f.calls.find((u) => u.includes("/drive/v3/files?")) || "").replace(/\+/g, "%20"));
  assert.ok(search.includes("name contains 'ranscri'"));  // só docs de transcrição
  assert.ok(search.includes("Tania"));                    // casa pelo nome do lead (após o "·")
  assert.ok(search.includes("createdTime >"));            // janela a partir do horário da call
});

test("fetchTranscriptFromDrive: usa o anexo (Doc) do evento sem precisar buscar no Drive", async () => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  const calls = [];
  const f = async (url) => {
    const u = String(url); calls.push(u);
    const ok = (b) => ({ status: 200, json: async () => b, text: async () => JSON.stringify(b) });
    if (u.includes("oauth2.googleapis.com/token")) return ok({ access_token: "at", expires_in: 3600 });
    if (u.includes("/calendar/v3/") && u.includes("/events/")) {
      return ok({ summary: "Call LeverAds · Tania", start: { dateTime: "2026-07-13T15:00:00-03:00" },
        attachments: [
          { fileId: "rec1", title: "Tania (Gravação)", mimeType: "video/mp4" },
          { fileId: "att1", title: "Tania (Transcrição)", mimeType: "application/vnd.google-apps.document" },
        ] });
    }
    if (u.includes("/drive/v3/files/att1/export")) return { status: 200, text: async () => "Leo: oi\nTania: oi, tudo bem" };
    if (u.includes("/drive/v3/files")) throw new Error("não deveria buscar no Drive quando o evento tem anexo de transcrição");
    return ok({});
  };
  const g = makeGoogle({ fetch: f, clientId: "c", clientSecret: "s", repo });

  const t = await g.fetchTranscriptFromDrive({ eventId: "ev1", leadName: "Tania" });
  assert.ok(t.text.includes("Tania"));
  // o texto vem do anexo de transcrição; o link da gravação é o VÍDEO anexado, não o Doc
  assert.equal(t.recordingUrl, "https://drive.google.com/file/d/rec1/view");
  assert.equal(t.transcriptUrl, "https://docs.google.com/document/d/att1/view");
  assert.ok(!calls.some((u) => u.includes("/drive/v3/files?")), "não caiu na busca (usou o anexo do evento)");
});

test("summarizer: kind=integracao usa os campos da integração + summarizeIntegration, sem tocar a venda", async () => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  await repo.create("products", { id: "uniquekids", name: "UniqueKids", funnel: [] });
  await repo.create("leads", {
    id: "le1", saas: "uniquekids", name: "Maria", stage: "Integração",
    callUrl: "https://meet.google.com/aaa-aaaa-aaa", meetEventId: "evVenda", meetScheduledAt: "2026-07-10T18:00:00.000Z", callSummaryFor: "evVenda",
    integrationCallUrl: "https://meet.google.com/vam-otkm-zum", integrationMeetEventId: "evInteg", integrationScheduledAt: "2026-07-13T18:00:00.000Z",
  });

  const google = makeGoogle({ fetch: googleFetch(), clientId: "c", clientSecret: "s", repo }); // conferenceRecords vazio → Drive fallback
  const integ = { resumo: "Setup feito", sentimento: "satisfeito", sentimentoPorque: "entendeu tudo", configurado: ["Conta criada"], pendencias: [{ item: "Enviar foto", responsavel: "cliente" }], proximosPassos: ["Acompanhar em 7 dias"], followup: { quando: "", nota: "checar uso", whatsapp: "Oi Maria, deu tudo certo?" } };
  const anthropic = makeAnthropic({ fetch: async () => ({ status: 200, json: async () => ({ model: "m", content: [{ type: "text", text: JSON.stringify(integ) }] }) }), apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google, anthropic, log: { info() {}, warn() {} } });

  const r = await w.summarizeLead("le1", { kind: "integracao" });
  assert.equal(r.ok, true);
  assert.equal(r.kind, "integracao");
  const act = (await repo.list("activities")).find((a) => a.meta?.event === "call_summary");
  assert.ok(act, "activity call_summary criada");
  assert.equal(act.meta.kind, "integracao");
  assert.ok(act.text.includes("Resumo da integração"));
  assert.ok(act.text.includes("Configurado"));
  const lead = await repo.get("leads", "le1");
  assert.equal(lead.integrationSummaryFor, "evInteg"); // marcou o dedup da integração
  assert.equal(lead.callSummaryFor, "evVenda");        // NÃO mexeu na call de venda
});

test("summarizer: Meet API vazia → usa o fallback do Drive e grava o call_summary", async () => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [] });
  await repo.create("leads", {
    id: "le1", saas: "leverads", name: "Tania", stage: "Follow-up",
    callUrl: "https://meet.google.com/vam-otkm-zum", meetEventId: "ev1", meetScheduledAt: "2026-07-13T18:00:00.000Z",
  });

  const google = makeGoogle({ fetch: googleFetch(), clientId: "cid", clientSecret: "sec", repo }); // conferenceRecords vazio
  const anthropicFetch = async () => ({
    status: 200,
    json: async () => ({ model: "m", content: [{ type: "text", text: JSON.stringify({
      resumo: "Tania topou seguir", temperatura: "quente", temperaturaPorque: "x",
      dores: [], objecoes: [], compromissos: [], followup: { quando: "", nota: "", whatsapp: "" },
    }) }] }),
  });
  const anthropic = makeAnthropic({ fetch: anthropicFetch, apiKey: "sk-test" });
  const w = makeCallSummarizer({ repo, google, anthropic, log: { info() {}, warn() {} } });

  const r = await w.summarizeLead("le1");
  assert.equal(r.ok, true, "resumiu via Drive");
  const act = (await repo.list("activities")).find((a) => a.meta?.event === "call_summary");
  assert.ok(act, "activity call_summary criada a partir do Drive");
  assert.equal(act.meta.recordingUrl.includes("doc1"), true);
});

// fetch fake para a busca do vídeo: evento com os anexos dados e, na Meet API, a sala com as conferências e gravações dadas.
function recordingFetch({ attachments = [], conferences = [], recordings = {}, event = true } = {}) {
  const calls = [];
  const f = async (url) => {
    const u = String(url); calls.push(u);
    const ok = (b) => ({ status: 200, json: async () => b, text: async () => JSON.stringify(b) });
    if (u.includes("oauth2.googleapis.com/token")) return ok({ access_token: "at", expires_in: 3600 });
    if (u.includes("/calendar/v3/") && u.includes("/events/")) return event ? ok({ summary: "Call LeverAds · Tania", attachments }) : { status: 404, json: async () => ({ error: { message: "Not Found" } }) };
    if (u.includes("/v2/spaces/")) return ok({ name: "spaces/sp1" });
    if (u.includes("/recordings")) return ok({ recordings: recordings[u.match(/conferenceRecords\/([^/]+)\/recordings/)[1]] || [] });
    if (u.includes("/v2/conferenceRecords")) return ok({ conferenceRecords: conferences });
    return ok({});
  };
  f.calls = calls;
  return f;
}
const teamGoogle = async (f) => {
  const repo = makeMemRepo();
  await repo.create("app_config", { id: "google_oauth", refreshToken: "rt", account: "contato@uniquebox.com.br" });
  return makeGoogle({ fetch: f, clientId: "c", clientSecret: "s", repo });
};

test("findRecording: o vídeo anexado ao evento vira o link da gravação (o último, se a sala foi reaproveitada)", async () => {
  const f = recordingFetch({ attachments: [
    { fileId: "doc1", title: "Tania - Transcrição", mimeType: "application/vnd.google-apps.document" },
    { fileId: "rec-velho", title: "Tania - 10:00 - Recording", mimeType: "video/mp4" },
    { fileId: "rec-novo", title: "Tania - 15:00 - Recording", mimeType: "video/mp4" },
  ] });
  const g = await teamGoogle(f);
  assert.equal(await g.findRecording({ eventId: "ev1", code: "vam-otkm-zum" }), "https://drive.google.com/file/d/rec-novo/view");
  assert.ok(!f.calls.some((u) => u.includes("meet.googleapis.com")), "com o anexo em mãos não consulta a Meet API");
});

test("findRecording: sem anexo no evento, usa a gravação da última conferência encerrada da sala", async () => {
  const f = recordingFetch({
    attachments: [{ fileId: "doc1", title: "Tania - Transcrição", mimeType: "application/vnd.google-apps.document" }],
    conferences: [
      { name: "conferenceRecords/antiga", endTime: "2026-07-13T15:00:00Z" },
      { name: "conferenceRecords/ultima", endTime: "2026-07-13T19:00:00Z" },
      { name: "conferenceRecords/aberta" },
    ],
    recordings: {
      antiga: [{ state: "FILE_GENERATED", driveDestination: { file: "rec-antiga", exportUri: "https://drive.google.com/file/d/rec-antiga/view" } }],
      ultima: [{ state: "FILE_GENERATED", driveDestination: { file: "rec-ultima", exportUri: "https://drive.google.com/file/d/rec-ultima/view" } }],
    },
  });
  const g = await teamGoogle(f);
  assert.equal(await g.findRecording({ eventId: "ev1", code: "vam-otkm-zum" }), "https://drive.google.com/file/d/rec-ultima/view");
});

test("findRecording: vídeo ainda processando, evento apagado ou Meet API fora devolvem vazio, sem lançar", async () => {
  // gravação começou mas o arquivo ainda não existe
  const processing = recordingFetch({ conferences: [{ name: "conferenceRecords/c1", endTime: "2026-07-13T19:00:00Z" }], recordings: { c1: [{ state: "ENDED" }] } });
  assert.equal(await (await teamGoogle(processing)).findRecording({ eventId: "ev1", code: "vam-otkm-zum" }), "");
  // evento apagado e sem sala para consultar
  assert.equal(await (await teamGoogle(recordingFetch({ event: false }))).findRecording({ eventId: "ev1" }), "");
  // a Meet API recusa (sala de outra conta)
  const refused = async (url) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) return { status: 200, json: async () => ({ access_token: "at", expires_in: 3600 }) };
    if (u.includes("/calendar/v3/")) return { status: 200, json: async () => ({ attachments: [] }) };
    return { status: 403, json: async () => ({ error: { message: "Permission denied" } }) };
  };
  assert.equal(await (await teamGoogle(refused)).findRecording({ eventId: "ev1", code: "vam-otkm-zum" }), "");
});
