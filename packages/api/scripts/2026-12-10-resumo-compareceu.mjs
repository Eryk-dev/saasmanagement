// A presença nos resumos de call de antes de 10/12/2026 (Leo, 10/12).
//
// Até 10/12 o resumo da call só trazia a temperatura, e o placar lia "frio"
// como "não compareceu" (a responsável sozinha na sala). Só que frio também é
// o cliente que veio e não se interessou: em dezembro, 6 de 45 resumos frios
// eram call feita (o lead desqualificou a solução, achou o plano caro, pediu
// para voltar mais adiante) e entravam como furo no comparecimento e nas calls
// realizadas de cada closer. O estado do card não separa os dois casos:
// "Desqualificado: outro" com resumo frio era sala vazia em metade das vezes.
//
// O resumo novo já diz a presença em `compareceu` (integrations/anthropic.js).
// Este script classifica os resumos FRIOS que ainda não têm a marca, lendo o
// resumo e o porquê da temperatura que já estão gravados (sem transcrição):
//   · compareceu = false: grava a marca e põe "Não compareceu." na frente do
//     porquê (calls/call-summaries.js `markAttendance`), que é como o CRM novo
//     enxerga a falta no texto que o Espelho copia;
//   · compareceu = true: grava só a marca. A temperatura continua fria.
// Quente e morno não são tocados: sempre foram call realizada.
// A primeira linha do texto da timeline é refeita só quando ela ainda é a que
// o cockpit escreveu (quem editou à mão fica como está).
//
// As atividades ficam copiadas em cockpit._bak_resumo_compareceu_20261210_activities
// antes da primeira gravação: desfazer é devolver o json da cópia.
// Idempotente: resumo com a marca não entra de novo.
//
// Roda de DENTRO do container da API (precisa do COCKPIT_DB_URL, da chave da IA e do código):
//   node packages/api/scripts/2026-12-10-resumo-compareceu.mjs           # ensaio: classifica e mostra, não grava
//   node packages/api/scripts/2026-12-10-resumo-compareceu.mjs --apply   # grava
import path from "node:path";
import { pathToFileURL } from "node:url";

const APPLY = process.argv.includes("--apply") || process.env.APPLY === "1";
const LIMIT = Number(process.env.LIMIT) || 0; // ensaio parcial: só os N mais recentes
const SRC = pathToFileURL(path.resolve(process.cwd(), "packages/api/src") + path.sep).href;
const { repo, rawQuery } = await import(SRC + "platform/db.js");
const { makeAnthropic } = await import(SRC + "integrations/anthropic.js");
const { formatSummaryText, markAttendance } = await import(SRC + "calls/call-summaries.js");

const BACKUP = "cockpit._bak_resumo_compareceu_20261210_activities";
const anthropic = makeAnthropic({
  apiKey: process.env.OPENROUTER_API_KEY || process.env.ANTHROPIC_API_KEY || "",
  model: process.env.AI_MODEL || process.env.ANTHROPIC_MODEL || "",
});
if (!anthropic.configured()) throw new Error("IA não configurada neste ambiente: nada a classificar.");

// Só os ids primeiro (a coleção de atividades é grande); o documento vem um a um.
const rows = await rawQuery(`
  SELECT id FROM cockpit."activities"
   WHERE json::jsonb->'meta'->>'event' = 'call_summary'
     AND coalesce(json::jsonb->'meta'->>'kind', '') <> 'integracao'
     AND json::jsonb->'meta'->'summary'->>'temperatura' = 'frio'
     AND jsonb_typeof(json::jsonb->'meta'->'summary'->'compareceu') IS DISTINCT FROM 'boolean'
   ORDER BY json->>'at' DESC`);
const ids = rows.map((r) => r.id).slice(0, LIMIT || undefined);
console.log(`${APPLY ? "GRAVANDO" : "ENSAIO"}: ${ids.length} resumo(s) frio(s) sem a marca de presença${LIMIT ? ` (limitado a ${LIMIT} de ${rows.length})` : ""}`);

if (APPLY && ids.length) {
  await rawQuery(`CREATE TABLE IF NOT EXISTS ${BACKUP} (id text PRIMARY KEY, json jsonb NOT NULL, updated_at timestamptz)`);
  await rawQuery(`INSERT INTO ${BACKUP} (id, json, updated_at) SELECT id, json::jsonb, updated_at FROM cockpit."activities" WHERE id = ANY($1::text[]) ON CONFLICT (id) DO NOTHING`, [ids]);
  const [{ n }] = await rawQuery(`SELECT count(*)::int AS n FROM ${BACKUP}`);
  console.log(`cópia das atividades em ${BACKUP}: ${n} linhas`);
}

const out = { compareceu: 0, naoCompareceu: 0, falhas: 0, textoRefeito: 0 };
const amostra = [];
async function one(id) {
  const act = await repo.get("activities", id);
  const summary = act?.meta?.summary;
  if (!summary || typeof summary.compareceu === "boolean") return;
  let compareceu;
  try {
    ({ compareceu } = await anthropic.attendanceOfSummary({ resumo: summary.resumo, porque: summary.temperaturaPorque, temperatura: summary.temperatura }));
  } catch (err) {
    out.falhas++;
    console.log(`falha em ${id}: ${String(err?.message || err).slice(0, 120)}`);
    return;
  }
  if (compareceu) out.compareceu++; else out.naoCompareceu++;
  // o porquê vai no ensaio para conferência; nome de cliente não é impresso além do que o próprio resumo cita
  if (amostra.length < 400) amostra.push(`${compareceu ? "VEIO " : "FALTA"} | ${String(act.at || "").slice(0, 10)} | ${String(summary.temperaturaPorque || "").slice(0, 110)}`);
  if (!APPLY) return;
  const next = markAttendance({ ...summary, compareceu });
  const patch = { meta: { ...act.meta, summary: next } };
  if (act.text === formatSummaryText(summary)) { patch.text = formatSummaryText(next); out.textoRefeito++; }
  await repo.update("activities", id, patch);
}

// poucas de cada vez: a IA responde em segundos e o provedor tem limite por minuto
const queue = [...ids];
await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }));

for (const line of amostra.sort()) console.log(line);
console.log(JSON.stringify({ modo: APPLY ? "gravado" : "ensaio", total: ids.length, ...out }));
process.exit(0);
