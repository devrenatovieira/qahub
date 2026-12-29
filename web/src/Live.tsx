import { useEffect, useMemo, useRef, useState } from "react";
import { type PartialReport, SEVERITIES, SEVERITY_LABELS, type Severity, STAGES, type Stage } from "../../src/core/types.ts";
import { cancelRun, getRun, type RunRow } from "./api.ts";
import { BrowserView } from "./BrowserView.tsx";
import { LayerDetail } from "./Details.tsx";
import { useRunEvents } from "./events.ts";
import { Functional } from "./Functional.tsx";
import { clock } from "./format.ts";
import { Now, ToolDetail } from "./Now.tsx";
import { ProcessMap, type Selection } from "./ProcessMap.tsx";
import { summarize } from "./process.ts";
import { Terminal } from "./Terminal.tsx";

const STAGE_LABELS: Record<Stage, string> = {
  copy: "Copiar o projeto",
  understand: "Entender a arquitetura",
  source: "Examinar o código",
  project: "Rodar os testes dele",
  environment: "Subir a aplicação",
  app: "Testar em execução",
  diagnosis: "Montar o diagnóstico",
};

export function Live({ run, onEnd }: { run: RunRow; onEnd: () => void }) {
  const { entries, offline } = useRunEvents(run.id, onEnd);
  const [partial, setPartial] = useState<PartialReport | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  const [tab, setTab] = useState<"terminal" | "mapa" | "aovivo">("mapa");
  const [now, setNow] = useState(Date.now);
  const [canceling, setCanceling] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const process = useMemo(() => summarize(entries.map((e) => e.event)), [entries]);
  const { stages, tools, live, totals, pages, cases, view, finished } = process;
  // Cada ferramenta que termina acrescenta detalhes ao que já pode ser aberto.
  useEffect(() => {
    if (!finished) return setPartial(null);
    let current = true;
    getRun(run.id).then(
      (d) => current && d.partial && setPartial(d.partial),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [run.id, finished]);
  const ready = useMemo(() => new Set(partial?.engines.flatMap((e) => e.layers)), [partial]);

  const current = STAGES.findLast((s) => stages.has(s));
  const start = entries[0] ? Date.parse(entries[0].event.at) : now;
  const running = (id: string) => tools.some((t) => t.id === id && t.state === "running");
  const testing = running("functional");
  const browsing = running("browser");
  const liveReady = testing || browsing;
  // Se o navegador terminou e a pessoa estava nele, volta pro mapa.
  const active = tab === "aovivo" && !liveReady ? "mapa" : tab;

  // Abre a tela ao vivo no navegador sozinha assim que o robô começa a usá-la,
  // a não ser que a pessoa já tenha escolhido outra aba à mão nesta janela ao vivo.
  const chosen = useRef(false);
  const choose = (t: "terminal" | "mapa" | "aovivo") => {
    chosen.current = true;
    setTab(t);
  };
  useEffect(() => {
    if (liveReady && !chosen.current) setTab("aovivo");
    // Quando a janela ao vivo fecha, volta a permitir que a próxima se abra sozinha.
    if (!liveReady) chosen.current = false;
  }, [liveReady]);
  const tool = selected?.kind === "tool" ? tools.find((t) => t.id === selected.id) : undefined;

  return (
    <main className={active === "aovivo" ? "workspace watching" : "workspace"}>
      <div className="workspace-head">
        <a className="back-link" href="#/">
          ← Todas as análises
        </a>
        <div className="head-title">
          <h1>{run.project}</h1>
          {entries.length > 0 && (
            <span className="clock" title="Tempo total em processamento">
              <span className="clock-dot" aria-hidden="true" />
              {clock(now - start)}
            </span>
          )}
        </div>
        <p className="lead" role="status">
          {current ? STAGE_LABELS[current] : "Na fila, aguardando a análise anterior terminar"}
        </p>
        <Tally totals={totals} started={live.size > 0} />
        <span className="head-actions">
          <button
            type="button"
            className="quiet"
            disabled={canceling}
            onClick={() => {
              setCanceling(true);
              cancelRun(run.id).catch(() => setCanceling(false));
            }}
          >
            {canceling ? "Cancelando" : "Cancelar análise"}
          </button>
        </span>
      </div>
      {offline && (
        <p className="notice reconnect" role="status">
          Sem contato com o servidor. Reconectando; a análise não se perde.
        </p>
      )}
      <Flow stages={stages} current={current} now={now} skipApp={run.mode === "static"} />
      <div className="view-tabs" role="tablist" aria-label="Como acompanhar a análise">
        <button type="button" role="tab" aria-selected={active === "mapa"} onClick={() => choose("mapa")}>
          Mapa do processo
        </button>
        <button type="button" role="tab" aria-selected={active === "terminal"} onClick={() => choose("terminal")}>
          Terminal
        </button>
        {liveReady && (
          <button type="button" role="tab" aria-selected={active === "aovivo"} className={active === "aovivo" ? "" : "pulse"} onClick={() => choose("aovivo")}>
            Ao vivo no navegador
          </button>
        )}
      </div>
      {active === "terminal" && <Terminal entries={entries} running fullscreen />}
      {active === "aovivo" &&
        liveReady &&
        (testing ? <Functional runId={run.id} cases={cases} view={view} active /> : <BrowserView runId={run.id} view={view} pages={pages} active />)}
      {active === "mapa" && (
        <>
          <ProcessMap process={process} now={now} staticOnly={run.mode === "static"} selected={selected} onSelect={setSelected} ready={ready} />
          <div className="side">
            <div className="stage">
              {tool ? (
                <ToolDetail key={tool.id} tool={tool} data={partial} now={now} runId={run.id} onClose={() => setSelected(null)} />
              ) : selected?.kind === "layer" && partial ? (
                <LayerDetail key={selected.layer} layer={selected.layer} data={partial} onClose={() => setSelected(null)} />
              ) : (
                <Now process={process} partial={partial} now={now} />
              )}
            </div>
          </div>
        </>
      )}
    </main>
  );
}

function Flow({ stages, current, now, skipApp }: { stages: Map<Stage, number>; current?: Stage; now: number; skipApp: boolean }) {
  const position = current ? STAGES.indexOf(current) : -1;
  return (
    <ol className="flow" aria-label="Etapas da análise">
      {STAGES.map((s, i) => {
        const began = stages.get(s);
        const next = STAGES.slice(i + 1).find((x) => stages.has(x));
        const ended = next && stages.get(next);
        const state = i < position ? "done" : i === position ? "active" : "waiting";
        const skipped = (skipApp && (s === "environment" || s === "app")) || (state === "done" && !began);
        return (
          <li key={s} className={skipped ? "waiting" : state} aria-current={state === "active" ? "step" : undefined}>
            <b>{STAGE_LABELS[s]}</b>
            <span>{skipped ? "não faz parte" : began ? clock((ended || now) - began) : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Tally({ totals, started }: { totals: Record<Severity, number>; started: boolean }) {
  const some = SEVERITIES.filter((s) => s !== "info" && totals[s] > 0);
  return (
    <p className="tally">
      <strong>Encontrado até agora:</strong>
      {some.map((s) => (
        <span key={s} className={`sev ${s}`}>
          {SEVERITY_LABELS[s]} <b>{totals[s]}</b>
        </span>
      ))}
      {!some.length && <span className="muted">{started ? "nenhum problema" : "ainda sem resultados"}</span>}
    </p>
  );
}
