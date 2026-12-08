// GET /api/sdr/agenda: a agenda como o robô SDR a enxerga, a partir de um dia
// (consulta do agente SDR que roda fora do cockpit). Só leitura.
import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { holdSlots, wallNow } from "../src/crm/agenda-slots.js";

const { registerRoutes } = await import("../src/routes.js");

// Próximo dia útil a pelo menos `min` dias de hoje, no relógio de Brasília.
function businessDay(min) {
  const d = wallNow();
  d.setUTCDate(d.getUTCDate() + min);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function world() {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", name: "LeverAds", funnel: [{ stage: "Novo lead", kind: "novo" }, { stage: "Call agendada", kind: "call" }] });
  for (const u of [{ id: "leo", name: "Leonardo Parra", roles: ["closer"], compLevel: 1 }, { id: "vit", name: "Vitor Silva", roles: ["closer"], compLevel: 3 }]) await repo.create("users", u);
  await repo.create("leads", { id: "ana", saas: "leverads", name: "Ana", stage: "Novo lead" });
  await repo.create("leads", { id: "bia", saas: "leverads", name: "Bia", stage: "Novo lead" });
  return repo;
}

test("agenda do robô a partir de um dia: passa do corte da grade manual, sem almoço e dentro da janela de oferta", async (t) => {
  const repo = await world();
  const app = Fastify();
  registerRoutes(app, repo, {});
  t.after(() => app.close());
  const from = businessDay(9);
  const r = await app.inject({ method: "GET", url: `/api/sdr/agenda?saas=leverads&lead=ana&from=${from}&days=2` });
  assert.equal(r.statusCode, 200);
  const { slots } = r.json();
  assert.ok(slots.length > 30, `devolve o dia inteiro, não só 30 horários (${slots.length})`);
  assert.ok(slots.every((s) => s.at >= `${from}T00:00`), "nada antes do dia pedido");
  const hours = slots.map((s) => Number(s.at.slice(11, 13)) * 60 + Number(s.at.slice(14, 16)));
  assert.ok(hours.every((m) => m >= 8 * 60 && m + 60 <= 21 * 60), "só a janela de oferta do robô");
  assert.ok(hours.every((m) => !(m < 13 * 60 && m + 60 > 12 * 60)), "nenhuma conversa encosta no almoço");
});

test("agenda do robô tira o horário que outro lead está segurando e devolve a quem segura", async (t) => {
  const repo = await world();
  const app = Fastify();
  registerRoutes(app, repo, {});
  t.after(() => app.close());
  const from = businessDay(9);
  const held = `${from}T10:00`;
  const before = (await app.inject({ method: "GET", url: `/api/sdr/agenda?saas=leverads&lead=bia&from=${from}&days=1` })).json().slots;
  // Só há dúvida de reserva quando o horário some pra todo closer: os dois do mundo ficam com o mesmo horário preso.
  await holdSlots(repo, { saas: "leverads", leadId: "ana", slots: [{ at: held }] });
  const other = (await app.inject({ method: "GET", url: `/api/sdr/agenda?saas=leverads&lead=bia&from=${from}&days=1` })).json().slots;
  const owner = (await app.inject({ method: "GET", url: `/api/sdr/agenda?saas=leverads&lead=ana&from=${from}&days=1` })).json().slots;
  assert.ok(before.some((s) => s.at === held), "o horário estava livre");
  assert.ok(!other.some((s) => s.at === held), "outro lead não vê o horário reservado");
  assert.ok(owner.some((s) => s.at === held), "quem recebeu a oferta continua vendo");
});

test("agenda do robô recusa pedido sem produto ou com dia mal escrito", async (t) => {
  const repo = await world();
  const app = Fastify();
  registerRoutes(app, repo, {});
  t.after(() => app.close());
  assert.equal((await app.inject({ method: "GET", url: "/api/sdr/agenda" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/sdr/agenda?saas=leverads&from=sexta" })).statusCode, 400);
});

// Bloqueios e compromissos da Agenda do CRM novo (R-131): a ponte do OpenBot
// manda as ocorrências e a agenda do robô passa a respeitar.
test("bloqueio do CRM novo tira o horário da oferta, e o dia bloqueado inteiro passa pro time de cima #R-131", async (t) => {
  const repo = await world();
  const app = Fastify();
  registerRoutes(app, repo, {});
  t.after(() => app.close());
  const from = businessDay(9);
  const agenda = async () => (await app.inject({ method: "GET", url: `/api/sdr/agenda?saas=leverads&lead=ana&from=${from}&days=1` })).json().slots;
  const send = (blocks) => app.inject({ method: "POST", url: "/api/sdr/agent/blocks", payload: { blocks } });

  const before = await agenda();
  assert.equal(before.find((s) => s.at === `${from}T10:00`)?.closer, "vit", "lead sem nota: o dia é do Vitor");

  // O Vitor bloqueou das 10h às 11h lá: a conversa das 10h e as que encostam nela saem.
  assert.equal((await send([{ user: "vit", date: from, allDay: false, fromHour: 10, toHour: 11 }])).statusCode, 200);
  const blocked = (await agenda()).map((s) => s.at);
  for (const hour of ["09:30", "10:00", "10:30"]) assert.ok(!blocked.includes(`${from}T${hour}`), `${hour} saiu da oferta`);
  assert.ok(blocked.includes(`${from}T11:00`), "o horário logo depois do bloqueio continua");

  // Dia inteiro bloqueado: o dia deixa de ser dele e os de cima entram.
  assert.equal((await send([{ user: "vit", date: from, allDay: true }])).statusCode, 200);
  const day = await agenda();
  assert.ok(day.length > 0 && day.every((s) => s.closer === "leo"), "o dia bloqueado do Vitor vai pro Leonardo");

  // Lista torta é recusada inteira e a anterior continua valendo.
  assert.equal((await send([{ user: "vit", date: "09/12/2026", allDay: true }])).statusCode, 400);
  assert.equal((await send([{ user: "vit", date: from, fromHour: 11, toHour: 10 }])).statusCode, 400);
  assert.ok((await agenda()).every((s) => s.closer === "leo"), "a lista anterior não foi trocada");

  // A lista que chega é o estado: bloqueio apagado lá devolve o horário aqui.
  assert.equal((await send([])).statusCode, 200);
  assert.deepEqual(await agenda(), before);
  assert.equal((await repo.list("agenda_blocks")).length, 0, "nada entra no agenda_blocks, que o Espelho copia de volta");
});
