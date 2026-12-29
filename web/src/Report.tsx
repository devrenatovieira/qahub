import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Layer, SEVERITIES, SEVERITY_LABELS, type Severity } from "../../src/core/types.ts";
import { actionPlan, toPrompt, toQaReport } from "../../src/report/plan.ts";
import { fileUrl, type RunReport } from "./api.ts";
import { BrowserView } from "./BrowserView.tsx";
import { Core } from "./Core.tsx";
import { Engines, LayerDetail, Plan, Problems, Tests } from "./Details.tsx";
import { useRunEvents } from "./events.ts";
import { Functional } from "./Functional.tsx";
import { duration, VERDICTS, when } from "./format.ts";
import { summarize } from "./process.ts";
import { Terminal } from "./Terminal.tsx";
import { Timeline } from "./Timeline.tsx";
import { Treemap } from "./Treemap.tsx";

const TABS = {
  overview: "Visão geral",
  map: "Mapa",
  problems: "Problemas",
  plan: "Recomendações",
  prompt: "Prompt para IA",
  qa: "Relatório de QA SR",
  functional: "Teste funcional",
  screens: "Telas",
  tests: "Testes",
  process: "Processo",
  terminal: "Terminal",
} as const;
type Tab = keyof typeof TABS;

/** Medidor circular da nota, colorido pelo veredito. É o herói da tela de conclusão. */
function ScoreGauge({ score, verdict }: { score: number | null; verdict: string }) {
  const radius = 52;
  const circ = 2 * Math.PI * radius;
  const filled = score === null ? 0 : (Math.max(0, Math.min(100, score)) / 100) * circ;
  return (
    <div className={`gauge ${verdict}`} role="img" aria-label={score === null ? "Sem nota suficiente" : `Nota ${score} de 100`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="gauge-track" cx="60" cy="60" r={radius} />
        <circle className="gauge-fill" cx="60" cy="60" r={radius} strokeDasharray={`${filled} ${circ}`} transform="rotate(-90 60 60)" />
      </svg>
      <div className="gauge-num">
        <strong>{score === null ? "—" : score}</strong>
        <span>de 100</span>
      </div>
    </div>
  );
}

export function Report({ report, actions }: { report: RunReport; actions: ReactNode }) {
  const d = report.diagnosis;
  const [tab, setTab] = useState<Tab>("overview");
  const [layer, setLayer] = useState<Layer | null>(null);
  // O cabeçalho fica fixo no topo ao rolar; quando "gruda", condensa para não comer a tela.
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e) setStuck(!e.isIntersecting);
      },
      { threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const plan = useMemo(() => actionPlan(report.findings), [report]);
  const tested = report.engines.some((e) => e.engine === "functional" && e.status === "completed");
  const hasScreens = report.engines.some((e) => e.engine === "browser" && e.status === "completed");
  const counts: Partial<Record<Tab, number>> = { problems: report.findings.length, plan: plan.length, tests: report.tests.length };
  const compared = report.findings.some((f) => f.state) || d.resolved > 0;
  const fresh = report.findings.filter((f) => f.state === "new").length;

  return (
    <main className={stuck ? "report stuck" : "report"}>
      <div ref={sentinel} className="heading-sentinel" aria-hidden="true" />
      <div className="heading">
        <div className="heading-main">
          <ScoreGauge score={d.score} verdict={d.verdict} />
          <div className="heading-text">
            <h1>{report.project}</h1>
            <p className="lead">
              <strong className={d.verdict}>{VERDICTS[d.verdict]}</strong>
            </p>
            {d.summary[0] && <p className="takeaway">{d.summary[0]}</p>}
            <p className="muted">
              {when(report.finishedAt)}, em {duration(Date.parse(report.finishedAt) - Date.parse(report.startedAt))}
            </p>
          </div>
        </div>
        <Downloads
          id={report.runId}
          onOpen={(t) => {
            setLayer(null);
            setTab(t);
            // Espera a aba aparecer para levar a pessoa até ela.
            requestAnimationFrame(() => document.querySelector(".tabs")?.scrollIntoView({ block: "start" }));
          }}
        />
        {actions}
      </div>
      <Core
        layers={d.layers}
        selected={layer}
        onSelect={(l) => {
          setLayer(l);
        }}
      />
      <div className="detail">
        {layer ? (
          <>
            {d.layers.find((l) => l.layer === layer)?.reason && <p className="notice">{d.layers.find((l) => l.layer === layer)?.reason}</p>}
            <LayerDetail key={layer} layer={layer} data={report} onClose={() => setLayer(null)} />
          </>
        ) : (
          <>
            <nav className="tabs" aria-label="Partes do relatório">
              {(Object.keys(TABS) as Tab[])
                .filter((t) => (t !== "screens" || hasScreens) && (t !== "functional" || tested))
                .map((t) => (
                  <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}>
                    {TABS[t]}
                    {counts[t] ? <span className="muted"> {counts[t]}</span> : null}
                  </button>
                ))}
            </nav>
            {tab === "overview" && (
              <div className="overview">
                <section>
                  <h2>Resumo</h2>
                  <ul className="summary">
                    {d.summary.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                    {compared && (
                      <li>
                        Desde a execução anterior: {fresh} {fresh === 1 ? "problema novo" : "problemas novos"} e {d.resolved}{" "}
                        {d.resolved === 1 ? "resolvido" : "resolvidos"}.
                      </li>
                    )}
                  </ul>
                  <Bar
                    title="Problemas por severidade"
                    parts={SEVERITIES.filter((s) => s !== "info").map((s) => [s, SEVERITY_LABELS[s], report.findings.filter((f) => f.severity === s).length])}
                  />
                  <Bar
                    title="Testes executados"
                    parts={[
                      ["clean", "Passaram", report.tests.filter((t) => t.status === "passed").length],
                      ["critical", "Falharam", report.tests.filter((t) => t.status === "failed").length],
                      ["info", "Pulados", report.tests.filter((t) => t.status === "skipped").length],
                    ]}
                  />
                </section>
                <section>
                  <h2>Por onde começar</h2>
                  <Plan actions={plan} limit={5} />
                  {plan.length > 5 && (
                    <button type="button" className="quiet" onClick={() => setTab("plan")}>
                      Ver as {plan.length} recomendações
                    </button>
                  )}
                </section>
                <Architecture report={report} />
                <Engines engines={report.engines} />
              </div>
            )}
            {tab === "map" && (
              <section className="treemap-tab">
                <h2>Mapa de severidade</h2>
                <p className="muted">
                  Cada bloco é uma camada; a área acompanha o peso dos problemas (crítico pesa muito mais que baixo), então os blocos maiores são os mais
                  urgentes. Clique num bloco para abrir os problemas daquela camada.
                </p>
                <Treemap findings={report.findings} selected={layer} onSelect={(l) => setLayer(l)} />
              </section>
            )}
            {tab === "problems" && <Problems findings={report.findings} compared={compared} />}
            {tab === "plan" && <Plan actions={plan} />}
            {tab === "prompt" && <AiPrompt report={report} />}
            {tab === "qa" && <QaReport report={report} />}
            {tab === "screens" && <Screens report={report} />}
            {tab === "functional" && <FunctionalHistory runId={report.runId} />}
            {tab === "process" && <Timeline report={report} />}
            {tab === "tests" && <Tests tests={report.tests} />}
            {tab === "terminal" && <History runId={report.runId} />}
          </>
        )}
      </div>
    </main>
  );
}

function Downloads({ id, onOpen }: { id: string; onOpen: (tab: Tab) => void }) {
  const [pdf, setPdf] = useState<"idle" | "busy" | "error">("idle");
  const getPdf = async () => {
    setPdf("busy");
    try {
      const r = await fetch(`/api/runs/${id}/report.pdf`);
      if (!r.ok) throw new Error();
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `qahub-${id}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setPdf("idle");
    } catch {
      setPdf("error");
    }
  };
  const files: [string, string][] = [
    ["report.html", "Página HTML"],
    ["report.md", "Markdown"],
    ["report.sarif", "SARIF"],
    ["junit.xml", "JUnit"],
    ["report.json", "JSON"],
  ];
  return (
    <div className="downloads">
      <button type="button" className="primary" disabled={pdf === "busy"} onClick={getPdf}>
        {pdf === "busy" ? "Gerando o PDF" : "Baixar PDF"}
      </button>
      {files.map(([file, label]) => (
        <a key={file} className="quiet" href={fileUrl(id, file)} download={`qahub-${id}-${file}`}>
          {label}
        </a>
      ))}
      <button type="button" className="quiet" onClick={() => onOpen("prompt")}>
        Ver prompt para IA
      </button>
      <button type="button" className="quiet" onClick={() => onOpen("qa")}>
        Relatório de QA SR
      </button>
      {pdf === "error" && (
        <p className="error" role="alert">
          Não foi possível gerar o PDF. Baixe a página HTML e imprima pelo navegador.
        </p>
      )}
    </div>
  );
}

function Bar({ title, parts }: { title: string; parts: [string, string, number][] }) {
  const total = parts.reduce((n, [, , v]) => n + v, 0);
  if (!total) return null;
  return (
    <figure className="bar">
      <figcaption>{title}</figcaption>
      <div aria-hidden="true">{parts.map(([id, , v]) => (v ? <span key={id} className={`fill ${id}`} style={{ flexGrow: v }} /> : null))}</div>
      <ul>
        {parts.map(([id, label, v]) => (
          <li key={id}>
            <span className={`key ${id}`} aria-hidden="true" /> {label} <b>{v}</b>
          </li>
        ))}
      </ul>
    </figure>
  );
}

const SCOPES: [Severity, string][] = [
  ["low", "Tudo"],
  ["medium", "Médios ou piores"],
  ["high", "Só altos e críticos"],
];
function AiPrompt({ report }: { report: RunReport }) {
  const [scope, setScope] = useState<Severity>("low");
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const text = useMemo(() => toPrompt(report, scope), [report, scope]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        setState("copied");
        setTimeout(() => setState("idle"), 2500);
      },
      () => setState("error"),
    );
  const save = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `prompt-ia-${report.runId}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <section>
      <h2>Prompt para IA</h2>
      <p>Um pedido pronto, com cada problema, o local, a evidência e como corrigir. Envie para uma IA de programação que tenha acesso à pasta do projeto.</p>
      <div className="prompt-actions">
        <button type="button" className="primary" onClick={copy}>
          {state === "copied" ? "Copiado" : "Copiar prompt"}
        </button>
        <button type="button" className="quiet" onClick={save}>
          Baixar arquivo
        </button>
        <label>
          Incluir{" "}
          <select value={scope} onChange={(e) => setScope(e.target.value as Severity)}>
            {SCOPES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="muted">{text.length.toLocaleString("pt-BR")} caracteres</span>
      </div>
      {state === "error" && (
        <p className="error" role="alert">
          O navegador não permitiu copiar. Selecione o texto abaixo ou baixe o arquivo.
        </p>
      )}
      <pre className="prompt">{text}</pre>
      <p className="muted">O texto contém trechos do código analisado. Confira se você pode compartilhá-los com o serviço de IA escolhido.</p>
    </section>
  );
}

/** Relatório de um Analista de QA Sênior para os devs: mesmos dados, explicados como um QA explicaria. */
function QaReport({ report }: { report: RunReport }) {
  const [scope, setScope] = useState<Severity>("low");
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const text = useMemo(() => toQaReport(report, scope), [report, scope]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        setState("copied");
        setTimeout(() => setState("idle"), 2500);
      },
      () => setState("error"),
    );
  const save = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `relatorio-qa-${report.runId}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <section>
      <h2>Relatório de Analista de QA Sênior</h2>
      <p>
        O mesmo resultado da análise, só que explicado como um QA sênior explicaria ao time responsável: o veredito e por quê, o que foi e o que não foi
        coberto, o risco de cada problema, as prioridades e o critério para liberar. Pensado para encaminhar aos devs, não para uma IA.
      </p>
      <div className="prompt-actions">
        <button type="button" className="primary" onClick={copy}>
          {state === "copied" ? "Copiado" : "Copiar relatório"}
        </button>
        <button type="button" className="quiet" onClick={save}>
          Baixar arquivo
        </button>
        <label>
          Incluir{" "}
          <select value={scope} onChange={(e) => setScope(e.target.value as Severity)}>
            {SCOPES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="muted">{text.length.toLocaleString("pt-BR")} caracteres</span>
      </div>
      {state === "error" && (
        <p className="error" role="alert">
          O navegador não permitiu copiar. Selecione o texto abaixo ou baixe o arquivo.
        </p>
      )}
      <pre className="prompt">{text}</pre>
      <p className="muted">O relatório inclui trechos de código e evidências. Confira se podem ser compartilhados antes de encaminhar.</p>
    </section>
  );
}

function Screens({ report }: { report: RunReport }) {
  const { entries } = useRunEvents(report.runId);
  const visited = entries.flatMap(({ event }) => (event.kind === "page" && event.page ? [event.page] : []));
  // Análises antigas têm as capturas, mas não o registro de cada visita.
  const saved = report.engines.flatMap((e) => (e.engine === "browser" ? e.artifacts.filter((f) => f.includes("/screens/")) : []));
  const pages = visited.length ? visited : saved.map((screenshot, i) => ({ url: `Página ${i + 1}`, status: 200, problems: 0, screenshot }));
  return <BrowserView runId={report.runId} pages={pages} active={false} />;
}

function FunctionalHistory({ runId }: { runId: string }) {
  const { entries } = useRunEvents(runId);
  const cases = useMemo(() => summarize(entries.map((e) => e.event)).cases, [entries]);
  return cases.length ? <Functional runId={runId} cases={cases} active={false} /> : <p className="muted">Carregando os testes</p>;
}

function History({ runId }: { runId: string }) {
  const { entries } = useRunEvents(runId);
  return <Terminal entries={entries} running={false} />;
}

export function TerminalHistory({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="block" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <h2>Terminal</h2>
      </summary>
      {open && <History runId={runId} />}
    </details>
  );
}

function Architecture({ report: { profile, environment } }: { report: RunReport }) {
  return (
    <section>
      <h3>Arquitetura detectada</h3>
      <dl className="facts">
        <div>
          <dt>Módulos</dt>
          <dd>{profile.services.map((s) => `${s.name} (${[s.ecosystem, ...s.frameworks].join(", ")})`).join("; ") || "nenhum reconhecido"}</dd>
        </div>
        <div>
          <dt>Linguagens</dt>
          <dd>
            {profile.languages
              .slice(0, 6)
              .map((l) => `${l.name} ${l.lines.toLocaleString("pt-BR")} linhas`)
              .join("; ")}
          </dd>
        </div>
        {profile.databases.length > 0 && (
          <div>
            <dt>Bancos</dt>
            <dd>{profile.databases.join(", ")}</dd>
          </div>
        )}
        <div>
          <dt>Ambiente</dt>
          <dd>
            {
              {
                external: "endereço informado",
                compose: "Docker Compose do projeto",
                dockerfile: "Dockerfile do projeto",
                generated: "comando de início detectado",
                none: "não iniciado",
              }[environment.strategy]
            }
          </dd>
        </div>
      </dl>
      {environment.reason && <pre>{environment.reason}</pre>}
    </section>
  );
}
