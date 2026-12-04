import React from "react";
import { api } from "../lib/api.js";
import { fmt } from "../lib/format.js";
import { Segmented, Card, LineChart } from "../components/viz.jsx";
import { FunilHorizontal, InfoNota } from "../components/story.jsx";
import { useIsMobile } from "../lib/responsive.js";
import {
  JANELAS, buildLojas, buildBanco, buildAnuncios, buildSerieInstalacoes, custoPor, haQuanto, reais,
} from "../lib/elo-install-funnel.js";

// Funil de instalação ao vivo — abre a tela "Análise do App" do Elo.
// Responde, sem sair do cockpit: quantas instalações os anúncios trouxeram e até
// onde cada instalação foi dentro do app. Os números vêm de
// GET /api/elo/install-funnel (agregados do banco do Elo); a tela repete o
// pedido sozinha enquanto a aba está aberta.

const ATUALIZA_A_CADA_MS = 30_000;
// Anúncio | loja | gasto | impressões | toques | instalações | custo por instalação
// (+ começaram | responderam | teste grátis, quando o app já avisa esses passos à Meta)
const gridAnuncios = (extras) => `minmax(190px, 2.2fr) minmax(64px, 0.8fr) repeat(${5 + extras}, minmax(72px, 1fr))`;

function Numero({ rotulo, valor, nota }) {
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", minWidth: 0 }}>
      <span className="kicker">{rotulo}</span>
      <span className="tnum" style={{ fontSize: 17, fontWeight: 700, marginTop: 2 }}>{valor}</span>
      <span style={{ fontSize: 11.5, color: "var(--fg-4)" }}>{nota}</span>
    </span>
  );
}

function BlocoLoja({ loja }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 14.5 }}>{loja.label}</strong>
        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>
          {reais(loja.gasto)} · {fmt.int(loja.impressoes)} impressões
          {loja.custoPorInstalacao != null && ` · ${reais(loja.custoPorInstalacao)} por instalação`}
        </span>
      </div>
      <div>
        <div className="kicker" style={{ marginBottom: 6 }}>anúncio · contado pela Meta</div>
        <FunilHorizontal bare piso={0} degraus={loja.anuncio} />
      </div>
      {loja.temApp ? (
        <div>
          <div className="kicker" style={{ marginBottom: 6 }}>dentro do app · gravado pelo app</div>
          <FunilHorizontal bare degraus={loja.dentro} />
          {loja.observacoes.length > 0 && (
            <div style={{ fontSize: 11.5, color: "var(--fg-4)", marginTop: 6 }}>{loja.observacoes.join(" · ")}</div>
          )}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "var(--fg-4)" }}>
          Os passos dentro do app, separados por loja, aparecem aqui quando houver instalação da versão 1.1.1.
        </div>
      )}
    </div>
  );
}

// Só os anúncios das campanhas de app: os da campanha de site não instalam nada
// (o resultado deles está na tela Landing pages).
function TabelaAnuncios({ linhas }) {
  // Passos depois da instalação, por anúncio: só existem quando o app (1.1.1+)
  // avisa a Meta. Antes disso seriam três colunas de zero.
  const temPassos = linhas.some((r) => r.comecaram > 0 || r.responderam > 0 || r.testes > 0);
  const grid = { display: "grid", gridTemplateColumns: gridAnuncios(temPassos ? 3 : 0), gap: 14, padding: "11px var(--inset-x)", alignItems: "center" };
  const num = { textAlign: "right" };
  return (
    <div className="tbl-x">
      <div>
        <div className="kicker" style={{ ...grid, background: "var(--bg-inset)" }}>
          <span>Anúncio</span><span>Loja</span><span style={num}>Gasto</span><span style={num}>Impressões</span>
          <span style={num}>Toques</span><span style={num}>Instalações</span><span style={num}>Por instalação</span>
          {temPassos && <><span style={num}>Começaram</span><span style={num}>Responderam</span><span style={num}>Teste grátis</span></>}
        </div>
        {linhas.map((r) => (
          <div key={r.key} style={{ ...grid, borderTop: "1px solid var(--line-1)", fontSize: 13 }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{r.anuncio}</span>
            <span style={{ color: "var(--fg-3)" }}>{r.loja}</span>
            <span className="tnum" style={num}>{reais(r.gasto)}</span>
            <span className="tnum" style={num}>{fmt.int(r.impressoes)}</span>
            <span className="tnum" style={num}>{fmt.int(r.toques)}</span>
            <strong className="tnum" style={num}>{fmt.int(r.instalacoes)}</strong>
            <span className="tnum" style={num}>{reais(r.custoPorInstalacao)}</span>
            {temPassos && <>
              <span className="tnum" style={num}>{fmt.int(r.comecaram)}</span>
              <span className="tnum" style={num}>{fmt.int(r.responderam)}</span>
              <span className="tnum" style={num}>{fmt.int(r.testes)}</span>
            </>}
          </div>
        ))}
      </div>
    </div>
  );
}

// `initial` ({ data } ou { error }) entrega a resposta pronta: o teste de render
// (scripts/smoke-ssr.mjs) usa pra desenhar cada estado sem rodar o efeito.
function InstallFunnelLive({ initial } = {}) {
  const [janela, setJanela] = React.useState("0");
  const [data, setData] = React.useState(initial?.data ?? null);
  const [error, setError] = React.useState(initial?.error ?? "");
  const [loading, setLoading] = React.useState(!initial);
  const mobile = useIsMobile();

  React.useEffect(() => {
    let dead = false;
    const carregar = (primeira) => {
      if (primeira) setLoading(true);
      api.eloInstallFunnel(janela)
        // Resposta vazia não apaga o que já está na tela: fica o último número bom.
        .then((d) => { if (!dead && d) { setData(d); setError(""); } })
        .catch((e) => { if (!dead) setError(e?.message || "falhou"); })
        .finally(() => { if (!dead) setLoading(false); });
    };
    carregar(true);
    // Só repete com a aba à vista: aba esquecida aberta não fica batendo no banco.
    const timer = setInterval(() => { if (document.visibilityState === "visible") carregar(false); }, ATUALIZA_A_CADA_MS);
    return () => { dead = true; clearInterval(timer); };
  }, [janela]);

  const seletor = <Segmented value={janela} options={JANELAS} onChange={setJanela} />;
  // No celular o seletor não cabe ao lado do título (espremia o título letra a
  // letra): desce pra uma linha própria no começo do cartão.
  const noTopo = mobile ? null : seletor;
  const emLinha = mobile ? <div style={{ padding: "12px var(--inset-x) 0" }}>{seletor}</div> : null;

  // Sem a integração do banco do Elo a tela de baixo já explica o que falta.
  if (data && data.configured === false) return null;

  if (error && !data) {
    return (
      <Card title="Instalações ao vivo" hint="anúncio → loja → app" action={noTopo}>
        {emLinha}
        <div className="dim" style={{ padding: "14px var(--inset-x) 18px", fontSize: 12.5 }}>
          Não deu pra ler o funil de instalação agora ({error}). A tela tenta de novo sozinha.
        </div>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card title="Instalações ao vivo" hint="anúncio → loja → app" action={noTopo}>
        {emLinha}
        <div className="dim" role="status" style={{ padding: "14px var(--inset-x) 18px", fontSize: 12.5 }}>carregando…</div>
      </Card>
    );
  }

  const lojas = buildLojas(data);
  const banco = buildBanco(data);
  const anuncios = buildAnuncios(data).filter((a) => a.isApp);
  const serie = buildSerieInstalacoes(data);
  const gasto = lojas.reduce((s, l) => s + l.gasto, 0);
  const toques = lojas.reduce((s, l) => s + l.toques, 0);
  const instalacoes = lojas.reduce((s, l) => s + l.instalacoes, 0);
  const sync = data.meta_sync || {};
  const quando = haQuanto(sync.last_ok_at);
  const hint = [
    quando ? `Meta atualizada ${quando}` : "Meta ainda sem atualização",
    loading ? "atualizando…" : "atualiza sozinho",
  ].join(" · ");

  return (
    <Card title="Instalações ao vivo" hint={hint} action={noTopo}>
      {emLinha}
      <div style={{ padding: "14px var(--inset-x) 18px", display: "flex", flexDirection: "column", gap: 18, minWidth: 0 }}>

        {sync.last_error && (
          <div role="alert" style={{ fontSize: 12.5, color: "var(--warn)" }}>
            A última busca na Meta falhou ({sync.last_error}). Os números da Meta abaixo são da última busca que deu certo.
          </div>
        )}

        <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
          <Numero rotulo="Gasto nos apps" valor={reais(gasto)} nota="Android + iPhone" />
          <Numero rotulo="Toques no botão" valor={fmt.int(toques)} nota="levam à loja" />
          <Numero rotulo="Instalações" valor={fmt.int(instalacoes)} nota="primeira abertura, pela Meta" />
          <Numero rotulo="Por instalação" valor={reais(custoPor(gasto, instalacoes))} nota="gasto ÷ instalações" />
          <Numero rotulo="Começaram" valor={fmt.int(banco.comecaram)} nota="criaram conta no app" />
          <Numero rotulo="Responderam" valor={fmt.int(banco.responderam)} nota="a primeira missão" />
          <Numero rotulo="Teste ou assinatura" valor={fmt.int(banco.assinaram)} nota="pela loja" />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: 24 }}>
          {lojas.map((loja) => <BlocoLoja key={loja.id} loja={loja} />)}
        </div>

        <div>
          <div className="kicker" style={{ marginBottom: 6 }}>depois de instalar · quem criou conta na janela, as duas lojas juntas</div>
          <FunilHorizontal bare degraus={banco.degraus} />
          <div style={{ fontSize: 11.5, color: "var(--fg-4)", marginTop: 6 }}>
            {[
              `${fmt.int(banco.parEntrou)} com o par dentro`,
              `${fmt.int(banco.assinaram)} em teste grátis ou assinando`,
              banco.porConvite ? `${fmt.int(banco.porConvite)} ${banco.porConvite === 1 ? "entrou" : "entraram"} por convite` : "",
            ].filter(Boolean).join(" · ")}
          </div>
        </div>

        {serie.some((p) => p.v > 0) && (
          <div>
            <div className="kicker" style={{ marginBottom: 2 }}>
              instalações contadas pela Meta {data.granularity === "day" ? "por dia" : "por hora"}
            </div>
            <LineChart data={serie} height={130} />
          </div>
        )}

        {anuncios.length > 0 && (
          // minWidth 0: sem isso o filho da coluna flex cresce até a largura mínima
          // da tabela e empurra o cartão pra fora da tela no celular.
          <div style={{ margin: "0 calc(-1 * var(--inset-x))", minWidth: 0 }}>
            <TabelaAnuncios linhas={anuncios} />
          </div>
        )}

        <InfoNota>
          Para a Meta, instalação é a primeira abertura do app: quem baixa e não abre não conta. No iPhone a contagem chega
          com atraso, porque o app não pede permissão de rastreamento. "Começaram" em diante vem do banco do app e soma as
          duas lojas e quem chegou sem anúncio.
        </InfoNota>
      </div>
    </Card>
  );
}

export { InstallFunnelLive };
