import test from "node:test";
import assert from "node:assert/strict";
import { makeMemRepo } from "./helpers/mem-repo.js";
import { slotsForLead, wallFromNaive, sdrCloserPools, wholeHourSlots, OFFER_HOURS } from "../src/crm/agenda-slots.js";
import { sdrAgendaWindow, sdrSlotsForLead, isNationalHoliday, nationalHoliday } from "../src/sdr/sdr-agenda.js";

const NOW = wallFromNaive("2026-09-21T08:00"); // segunda-feira
const TEAM = [
  { id: "leo", name: "Leonardo Parra", roles: ["closer"], compLevel: 1 },
  { id: "jonan", name: "Jonan", roles: ["closer"], compLevel: 1 },
  { id: "jonathan", name: "Jonathan", roles: ["closer"], compLevel: 1 },
  { id: "vit", name: "Vitor Silva", roles: ["integrator"], compLevel: 3 },
  { id: "us_ric", name: "Ricardo", roles: ["closer"], compLevel: 3, saas: "leverads" },
  { id: "us_edu", name: "Eduardo Lima", roles: ["closer"], saas: "leverads" },
  { id: "us_vini", name: "Vinicius Alves", roles: ["closer"], saas: "leverads" },
  { id: "other", name: "Outro", roles: ["closer"], compLevel: 3 },
  { id: "wrong-product", name: "Leonardo", roles: ["closer"], saas: "uniquekids" },
];
const inbound = (text) => ({ direction: "in", text, at: "2026-09-21T11:00:00Z" });
async function world() {
  const repo = makeMemRepo();
  await repo.create("products", { id: "leverads", funnel: [{ stage: "Call", kind: "call" }] });
  for (const u of TEAM) await repo.create("users", u);
  return repo;
}
const options = { saas: "leverads", now: NOW, limit: 0 };

test("equipe SDR é nominal e respeita produto, independente de compLevel #R-033", () => {
  const pools = sdrCloserPools(TEAM, "leverads");
  assert.deepEqual(pools.upper.map((u) => u.id), ["leo", "jonan", "jonathan"]);
  assert.deepEqual(pools.junior.map((u) => u.id), ["vit"]);
  assert.deepEqual(pools.priceJunior.map((u) => u.id), ["us_ric", "us_edu", "us_vini"]);
  assert.deepEqual(pools.oemJunior.map((u) => u.id), ["vit", "us_edu", "us_vini"]);
});

// Oferta espontânea (Leo, 30/09): HOJE com 2h de folga + o próximo dia útil.
// NOW é segunda 08:00, então hoje entra a partir das 10h e nada de D+2.
test("S/A/B somente Leonardo/Jonan/Jonathan; C/D/E e sem nota priorizam Vitor; oferta = hoje + amanhã #R-033 #R-022", async () => {
  const repo = await world();
  for (const grade of ["S", "A", "B", "C", "D", "E", null]) {
    const { slots, requested } = await sdrSlotsForLead(repo, { ...options, grade });
    assert.ok(slots.length);
    assert.equal(requested, false);
    assert.equal(slots[0].at, "2026-09-21T10:00", "hoje entra com 2h de folga");
    assert.ok(slots.some((s) => s.at.startsWith("2026-09-22T")), "amanhã entra");
    assert.ok(slots.every((s) => s.at.startsWith("2026-09-21T") || s.at.startsWith("2026-09-22T")), "sem D+2");
    assert.ok(slots.every((s) => ["S", "A", "B"].includes(grade) ? ["leo", "jonan", "jonathan"].includes(s.closer) : s.closer === "vit"));
    assert.ok(slots.every((s) => !["us_ric", "us_edu", "us_vini"].includes(s.closer)), "time de Price fora do lead sem dor PRICE");
  }
  // Fim do expediente: hoje já não tem vaga, sobra só amanhã.
  const late = await sdrSlotsForLead(repo, { ...options, now: wallFromNaive("2026-09-21T19:00"), grade: "B" });
  assert.ok(late.slots.length && late.slots.every((s) => s.at.startsWith("2026-09-22T")));
});

// Leo, 23/10/2026: Price é call de Leonardo/Jonan/Jonathan, mesmo pra lead C/D/E.
// Leo, 08/11/2026: Price com nota D ou E vai pro Ricardo primeiro.
// Leo, 17/11/2026: Eduardo e Vinicius entram junto com o Ricardo, e a nota C
// desce pros três — Ads continua fora pra todos eles (OEM C/D/E com o Eduardo: teste abaixo).
const PRICE_JR = ["us_ric", "us_edu", "us_vini"];
test("lead de Lever Price nunca vai pro Vitor; S/A/B e sem nota ficam com os de cima, C/D/E com Ricardo/Eduardo/Vinicius #R-033", async () => {
  const repo = await world();
  for (const grade of ["S", "A", "B", "C", "D", "E", null]) {
    const price = await sdrSlotsForLead(repo, { ...options, grade, lead: { id: "p1", saas: "leverads", sourcePain: "PRICE" } });
    assert.ok(price.slots.length);
    assert.ok(price.slots.every((s) => s.closer !== "vit"), `Price nota ${grade} fora do Vitor`);
    if (["C", "D", "E"].includes(grade)) {
      assert.equal(price.pool, "price-junior");
      assert.ok(price.slots.every((s) => PRICE_JR.includes(s.closer)), `Price nota ${grade} vai pro time júnior de Price`);
    } else {
      assert.equal(price.pool, "upper");
      assert.ok(price.slots.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), `Price nota ${grade} com os de cima`);
    }
    const ads = await sdrSlotsForLead(repo, { ...options, grade, lead: { id: "a1", saas: "leverads", sourcePain: "A" } });
    assert.ok(ads.slots.every((s) => !PRICE_JR.includes(s.closer)), `Ads nota ${grade} nunca vai pro time de Price`);
  }
});

// Leo, 24/11/2026: OEM com nota C, D ou E abre a agenda do Eduardo junto com a
// do Vitor. OEM S segue com os de cima; OEM sem nota, só com o Vitor;
// o Ricardo continua fora do OEM.
// Leo, 02/12/2026: OEM com nota A ou B também é do Vitor primeiro, só dele.
// Leo, 08/12/2026: o Vinicius entra no OEM C/D/E junto com Vitor e Eduardo.
test("OEM C/D/E vai pro Vitor, Eduardo e Vinicius; A/B e sem nota só Vitor; S com os de cima #R-033", async () => {
  const repo = await world();
  const lead = { id: "o1", saas: "leverads", sourcePain: "oem" };
  for (const grade of ["S", "A", "B", "C", "D", "E", null]) {
    const oem = await sdrSlotsForLead(repo, { ...options, grade, lead });
    assert.ok(oem.slots.length);
    assert.ok(oem.slots.every((s) => s.closer !== "us_ric"), `OEM nota ${grade} fora do Ricardo`);
    if (!["C", "D", "E"].includes(grade)) assert.ok(oem.slots.every((s) => s.closer !== "us_vini"), `OEM nota ${grade} fora do Vinicius`);
    if (grade === "S") assert.ok(oem.slots.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), "OEM nota S com os de cima");
    else if (["A", "B"].includes(grade)) {
      assert.equal(oem.pool, "junior");
      assert.ok(oem.slots.every((s) => s.closer === "vit"), `OEM nota ${grade} só no Vitor`);
    } else if (grade) {
      assert.equal(oem.pool, "junior");
      assert.ok(oem.slots.every((s) => ["vit", "us_edu", "us_vini"].includes(s.closer)), `OEM nota ${grade} com Vitor, Eduardo ou Vinicius`);
    } else assert.ok(oem.slots.every((s) => s.closer === "vit"), "OEM sem nota segue só no Vitor");
  }
  // Carga do dia desempata: cada call marcada empurra a oferta pro próximo dos três.
  const vistos = [];
  for (let i = 0; i < 3; i++) {
    const { slots } = await sdrSlotsForLead(repo, { ...options, grade: "D", lead });
    vistos.push(slots[0].closer);
    await repo.create("leads", { id: `o-b${i}`, saas: "leverads", stage: "Call", closer: slots[0].closer, callAt: `2026-09-21T1${5 + i}:00` });
  }
  assert.deepEqual(new Set(vistos), new Set(["vit", "us_edu", "us_vini"]));
  // Os de cima só entram no dia em que os três lotam.
  await repo.create("agenda_blocks", { id: "ve", users: ["vit"], recur: "once", date: "2026-09-22", allDay: true });
  const soVitorLotado = await sdrSlotsForLead(repo, { ...options, grade: "C", lead });
  const amanhaSemVitor = soVitorLotado.slots.filter((s) => s.at.startsWith("2026-09-22T"));
  assert.ok(amanhaSemVitor.length && amanhaSemVitor.every((s) => ["us_edu", "us_vini"].includes(s.closer)), "amanhã fica com Eduardo e Vinicius");
  await repo.update("agenda_blocks", "ve", { users: ["vit", "us_edu"] });
  const soVinicius = await sdrSlotsForLead(repo, { ...options, grade: "C", lead });
  const amanhaVini = soVinicius.slots.filter((s) => s.at.startsWith("2026-09-22T"));
  assert.ok(amanhaVini.length && amanhaVini.every((s) => s.closer === "us_vini"), "Vitor e Eduardo lotados: amanhã é do Vinicius");
  await repo.update("agenda_blocks", "ve", { users: ["vit", "us_edu", "us_vini"] });
  const osTresLotados = await sdrSlotsForLead(repo, { ...options, grade: "C", lead });
  assert.equal(osTresLotados.pool, "junior+upper");
  const amanha = osTresLotados.slots.filter((s) => s.at.startsWith("2026-09-22T"));
  assert.ok(amanha.length && amanha.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), "os três lotados sobe pros de cima");
});

// Leo, 02/12/2026: a régua do dia vale pro OEM A/B igual vale pro resto do
// Vitor. Dia lotado dele sobe pros de cima (Eduardo e Vinicius não entram), e A/B de
// outra dor (Ads, sem dor) segue com os de cima.
test("OEM A/B só sobe pros de cima no dia em que o Vitor lota; A/B de outra dor não desce; sem o Vitor volta pros de cima #R-033", async () => {
  const repo = await world();
  const lead = { id: "o2", saas: "leverads", sourcePain: "OEM" };
  await repo.create("agenda_blocks", { id: "v", users: ["vit"], recur: "once", date: "2026-09-22", allDay: true });
  for (const grade of ["A", "B"]) {
    const result = await sdrSlotsForLead(repo, { ...options, grade, lead });
    assert.equal(result.pool, "junior+upper");
    assert.ok(result.slots.filter((s) => s.at.startsWith("2026-09-21T")).every((s) => s.closer === "vit"), "hoje segue do Vitor");
    const amanha = result.slots.filter((s) => s.at.startsWith("2026-09-22T"));
    assert.ok(amanha.length && amanha.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), "amanhã lotado do Vitor sobe pros de cima, sem o Eduardo");
    for (const sourcePain of ["A", ""]) {
      const outra = await sdrSlotsForLead(repo, { ...options, grade, lead: { id: "a2", saas: "leverads", sourcePain } });
      assert.equal(outra.pool, "upper");
      assert.ok(outra.slots.length && outra.slots.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), `nota ${grade} fora do OEM segue com os de cima`);
    }
  }
  await repo.remove("users", "vit");
  const semVitor = await sdrSlotsForLead(repo, { ...options, grade: "A", lead });
  assert.equal(semVitor.pool, "upper");
  assert.ok(semVitor.slots.length && semVitor.slots.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)));
});

test("Price C/D/E só sobe pros de cima no dia em que os três lotam; sem eles cadastrados volta pros de cima #R-033", async () => {
  const repo = await world();
  const lead = { id: "p2", saas: "leverads", sourcePain: "PRICE" };
  await repo.create("agenda_blocks", { id: "r", users: PRICE_JR, recur: "once", date: "2026-09-22", allDay: true });
  for (const grade of ["C", "D", "E"]) {
    const result = await sdrSlotsForLead(repo, { ...options, grade, lead });
    assert.equal(result.pool, "price-junior+upper");
    assert.ok(result.slots.filter((s) => s.at.startsWith("2026-09-21T")).every((s) => PRICE_JR.includes(s.closer)), "hoje segue do time de Price");
    const amanha = result.slots.filter((s) => s.at.startsWith("2026-09-22T"));
    assert.ok(amanha.length && amanha.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)), "amanhã lotado dos três sobe pros de cima");
  }
  // Um sozinho segura o dia: com Eduardo e Vinicius livres, o bloqueio do
  // Ricardo não chama os de cima.
  await repo.update("agenda_blocks", "r", { users: ["us_ric"] });
  const soRicardoLotado = await sdrSlotsForLead(repo, { ...options, grade: "C", lead });
  assert.equal(soRicardoLotado.pool, "price-junior");
  for (const id of PRICE_JR) await repo.remove("users", id);
  const semTime = await sdrSlotsForLead(repo, { ...options, grade: "E", lead });
  assert.equal(semTime.pool, "upper");
  assert.ok(semTime.slots.length && semTime.slots.every((s) => ["leo", "jonan", "jonathan"].includes(s.closer)));
});

// Carga do dia desempata dentro do pool: a call do Ricardo empurra a oferta
// seguinte pro Eduardo (Leo, 17/11/2026).
test("Price C/D/E balanceia entre Ricardo, Eduardo e Vinicius pela carga do dia #R-033", async () => {
  const repo = await world();
  const lead = { id: "p3", saas: "leverads", sourcePain: "PRICE" };
  // Cada call do dia tira a pessoa da frente da fila: três ofertas seguidas
  // caem em três closers diferentes (quem é o primeiro depende da ordem do
  // cadastro, por isso o teste olha a rotação, não o nome).
  const vistos = [];
  for (let i = 0; i < 3; i++) {
    const { slots } = await sdrSlotsForLead(repo, { ...options, grade: "C", lead });
    const quem = slots[0].closer;
    assert.ok(PRICE_JR.includes(quem));
    vistos.push(quem);
    await repo.create("leads", { id: `b${i}`, saas: "leverads", stage: "Call", closer: quem, callAt: `2026-09-21T1${5 + i}:00` });
  }
  assert.equal(new Set(vistos).size, 3, `rotação entre os três: ${vistos.join(", ")}`);
});

test("S/A/B balanceia entre os três; não desce ao Vitor com pool ausente #R-033", async () => {
  const repo = await world();
  await repo.create("leads", { id: "busy", saas: "leverads", stage: "Call", closer: "leo", callAt: "2026-09-22T15:00" });
  assert.equal((await sdrSlotsForLead(repo, { ...options, grade: "B" })).slots[0].closer, "jonan");
  for (const id of ["leo", "jonan", "jonathan"]) await repo.remove("users", id);
  assert.deepEqual((await sdrSlotsForLead(repo, { ...options, grade: "A" })).slots, []);
});

test("C/D/E só sobe quando não sobra hora no dia do Vitor, inclusive para E #R-033", async () => {
  const repo = await world();
  await repo.create("agenda_blocks", { id: "v", user: "vit", recur: "once", date: "2026-09-22", fromHour: 9, toHour: 18 });
  const partial = await sdrSlotsForLead(repo, { ...options, grade: "E" });
  assert.ok(partial.slots.every((s) => s.closer === "vit" && (s.at.startsWith("2026-09-21T") || s.at >= "2026-09-22T18:00")));
  await repo.update("agenda_blocks", "v", { allDay: true });
  const result = await sdrSlotsForLead(repo, { ...options, grade: "E" });
  assert.ok(result.slots.length);
  assert.ok(result.slots.filter((s) => s.at.startsWith("2026-09-21T")).every((s) => s.closer === "vit"), "hoje segue do Vitor");
  const amanha = result.slots.filter((s) => s.at.startsWith("2026-09-22T"));
  assert.ok(amanha.length && amanha.every((s) => s.closer !== "vit"), "amanhã lotado do Vitor sobe pros demais");
});

test("hoje e amanhã cheios ficam sem oferta; não abre D+2. Agenda manual ainda oferece outros dias #R-022", async () => {
  const repo = await world();
  for (const date of ["2026-09-21", "2026-09-22"]) await repo.create("agenda_blocks", { id: "full-" + date, users: TEAM.map((u) => u.id), recur: "once", date, allDay: true });
  assert.deepEqual((await sdrSlotsForLead(repo, { ...options, grade: "D" })).slots, []);
  assert.ok((await slotsForLead(repo, { ...options, grade: "B" })).slots.some((s) => s.at.startsWith("2026-09-23T")));
});

test("fim de semana usa segunda e nunca terça automaticamente #R-022", async () => {
  const repo = await world();
  for (const day of ["2026-09-25", "2026-09-26", "2026-09-27"]) {
    const r = await sdrSlotsForLead(repo, { ...options, now: wallFromNaive(day + "T22:00"), grade: "B" });
    assert.ok(r.slots.length);
    assert.ok(r.slots.every((s) => s.at.startsWith("2026-09-28T")));
  }
});

test("somente pedido do lead libera outra data, inclusive áudio e continuação com hora #R-032", async () => {
  const repo = await world();
  for (const [text, date] of [["Pode ser quarta?", "2026-09-23"], ["Posso na quinta às 14h", "2026-09-24"], ["Só consigo depois de amanhã", "2026-09-23"], ["Podemos dia 30/09?", "2026-09-30"], ["Quero marcar 15/10/2026", "2026-10-15"], ["Tem hoje às 14h?", "2026-09-21"], ["sexta", "2026-09-25"], ["Podemos dia 16 de novembro?", "2026-11-16"], ["Podemos 15 de outubro?", "2026-10-15"]]) {
    const messages = [inbound(text), inbound("14h")];
    const r = await sdrSlotsForLead(repo, { ...options, grade: "C", messages });
    assert.equal(r.requested, true, text);
    assert.ok(r.slots.length, text);
    assert.ok(r.slots.every((s) => s.at.startsWith(date + "T")), text);
  }
  const audio = { ...inbound(""), transcript: "Pode marcar sexta às 14h?" };
  assert.equal(sdrAgendaWindow([audio], NOW).startDate, "2026-09-25");
  for (const text of ["Tenho interesse", "Amanhã não consigo", "Não posso amanhã", "Te respondo sexta", "Comecei a vender segunda", "Não tem mais cedo?", "Comprei quinta e ainda não chegou"]) {
    assert.equal(sdrAgendaWindow([inbound(text)], NOW).requested, false, text);
  }
  assert.equal(sdrAgendaWindow([{ direction: "out", text: "Consigo sexta às 10h" }], NOW).requested, false);
});

// ── Frases REAIS dos handoffs de 17 a 30/09 (raio-x 30/09): 8 de 14 não
// viravam pedido e cada uma virou "deixa eu reservar e te confirmo" + gente.
test("negação seguida de alternativa é pedido; dia recusado antes da negação não é #R-032", () => {
  const cases = [
    ["Esse horário nao consigo pode ser quarta", "2026-09-23"],
    ["Amanhã eu não consigo. Teria que ser quarta", "2026-09-23"],
    ["Não consigo este horário. Tem quinta?", "2026-09-24"],
    ["Mais sim na terça feira", "2026-09-22"],
    ["Poderíamos passar amanhã?", "2026-09-22"],
    ["Sexta-feira às 17h", "2026-09-25"],
    ["Conseguimos quinta ou sexta?", "2026-09-24"],
    ["Amanhã não dá, só quarta", "2026-09-23"],
  ];
  for (const [text, date] of cases) {
    const w = sdrAgendaWindow([inbound(text)], NOW);
    assert.equal(w.requested, true, text);
    assert.equal(w.startDate, date, text);
  }
});

test("período do dia vira faixa de horas: com dia, no dia; sem dia, 5 dias úteis dentro da faixa #R-032", async () => {
  const repo = await world();
  const tarde = sdrAgendaWindow([inbound("Consigo no período da tarde")], NOW);
  assert.equal(tarde.requested, true);
  assert.equal(tarde.periodOnly, true);
  assert.equal(tarde.startDate, "2026-09-21");
  assert.equal(tarde.days, 5);
  assert.deepEqual([tarde.fromHour, tarde.toHour], [12, 19]);
  const apos = sdrAgendaWindow([inbound("As 9h não consigo após as15h")], NOW);
  assert.deepEqual([apos.requested, apos.fromHour, apos.toHour], [true, 15, undefined]);
  const antes = sdrAgendaWindow([inbound("só antes das 11h")], NOW);
  assert.deepEqual([antes.fromHour, antes.toHour], [undefined, 11]);
  const amanhaTarde = sdrAgendaWindow([inbound("Vamos deixar pra amanhã à tarde")], NOW);
  assert.deepEqual([amanhaTarde.startDate, amanhaTarde.days, amanhaTarde.fromHour], ["2026-09-22", 1, 12]);
  assert.equal(sdrAgendaWindow([inbound("Pode ser à tarde?")], NOW).fromHour, 12);
  // Período recusado pede o RESTO do dia (24/11, Paulo): antes era só recusa e o robô repetia a manhã.
  const semManha = sdrAgendaWindow([inbound("de manhã não consigo")], NOW);
  assert.deepEqual([semManha.requested, semManha.fromHour, semManha.toHour], [true, 12, undefined], "período recusado vira o resto do dia");
  // A lista respeita a faixa: só tarde, e só dias úteis.
  const r = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [inbound("Consigo no período da tarde")] });
  assert.ok(r.slots.length);
  assert.ok(r.slots.every((s) => Number(s.at.slice(11, 13)) >= 12 && Number(s.at.slice(11, 13)) < 19), JSON.stringify(r.slots.slice(0, 3)));
  assert.ok(r.slots.some((s) => s.at.startsWith("2026-09-23T")), "sem dia, a faixa avança pelos dias úteis");
});

test("hora solta com call marcada é o dia da call; pedido que ficou no passado é esquecido #R-032", () => {
  const w = sdrAgendaWindow([inbound("Pois 13hs estou almoçando, pode ser 14h?")], NOW, { callAt: "2026-09-21T13:00" });
  assert.deepEqual([w.requested, w.startDate, w.days, w.callDay], [true, "2026-09-21", 1, true]);
  assert.equal(sdrAgendaWindow([inbound("pode ser 14h?")], NOW).requested, false, "sem call marcada, hora solta fica na janela normal");
  const stale = sdrAgendaWindow([{ direction: "in", text: "Pode ser amanhã?", at: "2026-09-14T11:00:00Z" }], NOW);
  assert.equal(stale.requested, false);
  assert.equal(stale.startDate, "2026-09-21");
});

test("pedido sem vaga devolve as alternativas da janela normal com requestedEmpty #R-032", async () => {
  const repo = await world();
  await repo.create("agenda_blocks", { id: "full", users: TEAM.map((u) => u.id), recur: "once", date: "2026-09-23", allDay: true });
  const r = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [inbound("Pode ser quarta?")] });
  assert.equal(r.requested, true);
  assert.equal(r.startDate, "2026-09-23");
  assert.equal(r.requestedEmpty, true);
  assert.ok(r.slots.length && r.slots.every((s) => s.at.startsWith("2026-09-21T") || s.at.startsWith("2026-09-22T")));
});

test("pedido de semana seguinte aplica prioridade do Vitor em cada dia #R-033 #R-032", async () => {
  const repo = await world();
  await repo.create("agenda_blocks", { id: "v", user: "vit", recur: "once", date: "2026-09-28", allDay: true });
  const r = await sdrSlotsForLead(repo, { ...options, grade: "D", messages: [inbound("Só consigo semana que vem")] });
  assert.ok(r.slots.some((s) => s.at.startsWith("2026-09-28T") && s.closer !== "vit"));
  assert.ok(r.slots.filter((s) => !s.at.startsWith("2026-09-28T")).every((s) => s.closer === "vit"));
});

test("pedido de sábado não autoriza segunda; data inválida não abre agenda #R-032", async () => {
  const repo = await world();
  assert.deepEqual((await sdrSlotsForLead(repo, { ...options, messages: [inbound("Pode ser sábado?")] })).slots, []);
  assert.equal(sdrAgendaWindow([inbound("Podemos dia 31/09?")], NOW).requested, false);
});

test("reservas não abrem dias posteriores nem escondem vagas após o limite antigo de 16 #R-024 #R-022", async () => {
  const repo = await world();
  const available = await sdrSlotsForLead(repo, { ...options, grade: "A" });
  const holds = available.slots.slice(0, -1).map((s) => ({ at: s.at, leadId: "other" }));
  const last = await sdrSlotsForLead(repo, { ...options, grade: "A", holds, lead: { id: "new" } });
  assert.equal(last.slots.length, 1);
  assert.equal(last.slots[0].at, "2026-09-22T20:00"); // a última do pleno/sênior nominal começa 20h (R-123)
  holds.push({ at: last.slots[0].at, leadId: "other" });
  assert.deepEqual((await sdrSlotsForLead(repo, { ...options, grade: "A", holds })).slots, []);
});

// Leo, 08/10: "terça ou quarta" (o robô ofereceu segunda) e "quarta que vem"
// não viravam pedido.
test("'terça ou quarta' pede os dois dias; 'quarta que vem' e 'sexta feira também' viram pedido #R-032", () => {
  const w = sdrAgendaWindow([inbound("terça ou quarta")], NOW);
  assert.equal(w.requested, true);
  assert.equal(w.startDate, "2026-09-22");
  assert.equal(w.days, 2);
  assert.equal(sdrAgendaWindow([inbound("Conseguimos quinta ou sexta?")], NOW).days, 2);
  assert.equal(sdrAgendaWindow([inbound("quarta que vem")], NOW).startDate, "2026-09-23");
  assert.equal(sdrAgendaWindow([inbound("Quarta feira que vem fica bom?")], NOW).startDate, "2026-09-23");
  assert.equal(sdrAgendaWindow([inbound("Sexta feira também")], NOW).startDate, "2026-09-25");
  for (const text of ["fechei a loja quarta", "Amanhã não consigo", "18"]) {
    assert.equal(sdrAgendaWindow([inbound(text)], NOW).requested, false, text);
  }
});

// Leo, 13/10: o lead respondeu "só depois desse horário" a "amanhã às 9h ou às
// 11h" e o robô repetiu o mesmo par três vezes. "Parte da manhã" era o MOTIVO
// (a operação dele é de manhã), não um pedido de manhã.
test("'depois desse horário' pede acima do par oferecido; cláusula de motivo não vira pedido de período #R-032", () => {
  const offer = { direction: "out", text: "Tenho agenda para amanhã às 9h ou às 11h. Qual funciona melhor para você?", at: "2026-09-21T11:00:00Z" };
  const w = sdrAgendaWindow([offer, inbound("Infelizmente só depois desse horário,  pq a minha operação é toda na parte da manhã,  o horário da coleta é às 11:45")], NOW);
  assert.equal(w.requested, true);
  assert.equal(w.fromHour, 12);
  assert.equal(w.toHour, undefined);
  assert.equal(w.startDate, "2026-09-22", "do dia oferecido em diante");
  assert.equal(sdrAgendaWindow([offer, inbound("Tem algum horário depois desse?")], NOW).fromHour, 12);
  assert.equal(sdrAgendaWindow([offer, inbound("Consegue mais tarde?")], NOW).fromHour, 12);
  const cedo = sdrAgendaWindow([{ ...offer, text: "Consigo amanhã às 14h ou às 16h, qual fica melhor pra você?" }, inbound("antes desse horário dá?")], NOW);
  assert.equal(cedo.toHour, 14);
  assert.equal(cedo.fromHour, undefined);
  // Sem oferta antes, "depois desse" não aponta pra nada: janela normal.
  assert.equal(sdrAgendaWindow([inbound("Tem algum horário depois desse?")], NOW).requested, false);
  // Motivo sozinho não pede manhã; pedido explícito de período segue valendo.
  assert.equal(sdrAgendaWindow([inbound("pq a minha operação é toda na parte da manhã")], NOW).requested, false);
  assert.equal(sdrAgendaWindow([inbound("só consigo à tarde porque de manhã eu trabalho")], NOW).fromHour, 12);
  // Lembrete não é oferta: "depois desse" depois de um lembrete não vira restrição.
  const lembrete = { direction: "out", text: "Confirmando nossa conversa amanhã às 13h", at: "2026-09-21T11:00:00Z" };
  assert.equal(sdrAgendaWindow([lembrete, inbound("Tem algum horário depois desse?")], NOW).requested, false);
});

test("saudação 'boa tarde/boa noite' não é pedido de período; período pedido ONTEM anda pra hoje; 'como estaria sua agenda na sexta' pede sexta #R-032", async () => {
  // "Olá, boa tarde" (lido por engano como "à tarde" em 15/10/2026, Daniel).
  const oi = sdrAgendaWindow([inbound("Olá, boa tarde")], NOW);
  assert.equal(oi.requested, false);
  assert.equal(sdrAgendaWindow([inbound("Boa noite!")], NOW).requested, false);
  // Saudação + pedido de verdade na mesma frase: o pedido vale.
  assert.equal(sdrAgendaWindow([inbound("boa tarde, pode ser à tarde?")], NOW).fromHour, 12);
  // Período pedido na sexta anterior, lido na segunda: continua "à tarde", mas a partir de hoje.
  const ontem = { direction: "in", text: "Consigo no período da tarde", at: "2026-09-18T15:00:00Z" };
  const w = sdrAgendaWindow([ontem], NOW);
  assert.equal(w.periodOnly, true);
  assert.equal(w.startDate, "2026-09-21");
  assert.deepEqual([w.fromHour, w.toHour], [12, 19]);
  const repo = await world();
  const r = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [ontem] });
  assert.ok(r.slots.length > 0, "janela de período no passado tem que andar pra hoje, não zerar a oferta");
  assert.ok(r.slots.every((s) => s.at.slice(0, 10) >= "2026-09-21" && Number(s.at.slice(11, 13)) >= 12));
  // Perguntar pela nossa agenda num dia é pedir esse dia.
  const sexta = sdrAgendaWindow([inbound("Como estaria sua agenda na sexta-feira?")], NOW);
  assert.equal(sexta.requested, true);
  assert.equal(sexta.startDate, "2026-09-25");
  assert.equal(sexta.days, 1);
});

// Raio-x 28/10/2026: frases reais dos prints do Leo que o parser deixava
// passar, cada uma com o que ela tem que virar. NOW é segunda 21/09 08:00.
test("frases reais de 28/10: recusa do par, dia recusado, 'estarei livre', 'outra semana', '1800', rajada inteira #R-032 #R-040", async () => {
  const offerAt = "2026-09-21T10:30:00Z";
  const offer = (text) => ({ direction: "out", author: "sdr-bot", text, at: offerAt });
  const at = (text, t) => ({ direction: "in", text, at: t });
  // Wilian: "nesse horário não consigo" sem dia novo = os dois horários saem (exclude), janela igual.
  const wilian = sdrAgendaWindow([offer("Consigo hoje às 16h ou às 18h, qual fica melhor pra você?"), inbound("Nesse horario não consigo")], NOW);
  assert.equal(wilian.requested, false);
  assert.deepEqual(wilian.exclude, ["2026-09-21T16:00", "2026-09-21T18:00"]);
  // Alberto: rajada de 5 balões = hoje recusado ("hj não consigo", "agenda hj tá cheia") e pedido de semana que vem.
  const alberto = sdrAgendaWindow([
    offer("Consigo hoje às 14h, fica bom pra você?"),
    at("Não consigo", "2026-09-21T11:00:00Z"), at("Estou fazendo serviço que precisa meu tempo", "2026-09-21T11:00:10Z"),
    at("Hj não consigo", "2026-09-21T11:00:20Z"), at("Esse horário só semana que vem", "2026-09-21T11:00:30Z"), at("Minha agenda hj tá cheia 🙈", "2026-09-21T11:00:40Z"),
  ], NOW);
  assert.equal(alberto.requested, true);
  assert.equal(alberto.startDate, "2026-09-28");
  assert.equal(alberto.days, 5);
  assert.deepEqual(alberto.refused, ["2026-09-21"]);
  // "Minha agenda hj tá cheia" sozinha: hoje recusado, janela anda pra amanhã (antes virava PEDIDO de hoje).
  const cheia = sdrAgendaWindow([inbound("Minha agenda hj tá cheia")], NOW);
  assert.equal(cheia.requested, false);
  assert.equal(cheia.startDate, "2026-09-22");
  assert.deepEqual(cheia.refused, ["2026-09-21"]);
  // "Hj só consigo depois das 1800": hoje, a partir das 18h.
  const tarde = sdrAgendaWindow([inbound("Hj só consigo depois das 1800")], NOW);
  assert.deepEqual([tarde.requested, tarde.startDate, tarde.fromHour], [true, "2026-09-21", 18]);
  assert.equal(sdrAgendaWindow([inbound("só depois das 18:00")], NOW).fromHour, 18);
  // Claudenilson: "Hoje não conseguirei!" + "Na sexta feira estarei livre" (dois balões) = sexta.
  const claud = sdrAgendaWindow([offer("Consigo hoje às 14h ou às 16h, qual fica melhor pra você?"), at("Hoje não conseguirei!", "2026-09-21T11:00:00Z"), at("Na sexta feira estarei livre", "2026-09-21T11:00:30Z")], NOW);
  assert.deepEqual([claud.requested, claud.startDate, claud.days, claud.refused], [true, "2026-09-25", 1, ["2026-09-21"]]);
  assert.equal(sdrAgendaWindow([inbound("Na sexta feira estarei livre")], NOW).startDate, "2026-09-25");
  // Roberto: "Podemos deixar pra outra semana?" = semana que vem inteira.
  const roberto = sdrAgendaWindow([inbound("Podemos deixar pra outra semana?")], NOW);
  assert.deepEqual([roberto.requested, roberto.startDate, roberto.days], [true, "2026-09-28", 5]);
  assert.equal(sdrAgendaWindow([inbound("Eu estou em viagem. Por isso pedi pra deixar pra outra semana")], NOW).startDate, "2026-09-28");
  // Everton/VitorMatheus: fora do horário comercial = a partir das 18h.
  assert.equal(sdrAgendaWindow([inbound("Em horário comercial eu não consigo, ainda sou CLT")], NOW).fromHour, 18);
  assert.equal(sdrAgendaWindow([inbound("só depois do expediente")], NOW).fromHour, 18);
  // Mensagem nossa entre dois balões fecha a rajada; balões com mais de 10 min também.
  const separados = sdrAgendaWindow([at("Hoje não conseguirei!", "2026-09-21T11:00:00Z"), at("Na sexta feira estarei livre", "2026-09-21T11:30:00Z")], NOW);
  assert.equal(separados.startDate, "2026-09-25", "o segundo balão sozinho ainda pede sexta");
  // A lista honra tudo isso: horários recusados e dia recusado não voltam, e a janela espontânea anda.
  const repo = await world();
  const w = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [offer("Consigo hoje às 10h ou às 14h, qual fica melhor pra você?"), inbound("Nesse horario não consigo")] });
  assert.ok(w.slots.length);
  assert.ok(w.slots.every((s) => s.at !== "2026-09-21T10:00" && s.at !== "2026-09-21T14:00"), "os dois recusados saem");
  const hoje = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [offer("Consigo hoje às 10h, fica bom pra você?"), inbound("Hj não consigo")] });
  assert.ok(hoje.slots.length && hoje.slots.every((s) => !s.at.startsWith("2026-09-21T")), "hoje recusado: só amanhã em diante");
});

test("29/10 (Gustavo): 'Pode ser amanhã?' + 'Hoje no período da tarde vou estar ocupado' pede AMANHÃ e recusa hoje; 'quarta dá?' segue pedido #R-032 #R-040", () => {
  const offer = { direction: "out", author: "sdr-bot", text: "Consigo hoje às 15h ou às 17h, qual fica melhor pra você?", at: "2026-09-21T11:00:00Z" };
  const w = sdrAgendaWindow([offer, { direction: "in", text: "Pode ser amanhã?", at: "2026-09-21T11:01:00Z" }, { direction: "in", text: "Hoje no período da tarde vou estar ocupado", at: "2026-09-21T11:01:10Z" }], NOW);
  assert.deepEqual([w.requested, w.startDate, w.days, w.refused], [true, "2026-09-22", 1, ["2026-09-21"]]);
  assert.equal(sdrAgendaWindow([inbound("Hoje no período da tarde vou estar ocupado")], NOW).requested, false, "sozinha é recusa, não pedido");
  assert.equal(sdrAgendaWindow([inbound("quarta dá?")], NOW).startDate, "2026-09-23");
  assert.equal(sdrAgendaWindow([inbound("dá pra ser quarta?")], NOW).startDate, "2026-09-23");
});

// Igor (06/11): "Para mim fica melhor no primeiro horário do dia, 8, 9 horas no
// máximo" não virava pedido (o robô repetiu 13h/16h e disse que "acabou de
// ser preenchido"); e "pode ser outro dia" no turno seguinte perdia a faixa.
test("teto de hora ('até as 9h', '9 horas no máximo', 'primeiro horário') vira faixa e fica valendo no turno seguinte #R-032 #R-119 #R-028", () => {
  const igor = sdrAgendaWindow([inbound("Para mim fica melhor no primeiro horário do dia, 8, 9 horas no máximo.")], NOW);
  assert.deepEqual([igor.requested, igor.periodOnly, igor.fromHour, igor.toHour, igor.startDate, igor.days], [true, true, undefined, 10, "2026-09-21", 5]);
  assert.equal(sdrAgendaWindow([inbound("Até as 9h pra mim")], NOW).toHour, 10);
  assert.equal(sdrAgendaWindow([inbound("no máximo às 10h")], NOW).toHour, 11);
  assert.equal(sdrAgendaWindow([inbound("o mais cedo possível")], NOW).toHour, 11);
  assert.equal(sdrAgendaWindow([inbound("Primeiro horário do dia fica melhor")], NOW).toHour, 11);
  // Número sem marca de hora não é teto ("no máximo 10 pedidos por dia").
  assert.equal(sdrAgendaWindow([inbound("faço no máximo 10 pedidos por dia")], NOW).requested, false);
  // A faixa fica valendo: "pode ser outro dia" muda o dia, não a hora.
  const offer = { direction: "out", author: "sdr-bot", text: "Fica melhor quarta às 13h ou às 16h?", at: "2026-09-21T11:00:00Z" };
  const w = sdrAgendaWindow([
    offer,
    { direction: "in", text: "Para mim fica melhor no primeiro horário do dia, 8, 9 horas no máximo.", at: "2026-09-21T11:01:00Z" },
    { direction: "out", author: "sdr-bot", text: "Às 9h não tenho vaga. Consigo amanhã às 9h, fica bom pra você?", at: "2026-09-21T11:02:00Z" },
    { direction: "in", text: "Pode ser outro dia", at: "2026-09-21T11:20:00Z" },
    { direction: "in", text: "Nao tem problema", at: "2026-09-21T11:20:10Z" },
  ], NOW);
  assert.equal(w.requested, true);
  assert.equal(w.toHour, 10, "a faixa de hora acompanha o dia novo");
  assert.equal(w.carried, true);
  assert.equal(w.startDate, "2026-09-23", "'outro dia' anda dois dias úteis");
  // Faixa nova substitui a antiga.
  const w2 = sdrAgendaWindow([offer, inbound("9 horas no máximo"), { direction: "in", text: "Pensando bem, à tarde fica melhor", at: "2026-09-21T11:30:00Z" }], NOW);
  assert.deepEqual([w2.fromHour, w2.toHour], [12, 19]);
});

// Caio (04/11, R-023): hoje e amanhã só com :30 livres ofereciam "amanhã às
// 9h30"; a oferta espontânea anda pro dia útil seguinte, em hora cheia.
test("janela espontânea só com :30 livres anda um dia útil: a oferta nunca cai em hora quebrada #R-023", async () => {
  const repo = await world();
  // Consultas de 60 min às XX:30 de 2 em 2 horas, hoje (21/09) e amanhã
  // (22/09), pra equipe inteira (o C sobe pro pool sênior quando o dia do
  // Vitor enche): sobram só buracos de 60 min começando em :30.
  let n = 0;
  for (const u of TEAM) for (const day of ["2026-09-21", "2026-09-22"]) for (let h = 7; h <= 19; h += 2) {
    await repo.create("consultations", { id: `c${++n}`, owner: u.id, at: `${day}T${String(h).padStart(2, "0")}:30`, durationMin: 60 });
  }
  const raw = await slotsForLead(repo, { ...options, grade: "C", ...OFFER_HOURS, startDate: "2026-09-21", days: 2, sdr: true });
  assert.ok(raw.slots.length && raw.slots.every((s) => s.at.endsWith(":30")), `cenário: só :30 livres: ${raw.slots.map((s) => s.at.slice(5))}`);
  const { slots, extended } = await sdrSlotsForLead(repo, { ...options, grade: "C" });
  assert.ok(slots.length, "sem hora cheia hoje/amanhã a janela anda");
  assert.ok(slots.some((s) => s.at.endsWith(":00")), JSON.stringify(slots.map((s) => s.at)));
  assert.ok(slots.every((s) => s.at >= "2026-09-23T"), `oferta anda pro dia útil seguinte: ${slots.slice(0, 3).map((s) => s.at)}`);
  assert.equal(extended, true);
  assert.deepEqual(wholeHourSlots([{ at: "2026-09-22T09:30" }, { at: "2026-09-22T10:30" }]), [], "wholeHourSlots nunca devolve :30");
});

// Paulo (24/11): "Consegue de tarde?" + "De manhã eu preciso ficar na empresa"
// virou pedido de MANHÃ (o último período citado ganhava) e o robô repetiu
// "amanhã às 9h ou às 11h". No turno seguinte, "De manhã não consigo" + "Pode
// ser outro dia" + "Eu só consigo a partir das 13h" pulou a quarta inteira,
// com a tarde livre, e ofereceu quinta.
test("24/11 (Paulo): período ocupado pede o resto do dia; 'outro dia' com faixa nova começa no próximo dia útil #R-032 #R-040 #R-119", async () => {
  const offer = { direction: "out", author: "sdr-bot", text: "Consigo amanhã às 9h ou às 11h, qual fica melhor pra você?", at: "2026-09-21T11:00:00Z" };
  const at = (text, iso) => ({ direction: "in", text, at: iso });
  const tarde = sdrAgendaWindow([offer, at("Consegue de tarde?", "2026-09-21T11:01:00Z"), at("De manhã eu preciso ficar na empresa", "2026-09-21T11:01:05Z")], NOW);
  assert.deepEqual([tarde.requested, tarde.fromHour, tarde.toHour], [true, 12, 19], "a tarde pedida com todas as letras fica; a manhã ocupada não a derruba");
  for (const frase of ["De manhã eu preciso ficar na empresa", "de manhã eu trabalho", "De manhã tenho reunião", "de manhã estou na loja", "pela manhã é muito corrido"]) {
    const w = sdrAgendaWindow([offer, at(frase, "2026-09-21T11:01:00Z")], NOW);
    assert.deepEqual([w.requested, w.fromHour, w.toHour], [true, 12, undefined], `${frase}: o resto do dia`);
  }
  assert.deepEqual([sdrAgendaWindow([at("à tarde eu trabalho", "2026-09-21T11:01:00Z")], NOW).toHour], [12], "tarde ocupada = manhã");
  // Pedido de período continua pedido, inclusive com "preciso" e "tenho que".
  for (const pede of ["consigo de manhã", "preciso que seja de manhã", "tem que ser de manhã", "tenho que fazer de manhã", "de manhã fica melhor"]) {
    const w = sdrAgendaWindow([at(pede, "2026-09-21T11:01:00Z")], NOW);
    assert.deepEqual([w.requested, w.fromHour, w.toHour], [true, 8, 12], pede);
  }
  // "Outro dia" + faixa nova: amanhã (22/09) em diante, a partir das 13h. Sem faixa nova, segue pulando o dia oferecido (Igor).
  const outro = sdrAgendaWindow([offer, at("De manhã não consigo", "2026-09-21T11:02:00Z"), at("Pode ser outro dia", "2026-09-21T11:02:03Z"), at("Eu só consigo a partir das 13h", "2026-09-21T11:02:10Z")], NOW);
  assert.deepEqual([outro.requested, outro.startDate, outro.days, outro.fromHour], [true, "2026-09-22", 5, 13]);
  assert.equal(sdrAgendaWindow([offer, at("Pode ser outro dia", "2026-09-21T11:02:00Z")], NOW).startDate, "2026-09-23");
  // A lista honra: amanhã à tarde entra, a manhã não.
  const repo = await world();
  const r = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [offer, at("De manhã não consigo", "2026-09-21T11:02:00Z"), at("Pode ser outro dia", "2026-09-21T11:02:03Z"), at("Eu só consigo a partir das 13h", "2026-09-21T11:02:10Z")] });
  assert.equal(r.slots[0].at, "2026-09-22T13:00", JSON.stringify(r.slots.slice(0, 3)));
  assert.ok(r.slots.every((s) => Number(s.at.slice(11, 13)) >= 13));
});

// Ézio (17/11): oferta "hoje às 18h ou às 20h", "Tenho compromisso das 18 as 21"
// e o robô repetiu o mesmo par.
test("17/11 (Ézio): 'tenho compromisso' sobre o par oferecido é recusa: os horários saem da lista #R-040", async () => {
  const offer = { direction: "out", author: "sdr-bot", text: "Consigo hoje às 18h ou às 20h, qual fica melhor pra você?", at: "2026-09-21T11:00:00Z" };
  const w = sdrAgendaWindow([offer, { direction: "in", text: "Tenho compromisso das 18 as 21", at: "2026-09-21T11:01:00Z" }], NOW);
  assert.deepEqual(w.exclude, ["2026-09-21T18:00", "2026-09-21T20:00"]);
});

// Fernanda (19/11): na véspera do feriado de 20/11 o robô ofereceu "amanhã às
// 9h ou às 11h" e a SDR desfez ("perdão, amanhã é feriado").
test("19/11 (Fernanda): feriado nacional não entra na oferta do robô; a janela espontânea anda pro próximo dia útil #R-022", async () => {
  assert.deepEqual(["2026-09-07", "2026-11-20", "2026-12-25", "2027-01-01", "2027-03-26", "2026-09-08"].map(isNationalHoliday), [true, true, true, true, true, false]);
  // Decisão do Leo (24/11): todos os nacionais, inclusive os móveis. 2027: Páscoa em 28/03.
  assert.deepEqual(["2027-02-08", "2027-02-09", "2027-03-26", "2027-05-27", "2027-04-21", "2027-05-01", "2027-10-12", "2027-11-02", "2027-11-15"].map(nationalHoliday),
    ["Carnaval", "Carnaval", "Sexta-feira Santa", "Corpus Christi", "Tiradentes", "Dia do Trabalho", "Nossa Senhora Aparecida", "Finados", "Proclamação da República"]);
  assert.deepEqual(["2026-02-16", "2026-02-17", "2026-04-03", "2026-06-04", "2027-02-10", "2027-03-29"].map(isNationalHoliday), [true, true, true, true, false, false]);
  const repo = await world();
  const sexta = wallFromNaive("2026-09-04T15:00"); // sexta à tarde; segunda 07/09 é feriado
  const r = await sdrSlotsForLead(repo, { ...options, now: sexta, grade: "C", messages: [] });
  assert.ok(r.slots.length, "tem oferta");
  assert.ok(r.slots.every((s) => !s.at.startsWith("2026-09-07")), JSON.stringify(r.slots.map((s) => s.at).slice(0, 6)));
  const pedido = await sdrSlotsForLead(repo, { ...options, now: sexta, grade: "C", messages: [{ direction: "in", text: "pode ser segunda?", at: "2026-09-04T18:00:00Z" }] });
  assert.ok(pedido.slots.every((s) => !s.at.startsWith("2026-09-07")), "pedido no feriado recebe alternativas, nunca o feriado");
});

// Joao (23/11): pediu uma hora exata que o time do lead não tinha; os closers
// de cima só entravam em dia sem NENHUM horário do júnior.
test("23/11 (Joao): com anyPool os closers de cima cobrem a hora exata que o júnior não tem; sem ele a régua do dia segue #R-033", async () => {
  const repo = await world();
  await repo.create("agenda_blocks", { id: "vit-13", users: ["vit"], recur: "once", date: "2026-09-22", fromHour: 13, toHour: 14 });
  const base = await sdrSlotsForLead(repo, { ...options, grade: "C", messages: [inbound("pode ser amanhã?")] });
  assert.ok(base.slots.length && !base.slots.some((s) => s.at === "2026-09-22T13:00"), "o júnior não tem 13h e os de cima não entram no dia dele");
  const fit = await sdrSlotsForLead(repo, { ...options, grade: "C", anyPool: true, messages: [inbound("pode ser amanhã?")] });
  const treze = fit.slots.find((s) => s.at === "2026-09-22T13:00");
  assert.ok(treze && ["leo", "jonan", "jonathan"].includes(treze.closer), JSON.stringify(treze));
  assert.equal(fit.slots.find((s) => s.at === "2026-09-22T09:00")?.closer, "vit", "onde o júnior tem horário, é dele");
});
