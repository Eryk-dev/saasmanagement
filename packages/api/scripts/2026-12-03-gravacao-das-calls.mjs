// Gravação das calls já resumidas (Leo, 03/12/2026).
//
// O link "gravação" do resumo da call abria o Doc de transcrição, nunca o
// vídeo: o resumo era gravado assim que a transcrição ficava pronta, pelo
// caminho do Drive, que só conhecia o Doc. O vídeo existe (o Meet grava toda
// call na conta de quem organizou e anexa o .mp4 ao evento da agenda), só não
// era lido. O código novo já guarda o vídeo nos resumos novos e volta nos dos
// últimos 3 dias (call-summaries.js, refreshRecordings).
//
// Este script faz a mesma troca em TODOS os resumos antigos, pelo mesmo
// caminho (refreshRecording): acha o vídeo no evento da call, com a conta de
// quem organizou ou a do time, e troca `meta.recordingUrl`. O Doc que estava no
// lugar vai para `meta.transcriptUrl`. Resumo sem vídeo (call não gravada,
// evento apagado, conta desconectada) fica como está.
//
// Antes da primeira gravação, as activities de resumo são copiadas em
// cockpit._bak_gravacao_20261203_activities: desfazer é devolver o `json` da
// cópia. Idempotente: quem já aponta para um vídeo é pulado.
//
// Roda de DENTRO do container da API (precisa do COCKPIT_DB_URL e do código):
//   node packages/api/scripts/2026-12-03-gravacao-das-calls.mjs           # ensaio, não grava
//   node packages/api/scripts/2026-12-03-gravacao-das-calls.mjs --apply   # grava
import path from "node:path";
import { pathToFileURL } from "node:url";

const APPLY = process.argv.includes("--apply") || process.env.APPLY === "1";
// Import pela pasta de trabalho (raiz do repo): o script também roda por stdin
// (`node --input-type=module -`), onde não existe caminho do próprio arquivo.
const SRC = pathToFileURL(path.resolve(process.cwd(), "packages/api/src") + path.sep).href;
const { repo, rawQuery } = await import(SRC + "platform/db.js");
const { makeGoogle } = await import(SRC + "google/google.js");
const { makeGoogleUser } = await import(SRC + "google/google-user.js");
const { makeCallSummarizer } = await import(SRC + "calls/call-summaries.js");

const BACKUP = "cockpit._bak_gravacao_20261203_activities";
const clientId = process.env.GOOGLE_CLIENT_ID || "";
const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
if (!clientId || !clientSecret) throw new Error("GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET são obrigatórios: sem eles não há como ler a agenda.");
const google = makeGoogle({ clientId, clientSecret, repo });
const googleUser = makeGoogleUser({ clientId, clientSecret, repo });
// Só a busca da gravação: a IA não entra.
const worker = makeCallSummarizer({ repo, google, googleUser, anthropic: { configured: () => false }, log: { info() {}, warn() {} } });

const rows = await rawQuery(
  `select json from cockpit.activities where json->'meta'->>'event' = 'call_summary' order by json->>'at' desc`,
);
const activities = rows.map((r) => r.json);
const isVideo = (url) => /^https:\/\/drive\.google\.com\/file\//.test(String(url || ""));
const count = { total: activities.length, jaComVideo: 0, semEvento: 0, achou: 0, semVideo: 0, semLead: 0, semConta: 0, falhou: 0 };
const semVideoPorMes = {};
let backedUp = false;

for (const a of activities) {
  if (isVideo(a.meta?.recordingUrl)) { count.jaComVideo++; continue; }
  if (!a.meta?.meetEventId) { count.semEvento++; continue; }
  try {
    if (APPLY && !backedUp) {
      await rawQuery(`create table if not exists ${BACKUP} as select * from cockpit.activities where json->'meta'->>'event' = 'call_summary'`);
      backedUp = true;
    }
    const r = await worker.refreshRecording(a, { dryRun: !APPLY });
    if (r.found) count.achou++;
    else if (r.reason === "no_lead") count.semLead++;
    else if (r.reason === "not_connected") count.semConta++;
    else if (r.reason === "skip") count.jaComVideo++;
    else {
      count.semVideo++;
      const mes = String(a.at || "").slice(0, 7);
      semVideoPorMes[mes] = (semVideoPorMes[mes] || 0) + 1;
    }
  } catch (err) {
    count.falhou++;
    console.log(`falhou ${a.id}: ${String(err.message || err).slice(0, 160)}`);
  }
}

console.log(JSON.stringify({ modo: APPLY ? "gravou" : "ensaio (nada gravado)", ...count, semVideoPorMes, copia: backedUp ? BACKUP : "" }, null, 1));
process.exit(0);
