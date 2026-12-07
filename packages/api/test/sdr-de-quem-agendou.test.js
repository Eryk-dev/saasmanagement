// SDR de quem agendou (Leo, 07/12/2026): quem leva o card pra etapa de call
// vira o SDR (owner) dele — o robô como a pessoa "Robô SDR", gente só com o
// papel de SDR — e o "Robô SDR" de dono não puxa fila, aviso nem persona.
// Pela superfície REST (o contrato do SPA e do CRM novo) e pelas funções puras.

import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { SDR_BOT_AUTHOR, SDR_BOT_USER, SDR_BOT_USER_NAME, humanOwnerOf } from "../src/shared/sdr-bot-user.js";
import { ownerOf } from "../src/whatsapp/thread-owner.js";
import { ensureSdrBotUser } from "../src/platform/migrations.js";

const { registerRoutes } = await import("../src/routes.js");
const { schedulerSdr, autoLeadOwner } = await import("../src/crm/lead-flow.js");
const { SDR_AUTHOR, botPersona, leadPersona } = await import("../src/sdr/sdr-flow.js");

const FUNNEL = [
  { stage: "Novo lead", kind: "novo" },
  { stage: "Qualificando", kind: "qualificacao" },
  { stage: "Call agendada", kind: "call" },
  { stage: "No show", kind: "contato" },
  { stage: "Follow-up", kind: "followup" },
];
const USERS = [
  { id: "sdr", name: "Manuela Souza", roles: ["sdr"], saas: "leverads" },
  { id: "ana", name: "Ana", roles: ["sdr"] },
  { id: "kids", name: "Bia", roles: ["sdr"], saas: "uniquekids" },
  { id: "pl", name: "Jonathan", roles: ["closer"] },
  { id: SDR_BOT_USER, name: SDR_BOT_USER_NAME, roles: [], bot: true },
];
const futuro = (dias = 2) => new Date(Date.now() + dias * 86_400_000 - 3 * 3_600_000).toISOString().slice(0, 16); // relógio de Brasília

// `x-user` faz as vezes da sessão (o hook de auth de verdade põe o usuário em req.authUser); sem ele é a chave de integração, autor "api"
async function buildApp({ users = USERS, lead = {} } = {}) {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: FUNNEL });
  for (const u of users) await repo.create("users", u);
  await repo.create("leads", { id: "L1", saas: "leverads", name: "Rafael", stage: "Qualificando", owner: "ana", ...lead });
  const app = Fastify();
  app.addHook("preHandler", async (req) => { if (req.headers["x-user"]) req.authUser = await repo.get("users", req.headers["x-user"]); });
  registerRoutes(app, repo);
  return { app, repo };
}
const patch = (app, payload, user) => app.inject({ method: "PATCH", url: "/api/leads/L1", payload, ...(user ? { headers: { "x-user": user } } : {}) });

test("o autor interno do robô e o usuário do robô são ids diferentes", () => {
  assert.equal(SDR_AUTHOR, SDR_BOT_AUTHOR);
  assert.notEqual(SDR_BOT_USER, SDR_BOT_AUTHOR);
});

test("schedulerSdr: robô = Robô SDR (se o usuário existe); gente só com papel de SDR no produto do lead", async () => {
  const repo = makeMemRepo();
  for (const u of USERS) await repo.create("users", u);
  assert.equal(await schedulerSdr(repo, { author: "sdr-bot", saas: "leverads" }), SDR_BOT_USER);
  assert.equal(await schedulerSdr(repo, { author: "sdr", saas: "leverads" }), "sdr");
  assert.equal(await schedulerSdr(repo, { author: "ana", saas: "leverads" }), "ana"); // sem produto = time de todos
  assert.equal(await schedulerSdr(repo, { author: "kids", saas: "leverads" }), ""); // SDR de outro produto
  assert.equal(await schedulerSdr(repo, { author: "pl", saas: "leverads" }), ""); // closer
  assert.equal(await schedulerSdr(repo, { author: "api", saas: "leverads" }), "");
  assert.equal(await schedulerSdr(repo, { author: "system", saas: "leverads" }), "");
  assert.equal(await schedulerSdr(repo, { author: SDR_BOT_USER, saas: "leverads" }), "");
  const semRobo = makeMemRepo();
  await semRobo.create("users", USERS[0]);
  assert.equal(await schedulerSdr(semRobo, { author: "sdr-bot", saas: "leverads" }), "");
});

test("PATCH pra etapa de call: a SDR que agendou vira o SDR do lead; closer e chave de integração não mexem", async () => {
  const callAt = futuro();
  // a Manuela agenda um lead que entrou com a Ana
  let { app, repo } = await buildApp();
  let res = await patch(app, { stage: "Call agendada", callAt, closer: "pl" }, "sdr");
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().owner, "sdr");
  assert.equal((await repo.get("leads", "L1")).owner, "sdr");
  assert.equal((await repo.list("activities")).find((a) => a.type === "stage").author, "sdr");
  await app.close();
  // o closer marca a própria call: o SDR segue quem era
  ({ app, repo } = await buildApp());
  res = await patch(app, { stage: "Call agendada", callAt, closer: "pl" }, "pl");
  assert.equal(res.statusCode, 200);
  assert.equal((await repo.get("leads", "L1")).owner, "ana");
  await app.close();
  // chave de integração (autor "api"), sem `owner` no corpo: nada muda
  ({ app, repo } = await buildApp());
  res = await patch(app, { stage: "Call agendada", callAt, closer: "pl" });
  assert.equal(res.statusCode, 200);
  assert.equal((await repo.get("leads", "L1")).owner, "ana");
  await app.close();
});

test("PATCH pra etapa de call com `owner` no corpo: o escolhido vence (é como o CRM novo manda o SDR do Agendar call)", async () => {
  const callAt = futuro();
  // pela chave: o CRM novo manda a Manuela, que agendou por lá
  let { app, repo } = await buildApp();
  await patch(app, { stage: "Call agendada", callAt, closer: "pl", owner: "sdr" });
  assert.equal((await repo.get("leads", "L1")).owner, "sdr");
  await app.close();
  // pela tela: a Manuela agenda e deixa a Ana de SDR
  ({ app, repo } = await buildApp({ lead: { owner: "" } }));
  await patch(app, { stage: "Call agendada", callAt, closer: "pl", owner: "ana" }, "sdr");
  assert.equal((await repo.get("leads", "L1")).owner, "ana");
  await app.close();
});

test("remarcar na mesma etapa não troca o SDR; no-show remarcado pela SDR volta pra call com ela de SDR", async () => {
  // call do robô, remarcada pela Ana: o SDR segue o Robô SDR
  let { app, repo } = await buildApp({ lead: { stage: "Call agendada", callAt: futuro(1), closer: "pl", owner: SDR_BOT_USER } });
  let res = await patch(app, { callAt: futuro(3) }, "ana");
  assert.equal(res.statusCode, 200);
  assert.equal((await repo.get("leads", "L1")).owner, SDR_BOT_USER);
  await app.close();
  // furou a call do robô; a Ana liga e remarca só o horário: o card volta pra call e ela vira o SDR
  ({ app, repo } = await buildApp({ lead: { stage: "No show", callAt: "2026-01-05T10:00", closer: "pl", owner: SDR_BOT_USER } }));
  res = await patch(app, { callAt: futuro(2) }, "ana");
  assert.equal(res.statusCode, 200);
  const lead = await repo.get("leads", "L1");
  assert.equal(lead.stage, "Call agendada");
  assert.equal(lead.owner, "ana");
  await app.close();
});

test("ensureSdrBotUser: cria uma vez, sem senha e sem papel; não mexe no rodízio de leads novos nem em base vazia", async () => {
  const vazia = makeMemRepo();
  assert.equal(await ensureSdrBotUser(vazia), false);
  assert.equal((await vazia.list("users")).length, 0); // o 1º usuário é o admin do bootstrap

  const repo = makeMemRepo();
  await repo.create("users", { id: "sdr", name: "Manuela", roles: ["sdr"] });
  assert.equal(await ensureSdrBotUser(repo), true);
  const robo = await repo.get("users", SDR_BOT_USER);
  assert.equal(robo.name, "Robô SDR");
  assert.deepEqual(robo.roles, []);
  assert.equal(robo.passwordHash, undefined);
  assert.equal(robo.trainingRequired, false);
  // editado em Ajustes › Equipe: a migração não desfaz
  await repo.update("users", SDR_BOT_USER, { name: "Robô" });
  assert.equal(await ensureSdrBotUser(repo), false);
  assert.equal((await repo.get("users", SDR_BOT_USER)).name, "Robô");
  assert.equal((await repo.list("users")).length, 2);
  // a única SDR segue dona automática do lead novo
  assert.equal(await autoLeadOwner(repo, "leverads"), "sdr");
});

test("o Robô SDR não loga: sem senha, o login por id ou por nome é recusado", async () => {
  const { app } = await buildApp();
  for (const username of [SDR_BOT_USER, "Robô SDR"]) {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password: "qualquer-senha-123" } });
    assert.equal(res.statusCode, 401);
  }
  await app.close();
});

test("card com o Robô SDR de dono vale como card sem SDR: conversa na fila do time, sem aviso pro robô", () => {
  const product = { id: "leverads", funnel: FUNNEL };
  assert.equal(humanOwnerOf({ owner: SDR_BOT_USER }), "");
  assert.equal(humanOwnerOf({ owner: "ana" }), "ana");
  assert.equal(humanOwnerOf({}), "");
  // furou a call do robô (No show é etapa de SDR): fila do time, não a caixa de um usuário que ninguém abre
  assert.deepEqual(ownerOf({ owner: SDR_BOT_USER, closer: "pl", stage: "No show" }, { product }), { owner: "", role: "sdr" });
  assert.deepEqual(ownerOf({ owner: SDR_BOT_USER, closer: "pl", stage: "Qualificando" }, { product }), { owner: "", role: "sdr" });
  // na venda segue com o closer; sem closer, fila
  assert.deepEqual(ownerOf({ owner: SDR_BOT_USER, closer: "pl", stage: "Call agendada" }, { product }), { owner: "pl", role: "closer" });
  assert.deepEqual(ownerOf({ owner: SDR_BOT_USER, stage: "Call agendada" }, { product }), { owner: "", role: "closer" });
  // dono de gente segue igual
  assert.deepEqual(ownerOf({ owner: "ana", closer: "pl", stage: "No show" }, { product }), { owner: "ana", role: "sdr" });
});

test("leadPersona: o nome do SDR do card; no card do Robô SDR, a persona do robô", () => {
  const users = USERS.filter((u) => u.id !== "ana" && u.id !== "kids");
  assert.equal(leadPersona({ owner: "sdr" }, users), "Manuela");
  assert.equal(leadPersona({ owner: SDR_BOT_USER }, users), botPersona(users));
  assert.equal(leadPersona({ owner: SDR_BOT_USER }, users), "Manuela");
  assert.equal(leadPersona({ owner: "" }, users), "");
  assert.equal(leadPersona({ owner: "sumiu" }, users), "");
  // o Robô SDR nunca é a persona
  assert.notEqual(botPersona([USERS[4]]), "Robô");
});
