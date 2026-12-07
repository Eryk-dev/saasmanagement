// O robô SDR como PESSOA do time (Leo, 07/12/2026): call marcada pelo próprio
// robô deixa o lead com o SDR (owner) "Robô SDR", pra separar no placar, no
// Painel de vendas e no CRM novo o que o robô agendou do que a Manuela e a Ana
// agendaram ligando. O usuário nasce na migração `ensureSdrBotUser`, sem senha
// e sem papel: não loga, não entra no rodízio de leads novos (autoLeadOwner só
// olha papel "sdr") nem em picker de SDR.
//
// O id NÃO é o autor interno das mensagens e activities do robô ("sdr-bot",
// SDR_AUTHOR em sdr/sdr-flow.js): o cérebro, os lembretes e os placares
// separam gente de robô por "o autor é um usuário?", e um usuário chamado
// "sdr-bot" faria o robô ler as próprias mensagens como de humano e se calar.
//
// Em `shared/` porque o Meu dia (web) usa a mesma leitura.
export const SDR_BOT_AUTHOR = "sdr-bot";
export const SDR_BOT_USER = "robo-sdr";
export const SDR_BOT_USER_NAME = "Robô SDR";

// Dono HUMANO do lead: o robô não atende fila. Card dele numa etapa de SDR (No
// show, Qualificando depois de desmarcar, reentrada) vale como card sem dono:
// cai na fila do time e pra quem tem o papel de SDR, igual a lead sem owner.
export const humanOwnerOf = (lead) => {
  const owner = String(lead?.owner || "");
  return owner === SDR_BOT_USER ? "" : owner;
};
