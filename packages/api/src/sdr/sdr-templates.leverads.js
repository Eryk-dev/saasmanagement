// Templates de WhatsApp do SDR automatizado (Meta exige template aprovado pra
// mensagem INICIADA pelo negócio fora da janela de 24h). Submetidos pela rota
// POST /api/whatsapp/templates/sdr-setup (routes.sdr.js); a aprovação da Meta
// leva de minutos a dias, por isso a submissão é a Fase 0 do projeto.
//
// Os nomes são contrato com o motor (sdr-flow.js lê product.sdrBot.templates,
// que tem estes nomes como default) — renomear aqui exige renomear lá.
// Categoria: primeiro toque é MARKETING (recontato pós-form, régua da Meta);
// confirmação/lembrete/resgate são UTILITY (compromisso marcado). A Meta pode
// recategorizar na revisão; o que importa pro envio é estar APPROVED.
//
// Copy: sem travessão (regra da casa), curta, 1 pergunta por vez, e a
// confirmação VENDE a call no formato que fecha (demo dentro da conta) e puxa
// o sócio (decisor ausente = 0/5 no histórico de pitch).
// v2 do 1º toque e da confirmação (22/08, correção do Leo): a gente NÃO entra
// nas contas do lead — a call é uma DEMONSTRAÇÃO da ferramenta funcionando.
// Template aprovado não pode ser editado sem nova revisão, e nome apagado fica
// 30 dias bloqueado na Meta; por isso versão nova com sufixo _v2 (o motor
// aponta pro _v2 por default; os antigos ficam órfãos na WABA, sem uso).
// Copy calibrada na mineração do histórico real (ago/2026): abertura "Oiii" da
// persona do número, zero emoji digitado, referência ao diagnóstico, pergunta
// única no fim. Lembrete e resgate reaproveitam as mensagens que o time JÁ
// manda na mão e que comprovadamente respondem/recuperam.
export const SDR_TEMPLATES = [
  // 1º toque POR DOR DE ORIGEM (copys validadas pelo Leo, 23/08): a abertura é
  // pergunta de DESCOBERTA ("isso ajudaria na sua operação?"), não convite de
  // agenda — o horário entra na resposta seguinte, quando o lead engaja.
  {
    name: "sdr_primeiro_toque_multi",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii, {{1}}. {{2}} falando, da LeverAds. Recebi seu diagnóstico aqui: {{3}}. A LeverAds te ajuda a gerenciar múltiplas contas de Mercado Livre e Shopee de forma automática, com clonagem de anúncios, estoque, atendimento e edição em um lugar só. Isso ajudaria na sua operação hoje?",
    example: ["Rafael", "Manuela", "3 a 5 contas de autopeças"],
  },
  // Lead SEM dor de anúncio que marcou 1 conta (R-133, Ana 10/12/2026): o
  // multi-contas não é o caso dele; a abertura pergunta a dor.
  {
    name: "sdr_primeiro_toque_uma_conta",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii, {{1}}. {{2}} falando, da LeverAds. Recebi seu diagnóstico aqui: {{3}}. Me conta, o que mais pesa hoje na sua operação: preço e margem, criação de anúncio ou outra coisa?",
    example: ["Rafael", "Manuela", "1 conta · até 500 anúncios"],
  },
  {
    name: "sdr_primeiro_toque_oem",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii, {{1}}. {{2}} falando, da LeverAds. Recebi seu diagnóstico aqui: {{3}}. A LeverAds cria o anúncio completo da sua autopeça só com o OEM (part number): fotos, título de 200 caracteres, descrição e compatibilidade inteira, pronto pra revisar e publicar em menos de 5 minutos. Isso ajudaria na sua operação?",
    example: ["Rafael", "Manuela", "3 a 5 contas de autopeças"],
  },
  // Fallback do 1º toque enquanto os dois de cima não estiverem aprovados.
  {
    name: "sdr_primeiro_toque_v2",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii, {{1}}. {{2}} falando, da LeverAds. Recebi seu diagnóstico aqui: {{3}}. Consigo te mostrar a plataforma funcionando ao vivo, numa demonstração rápida. Ainda essa semana, qual período fica melhor pra você: manhã ou tarde?",
    example: ["Rafael", "Manuela", "3 a 5 contas de autopeças"],
  },
  {
    name: "sdr_confirmacao_call_v2",
    category: "UTILITY",
    language: "pt_BR",
    body: "Fechado, {{1}}! Nossa call fica {{2}} então. Nosso especialista vai te fazer uma demonstração ao vivo, com a ferramenta clonando anúncios na prática. Se tiver sócio ou alguém que decida junto, traz pra call que a conversa rende mais. Qualquer coisa me chama por aqui!",
    example: ["Rafael", "amanhã às 10h"],
  },
  // Segundo toque: 1º toque sem NENHUMA resposta há 24h. É a retomada que a
  // Manuela já manda na mão (mineração ago/2026, dezenas de usos): curta e
  // pedindo só um ok.
  {
    name: "sdr_retomada_conversa",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Vamos retomar nossa conversa sobre a LeverAds? Me dá um ok aqui, por favor",
    example: ["Rafael"],
  },
  // RETOMADA DIÁRIA nos 7 dias úteis da SDR dona do lead (R-127, Leo
  // 07/12/2026): revezam com a de cima, uma por dia útil a partir das 9h, nunca
  // a mesma do dia anterior. Textos aprovados pelo Leo em 07/12, cada um com
  // um começo diferente ("mude apenas o começo, está tudo igual"). O nome fica
  // no meio da frase: a Meta recusa variável no começo ou no fim do corpo.
  {
    name: "sdr_retomada_horario",
    category: "MARKETING",
    language: "pt_BR",
    body: "Bom dia, {{1}}! Fiquei de te mostrar como a LeverAds funciona na prática. Qual o melhor horário pra gente conversar hoje?",
    example: ["Rafael"],
  },
  {
    name: "sdr_retomada_demonstracao",
    category: "MARKETING",
    language: "pt_BR",
    body: "Passando aqui, {{1}}: consigo um horário com nosso especialista pra te mostrar a LeverAds funcionando ao vivo, numa demonstração rápida. Posso reservar um pra você?",
    example: ["Rafael"],
  },
  {
    name: "sdr_retomada_rotina",
    category: "MARKETING",
    language: "pt_BR",
    body: "Sei que a rotina de quem vende em marketplace é corrida, {{1}}, então vou ser rápida: ainda faz sentido a gente conversar sobre a LeverAds?",
    example: ["Rafael"],
  },
  {
    name: "sdr_retomada_atendimento",
    category: "MARKETING",
    language: "pt_BR",
    body: "Não quero deixar seu atendimento parado, {{1}}. Quer que eu te mostre o que a LeverAds resolve na sua operação?",
    example: ["Rafael"],
  },
  // Retomada da NUTRIÇÃO (campanha de resgate do backlog): quem já disse "não
  // agora" ouve novidade, não cobrança. Curta, 1 pergunta, sem promessa de
  // número (claim em template de marketing arrisca reprovação na Meta).
  {
    name: "sdr_retomada_novidades",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Aqui é a {{2}}, da LeverAds. Seguimos ajudando lojas de marketplace a espelhar contas e criar anúncios de autopeças só com o código OEM. Se quiser retomar de onde paramos, me dá um ok que eu te mostro as novidades",
    example: ["Rafael", "Manuela"],
  },
  // ÚLTIMO degrau da escada de retomada (Leo, 26/08), antes do card cair pra
  // Nutrição. Não é mais uma cobrança: é a mensagem de ENCERRAMENTO, que dá
  // permissão explícita pro não. Na prática é ela que separa quem estava só
  // ocupado de quem morreu, e o lead que responde aqui volta quente. Sem
  // pergunta de agenda: pedir horário de quem ignorou três mensagens é o que
  // faz a pessoa bloquear.
  {
    name: "sdr_encerramento_atendimento",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Como não consegui falar com você por aqui, vou encerrar seu atendimento e parar de te chamar. Se ainda fizer sentido conhecer a LeverAds, me manda um ok que eu retomo na hora",
    example: ["Rafael"],
  },
  {
    name: "sdr_lembrete_conversa",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}! Está tudo certo pra nossa conversa {{2}}? Nosso especialista vai estar te esperando pra te mostrar como escalar sua operação nos marketplaces. Te espero lá!",
    example: ["Rafael", "hoje às 14h"],
  },
  // Lembrete COM o link do Meet (raio-x 17/09): com a janela de 24h fechada o
  // lembrete antigo saía sem lugar nenhum e ~22 leads ficaram perguntando "vão
  // mandar algum link?". Pede uma ação concreta (por onde vai entrar) em vez de
  // um "ok" solto, que foi furo em 11 conversas.
  // v2 (Leo, 17/09): sem perguntar por onde a pessoa entra; recomenda o
  // computador por perto e pede a confirmação. Nome novo porque a Meta não
  // aceita trocar o corpo de um template já submetido pelo mesmo nome.
  {
    name: "sdr_lembrete_link2",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}! Nossa conversa é {{2}} e nosso especialista já separou o horário. O link pra entrar é este: {{3}}. Se for entrar pelo celular, vale ter um computador por perto: na tela grande você acompanha e entende melhor a demonstração. Me confirma por aqui que está tudo certo?",
    example: ["Rafael", "hoje às 14h", "https://meet.google.com/abc-defg-hij"],
  },
  // 2ª tentativa do NO-SHOW (24h depois do furo, Leo 24/08). Sai sempre por
  // template: um dia depois a janela de 24h da Meta já fechou. Leva os DOIS
  // horários reais da agenda no corpo — oferta fechada converte muito mais que
  // "me diz um horário".
  {
    name: "sdr_remarcar_noshow",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}, consegui dois horários novos com nosso especialista: {{2}} ou {{3}}. Qual fica melhor pra você?",
    example: ["Rafael", "amanhã às 10h", "amanhã às 15h"],
  },
  {
    name: "sdr_resgate_conversa",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}, passei no nosso horário marcado e não te encontrei, acontece! Quer que eu remarque? Me diz um horário que fica bom pra você que eu já reservo.",
    example: ["Rafael"],
  },
  // ── ROTEIRO LEVER OEM (doc do Leo, 05/10/2026) ─────────────────────────────
  // Lead que veio pelo OEM segue um roteiro fixo (sdr-brain.js, oem*Parts).
  // Estes são os pontos do roteiro que podem sair com a janela de 24h FECHADA
  // e por isso precisam de template: a abordagem (M1), a confirmação da
  // manhã (8h), o lembrete de 2h com o link e o de 10 min. Submeter pelo
  // sdr-setup; até a aprovação o motor cai nos templates genéricos de cima.
  // Começam e terminam com texto fixo (regra da Meta pra variável nas pontas).
  {
    name: "sdr_primeiro_toque_oem_v2",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Recebemos aqui seu interesse, com o Lever OEM você digita o código e recebe o anúncio completo, com fotos, título de 200 caracteres, descrição e compatibilidade, pronto para revisar e publicar no Mercado Livre e Shopee. Isso ajudaria na sua operação?",
    example: ["Roberto"],
  },
  {
    name: "sdr_lembrete_manha_oem",
    category: "UTILITY",
    language: "pt_BR",
    body: "Bom dia {{1}}, tudo bom? Temos um horário reservado para {{2}}, tudo certo? Na reunião vamos te mostrar na prática o passo a passo para criar anúncios completos em escala, explicar as funcionalidades da plataforma e tirar todas suas dúvidas. Posso contar com sua presença? Caso não consiga comparecer, me sinalize para liberar seu horário, por favor.",
    example: ["Roberto", "hoje às 11h"],
  },
  // A MESMA confirmação da manhã COM A FOTO do documento (tela "É assim que ele
  // fica no ar", anúncio publicado): cabeçalho de imagem + corpo. O sdr-setup lê
  // o arquivo de src/assets e sobe como exemplo; no envio o motor anexa o media
  // id do número. Enquanto não aprovado, a versão só-texto cobre.
  {
    name: "sdr_lembrete_manha_oem_img",
    category: "UTILITY",
    language: "pt_BR",
    headerImage: "sdr/oem-anuncio-no-ar.jpg",
    body: "Bom dia {{1}}, tudo bom? Temos um horário reservado para {{2}}, tudo certo? Na reunião vamos te mostrar na prática o passo a passo para criar anúncios completos em escala, explicar as funcionalidades da plataforma e tirar todas suas dúvidas. Posso contar com sua presença? Caso não consiga comparecer, me sinalize para liberar seu horário, por favor.",
    example: ["Roberto", "hoje às 11h"],
  },
  {
    name: "sdr_lembrete_link_oem",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}, nossa conversa é {{2}}. O link pra entrar é este: {{3}}. Qualquer imprevisto por favor me avise.",
    example: ["Roberto", "hoje às 16h", "https://meet.google.com/abc-defg-hij"],
  },
  {
    name: "sdr_lembrete_10min_oem",
    category: "UTILITY",
    language: "pt_BR",
    body: "Oi {{1}}, nossa conversa começa em 10 minutos! O link pra entrar é este: {{2}}. Te esperamos lá!",
    example: ["Roberto", "https://meet.google.com/abc-defg-hij"],
  },
  // Lead que veio pelo PRICE (roteiro de 08/10, copy do Leo) anda no mesmo
  // roteiro do OEM com copy própria: abordagem (M1) e confirmação da manhã
  // são por produto; 2h e 10min reaproveitam os *_oem (só horário e link).
  {
    name: "sdr_primeiro_toque_price",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Recebemos aqui seu interesse, com o Lever Price você cadastra uma vez só o custo, a margem e o imposto de cada produto e, a partir daí, tudo acontece de forma automática: a plataforma confere seus anúncios no Mercado Livre 24 horas por dia, a cada minuto, mantém seu lucro dentro do esperado e ainda coloca seus produtos nas melhores promoções do ML: relâmpago, campanhas como Black Friday e 10.10, rebate e, quando não tem nenhuma delas, cria a promoção do vendedor pra seu anúncio nunca ficar fora de oferta. Isso ajudaria na sua operação?",
    example: ["Roberto"],
  },
  {
    name: "sdr_lembrete_manha_price",
    category: "UTILITY",
    language: "pt_BR",
    body: "Bom dia {{1}}, tudo bom? Temos um horário reservado para {{2}}, tudo certo? Na reunião vamos te mostrar na prática como o Lever Price cuida do preço e das promoções dos seus anúncios, além de tirar todas suas dúvidas. Posso contar com sua presença? Caso não consiga comparecer, me sinalize para liberar seu horário, por favor.",
    example: ["Roberto", "hoje às 11h"],
  },
  // ── INDICAÇÃO (Leo, 28/10/2026) ──────────────────────────────────────────
  // Lead pediu pra falar com outra pessoa ("chama a Larissa", cartão de
  // contato): o motor cria o card do indicado e chama por este template,
  // dizendo quem indicou. Até a Meta aprovar, o motor pede pro time chamar.
  {
    name: "sdr_indicacao",
    category: "MARKETING",
    language: "pt_BR",
    body: "Oiii {{1}}, tudo bem? Aqui é a Manuela, da LeverAds. {{2}} me passou seu contato e pediu pra eu te explicar como funciona o {{3}}. Posso te mostrar por aqui?",
    example: ["Larissa", "Alexandre", "Lever OEM"],
  },
];
