import { useLayoutEffect, useRef, useState } from "react";
import type { EnvironmentInfo, Layer, ProjectProfile } from "../../src/core/types.ts";
import { Core } from "./Core.tsx";
import { clock } from "./format.ts";
import { type Counts, type Process, problems, type Tool, worst } from "./process.ts";

type Selection = { kind: "tool"; id: string } | { kind: "layer"; layer: Layer } | null;

export type { Selection };

/** O caminho da análise: do projeto às ferramentas e delas às camadas. As ligações se movem só onde há trabalho. */
export function ProcessMap({
  process,
  now,
  staticOnly,
  selected,
  onSelect,
  ready,
}: {
  process: Process;
  now: number;
  staticOnly: boolean;
  selected: Selection;
  onSelect: (s: Selection) => void;
  ready: Set<Layer>;
}) {
  const { tools, stages, live, busy, environment } = process;
  const appState = staticOnly
    ? "off"
    : environment
      ? environment.status === "ready"
        ? "ready"
        : "failed"
      : stages.has("environment")
        ? "starting"
        : stages.has("diagnosis")
          ? "off"
          : "waiting";

  const wires: Wire[] = [
    { from: "project", to: "app", state: appState === "starting" ? "running" : appState === "ready" ? "clean" : "idle", vertical: true },
    ...tools.flatMap((t): Wire[] => {
      const into = t.state === "running" ? "running" : t.state === "done" ? "clean" : "idle";
      return [
        { from: t.group === "app" ? "app" : "project", to: `t:${t.id}`, state: into },
        ...t.layers.map((l): Wire => {
          const counts = t.counts?.[l];
          return { from: `t:${t.id}`, to: `l:${l}`, state: t.state === "running" ? "running" : t.state === "done" && counts ? worst(counts) : "idle" };
        }),
      ];
    }),
  ];

  // Todas as ferramentas da camada foram puladas: não há mais o que esperar dela.
  const settled = new Set(tools.flatMap((t) => t.layers).filter((l) => tools.every((t) => !t.layers.includes(l) || t.until !== undefined)));

  const group = (id: Tool["group"], title: string) => (
    <section>
      <h2>{title}</h2>
      <ul>
        {tools
          .filter((t) => t.group === id)
          .map((t) => (
            <ToolNode
              key={t.id}
              tool={t}
              now={now}
              selected={selected?.kind === "tool" && selected.id === t.id}
              onSelect={(on) => onSelect(on ? { kind: "tool", id: t.id } : null)}
            />
          ))}
      </ul>
    </section>
  );

  return (
    <div className="map">
      <Wires wires={wires} />
      <div className="map-origin">
        <AppNode state={appState} environment={environment} latest={process.setup.at(-1)?.text} />
        <ProjectNode profile={process.profile} />
      </div>
      <div className="map-tools">
        {group("app", "Usando a aplicação")}
        {group("source", "Lendo o projeto")}
      </div>
      <Core
        layers={[]}
        busy={busy}
        live={live}
        settled={settled}
        ready={ready}
        selected={selected?.kind === "layer" ? selected.layer : null}
        onSelect={(layer) => onSelect(layer ? { kind: "layer", layer } : null)}
      />
    </div>
  );
}

function ToolNode({ tool: t, now, selected, onSelect }: { tool: Tool; now: number; selected: boolean; onSelect: (on: boolean) => void }) {
  const counts = Object.values(t.counts ?? {}) as Counts[];
  const found = counts.reduce((n, c) => n + problems(c), 0);
  const tone = t.state === "done" ? counts.map(worst).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0] : t.state;
  const note = {
    waiting: t.tool,
    running: t.activity ?? t.tool,
    done: found ? `${found} ${found === 1 ? "problema" : "problemas"}` : "sem problemas",
    error: "não terminou",
    skipped: "não rodou",
  }[t.state];
  return (
    <li data-node={`t:${t.id}`} className={`node ${t.state}`}>
      <button type="button" aria-pressed={selected} disabled={t.state === "waiting"} onClick={() => onSelect(!selected)}>
        <span className={`lamp ${tone ?? "clean"}`} aria-hidden="true" />
        <b>{t.label}</b>
        <span className="clock">{t.since ? clock((t.until ?? now) - t.since) : ""}</span>
        <small>{note}</small>
      </button>
    </li>
  );
}
const RANK = ["critical", "high", "medium", "low", "info", "clean"];

const KINDS = { web: "site", api: "API", library: "biblioteca", unknown: "" } as const;
function ProjectNode({ profile }: { profile?: ProjectProfile }) {
  const languages = profile?.languages.slice(0, 5) ?? [];
  const services = profile?.services ?? [];
  return (
    <section className="origin" data-node="project">
      <h2>O projeto</h2>
      {!profile && <p className="muted">Fazendo uma cópia isolada</p>}
      {profile && (
        <>
          <p>
            <b>{profile.totalFiles.toLocaleString("pt-BR")}</b> arquivos
          </p>
          {languages.length > 0 && (
            <>
              <div className="languages" aria-hidden="true">
                {languages.map((l) => (
                  <span key={l.name} style={{ flexGrow: Math.max(l.lines, 1) }} />
                ))}
              </div>
              <p className="muted">
                {languages
                  .slice(0, 3)
                  .map((l) => l.name)
                  .join(", ")}
              </p>
            </>
          )}
          <ul className="modules">
            {services.slice(0, 5).map((s) => (
              <li key={s.path}>
                <b>{s.name}</b> <span className="muted">{[KINDS[s.kind], ...s.frameworks.slice(0, 1)].filter(Boolean).join(", ")}</span>
              </li>
            ))}
            {services.length > 5 && <li className="muted">e mais {services.length - 5}</li>}
          </ul>
          {profile.databases.length > 0 && <p className="muted">{profile.databases.join(", ")}</p>}
        </>
      )}
    </section>
  );
}

function AppNode({
  state,
  environment,
  latest,
}: {
  state: "off" | "waiting" | "starting" | "ready" | "failed";
  environment?: EnvironmentInfo;
  latest?: string;
}) {
  const text = {
    off: "Não faz parte desta análise",
    waiting: "Sobe depois da leitura do projeto",
    starting: "Subindo em ambiente isolado",
    ready: "No ar",
    failed: "Não subiu",
  }[state];
  return (
    <section className={`origin app ${state}`} data-node="app">
      <h2>A aplicação</h2>
      <p className="app-state">
        <span className={`lamp ${{ off: "skipped", waiting: "waiting", starting: "running", ready: "clean", failed: "error" }[state]}`} aria-hidden="true" />
        {text}
      </p>
      {state === "starting" && latest && <p className="muted clip">{latest}</p>}
      {state === "ready" && (
        <ul className="modules">
          {environment?.endpoints.slice(0, 5).map((e) => (
            <li key={e.url}>
              <b>{e.service}</b> <span className="muted">{e.openapiUrl ? "API documentada" : e.html ? "página web" : `respondeu ${e.status}`}</span>
            </li>
          ))}
        </ul>
      )}
      {state === "failed" && <p className="muted clip">{environment?.reason}</p>}
    </section>
  );
}

interface Wire {
  from: string;
  to: string;
  state: string;
  vertical?: boolean;
}
/** Mede os blocos na tela e desenha as curvas por trás deles. */
function Wires({ wires }: { wires: Wire[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const [rects, setRects] = useState<Map<string, DOMRect>>(new Map());
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const el = svg.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const o = el.getBoundingClientRect();
      setOrigin({ x: o.left, y: o.top });
      setRects(new Map([...el.querySelectorAll<HTMLElement>("[data-node]")].map((n) => [n.dataset.node ?? "", n.getBoundingClientRect()])));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const n of el.querySelectorAll("[data-node]")) observer.observe(n);
    return () => observer.disconnect();
  }, []);

  return (
    <svg ref={svg} className="wires" aria-hidden="true">
      {/* As ligações ativas ficam por cima das paradas. */}
      {[...wires]
        .sort((a, b) => Number(a.state !== "idle") - Number(b.state !== "idle"))
        .map((w) => {
          const a = rects.get(w.from);
          const b = rects.get(w.to);
          if (!a || !b) return null;
          let d: string;
          if (w.vertical) {
            const x = a.left + a.width / 2 - origin.x;
            d = `M${x} ${a.top - origin.y}V${b.bottom - origin.y}`;
          } else {
            const x1 = a.right - origin.x;
            const x2 = b.left - origin.x;
            const y2 = b.top + b.height / 2 - origin.y;
            // Sai do bloco de origem na altura mais próxima do destino.
            const y1 = w.from.startsWith("t:") ? a.top + a.height / 2 - origin.y : Math.min(Math.max(y2, a.top + 16 - origin.y), a.bottom - 16 - origin.y);
            const mid = (x1 + x2) / 2;
            d = `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
          }
          return (
            <g key={`${w.from}>${w.to}`} className={`wire ${w.state}`}>
              <path d={d} />
              {w.state === "running" && <path d={d} className="grains" />}
            </g>
          );
        })}
    </svg>
  );
}
