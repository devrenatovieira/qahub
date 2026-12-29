import { useState } from "react";
import { type PartialReport, SEVERITY_LABELS } from "../../src/core/types.ts";
import { useUser } from "./Auth.tsx";
import { rerun } from "./api.ts";
import { Engines, Problems } from "./Details.tsx";
import { clock, duration } from "./format.ts";
import { type Gauge, gauges, type Process, type Step, type Tool } from "./process.ts";

/** O que cada ferramenta está fazendo neste instante. */
export function Now({ process, partial, now }: { process: Process; partial: PartialReport | null; now: number }) {
  const running = process.tools.filter((t) => t.state === "running");
  const starting = process.stages.has("environment") && !process.environment;
  const worst = [...(partial?.findings ?? [])]
    .sort((a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity))
    .filter((f) => f.severity === "critical" || f.severity === "high")
    .slice(0, 6);
  return (
    <section className="now" aria-label="Acontecendo agora">
      {running.map((t) => (
        <Card key={t.id} title={t.label} by={t.tool} text={t.doing} since={t.since} now={now} tool={t.id} steps={t.steps} activity={t.activity} />
      ))}
      {starting && (
        <Card
          title="Sobe a aplicação"
          by="Docker"
          text="Monta e inicia uma cópia isolada, sem acesso aos seus dados reais."
          since={process.stages.get("environment")}
          now={now}
          tool="environment"
          steps={process.setup}
        />
      )}
      {!running.length && !starting && (
        <article className="tool">
          <h2>{process.stages.has("diagnosis") ? "Juntando os resultados" : "Preparando a próxima etapa"}</h2>
          {process.latest && <p>{process.latest}</p>}
        </article>
      )}
      {worst.length > 0 && (
        <article className="worst">
          <h2>Mais graves até agora</h2>
          <ul>
            {worst.map((f) => (
              <li key={f.id}>
                <span className={`sev ${f.severity}`}>{SEVERITY_LABELS[f.severity]}</span> <span>{f.title}</span>
              </li>
            ))}
          </ul>
        </article>
      )}
    </section>
  );
}
const RANK = ["critical", "high", "medium", "low", "info"];

function Card({
  title,
  by,
  text,
  since,
  now,
  tool,
  steps,
  activity,
}: {
  title: string;
  by: string;
  text: string;
  since?: number;
  now: number;
  tool: string;
  steps: Step[];
  activity?: string;
}) {
  const active = steps.findLast((s) => s.until === undefined);
  return (
    <article className="tool">
      <div className="tool-title">
        <h2>
          {title} <small>{by}</small>
        </h2>
        <span className="clock">{since ? clock(now - since) : ""}</span>
      </div>
      <p>{text}</p>
      <Gauges items={gauges(tool, active)} />
      <Steps steps={steps.slice(-4)} now={now} />
      {activity && !active && <p className="activity">{activity}</p>}
    </article>
  );
}

function Gauges({ items }: { items: Gauge[] }) {
  if (!items.length) return null;
  return (
    <dl className="gauges">
      {items.map((g) => (
        <div key={g.label}>
          <dt>{g.label}</dt>
          <dd>
            <b>{g.value.toLocaleString("pt-BR")}</b>
            {g.unit ?? (g.total ? ` de ${g.total.toLocaleString("pt-BR")}` : "")}
          </dd>
          {g.total !== undefined && <progress value={g.value} max={g.total} aria-label={g.label} />}
        </div>
      ))}
    </dl>
  );
}

function Steps({ steps, now }: { steps: Step[]; now: number }) {
  if (!steps.length) return null;
  return (
    <ol className="steps">
      {steps.map((s) => {
        const state = s.until === undefined ? "running" : s.code === 0 ? "clean" : "error";
        return (
          <li key={s.id}>
            <span className={`lamp ${state}`} aria-hidden="true" />
            <code>{s.text}</code>
            <span className="clock">{s.until === undefined ? clock(now - s.since) : duration(s.until - s.since)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Tudo sobre uma ferramenta, aberto pelo mapa ou pela linha do tempo. */
/** Reprocessar da tela ao vivo: enfileira uma nova análise igual, em paralelo. A atual continua. */
function Reprocess({ runId }: { runId: string }) {
  const ctx = useUser();
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (ctx?.user.role === "leitor") return null;
  if (queued) {
    return (
      <p className="notice reprocess-done">
        Nova análise enfileirada, em paralelo a esta. <a href={`#/execucao/${queued}`}>Abrir a nova análise</a>
      </p>
    );
  }
  const reprocess = async () => {
    setBusy(true);
    setError("");
    try {
      const { id } = await rerun(runId);
      setQueued(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível reprocessar");
    }
    setBusy(false);
  };
  return (
    <div className="reprocess">
      <button
        type="button"
        className="quiet"
        disabled={busy}
        title="Começa uma nova análise igual a esta, em paralelo (entra na fila). A atual continua rodando."
        onClick={reprocess}
      >
        {busy ? "Enfileirando…" : "Reprocessar análise"}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function ToolDetail({
  tool: t,
  data,
  now,
  onClose,
  runId,
}: {
  tool: Tool;
  data: PartialReport | null;
  now: number;
  onClose: () => void;
  // Presente só na tela ao vivo: habilita reprocessar (nova análise em paralelo, na fila).
  runId?: string;
}) {
  const findings = data?.findings.filter((f) => f.engine === t.id) ?? [];
  const engines = data?.engines.filter((e) => e.engine === t.id) ?? [];
  return (
    <section className="layer-detail">
      <div className="tool-title">
        <h2>
          {t.label} <small>{t.tool}</small>
        </h2>
        <button type="button" className="quiet" onClick={onClose}>
          Fechar
        </button>
      </div>
      {runId && <Reprocess runId={runId} />}
      <p>{t.doing}</p>
      {t.reason && <p className="notice">{t.reason}</p>}
      <Gauges items={gauges(t.id, t.steps.at(-1))} />
      {t.steps.length > 0 && <h3>Comandos executados</h3>}
      <Steps steps={t.steps} now={now} />
      {t.state === "done" && (
        <>
          <h3>Problemas encontrados</h3>
          <Problems findings={findings} />
        </>
      )}
      {engines.length > 0 && <Engines engines={engines} />}
    </section>
  );
}
