import { useState } from "react";
import {
  type EngineResult,
  type Finding,
  LAYER_LABELS,
  type Layer,
  type PartialReport,
  SEVERITIES,
  SEVERITY_LABELS,
  type Severity,
  type TestResult,
} from "../../src/core/types.ts";
import { type Action, actionPlan } from "../../src/report/plan.ts";
import { duration, place } from "./format.ts";

const bySeverity = (a: Finding, b: Finding) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);

/** Problemas com filtro, da análise inteira ou de uma camada. */
export function Problems({ findings, compared = false }: { findings: Finding[]; compared?: boolean }) {
  const [severity, setSeverity] = useState<Severity | null>(null);
  const [onlyNew, setOnlyNew] = useState(false);
  const shown = findings.filter((f) => (!severity || f.severity === severity) && (!onlyNew || f.state === "new")).sort(bySeverity);
  return (
    <>
      <Filters findings={findings} severity={severity} onSeverity={setSeverity} onlyNew={onlyNew} onOnlyNew={compared ? setOnlyNew : undefined} />
      <Findings items={shown} />
    </>
  );
}

export function Plan({ actions, limit }: { actions: Action[]; limit?: number }) {
  if (!actions.length) return <p className="muted">Nada a corrigir no que foi avaliado.</p>;
  return (
    <ol className="plan">
      {actions.slice(0, limit).map((a) => (
        <li key={`${a.title}-${a.findings[0]?.id}`}>
          <h3>{a.title}</h3>
          <p>
            <span className={`sev ${a.severity}`}>{SEVERITY_LABELS[a.severity]}</span>{" "}
            <span className="muted">{a.findings.length > 1 ? `resolve ${a.findings.length} problemas` : a.findings[0] && place(a.findings[0])}</span>
          </p>
          {a.how.map((h) => (
            <p key={h}>{h}</p>
          ))}
        </li>
      ))}
    </ol>
  );
}

/** Tudo o que se sabe de uma camada, durante a análise ou depois dela. */
export function LayerDetail({ layer, data, onClose }: { layer: Layer; data: PartialReport; onClose: () => void }) {
  const findings = data.findings.filter((f) => f.layer === layer);
  const tests = data.tests.filter((t) => t.layer === layer);
  return (
    <section className="layer-detail">
      <div className="tool-title">
        <h2>{LAYER_LABELS[layer]}</h2>
        <button type="button" className="quiet" onClick={onClose}>
          Fechar
        </button>
      </div>
      <h3>Problemas encontrados</h3>
      <Problems findings={findings} />
      {findings.length > 0 && (
        <>
          <h3>Recomendações</h3>
          <Plan actions={actionPlan(findings)} />
        </>
      )}
      {tests.length > 0 && (
        <>
          <h3>Testes executados</h3>
          <Tests tests={tests} />
        </>
      )}
      <Engines engines={data.engines.filter((e) => e.layers.includes(layer))} />
    </section>
  );
}

export function Filters({
  findings,
  severity,
  onSeverity,
  onlyNew,
  onOnlyNew,
}: {
  findings: Finding[];
  severity: Severity | null;
  onSeverity: (s: Severity | null) => void;
  onlyNew: boolean;
  onOnlyNew?: (v: boolean) => void;
}) {
  if (!findings.length) return null;
  return (
    <div className="filters">
      {SEVERITIES.map((s) => {
        const n = findings.filter((f) => f.severity === s).length;
        return n ? (
          <button key={s} type="button" className={s} aria-pressed={severity === s} onClick={() => onSeverity(severity === s ? null : s)}>
            {SEVERITY_LABELS[s]} <b>{n}</b>
          </button>
        ) : null;
      })}
      {onOnlyNew && (
        <label className="check">
          <input type="checkbox" checked={onlyNew} onChange={(e) => onOnlyNew(e.target.checked)} />
          Só os novos
        </label>
      )}
    </div>
  );
}

const PAGE = 50;
export function Findings({ items }: { items: Finding[] }) {
  const [limit, setLimit] = useState(PAGE);
  if (!items.length) return <p className="muted">Nenhum problema para mostrar aqui.</p>;
  return (
    <>
      <ul className="findings">
        {items.slice(0, limit).map((f) => (
          <li key={f.id}>
            <details>
              <summary>
                <span className={`sev ${f.severity}`}>{SEVERITY_LABELS[f.severity]}</span>
                <span className="finding-title">
                  {f.title}
                  {f.state === "new" && <em> novo</em>}
                </span>
                <span className="finding-place">
                  {place(f)}
                  {f.occurrences > 1 ? ` (${f.occurrences} vezes)` : ""}
                </span>
              </summary>
              <div className="finding-body">
                {f.description && <p>{f.description}</p>}
                {f.evidence && <pre>{f.evidence}</pre>}
                {f.remediation && (
                  <p>
                    <strong>Como corrigir: </strong>
                    {f.remediation}
                  </p>
                )}
                {f.references
                  ?.filter((r) => /^https?:\/\//.test(r))
                  .map((r) => (
                    <p key={r}>
                      <a href={r} target="_blank" rel="noreferrer">
                        {r}
                      </a>
                    </p>
                  ))}
                {f.original && (
                  <details>
                    <summary>Texto original em inglês</summary>
                    <p lang="en">{f.original}</p>
                  </details>
                )}
                <p className="muted">
                  {LAYER_LABELS[f.layer]}, encontrado por {f.engine}
                </p>
              </div>
            </details>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <button type="button" className="quiet" onClick={() => setLimit(limit + PAGE)}>
          Mostrar mais {Math.min(PAGE, items.length - limit)}
        </button>
      )}
    </>
  );
}

const TEST_LIMIT = 200;
export function Tests({ tests }: { tests: TestResult[] }) {
  const [all, setAll] = useState(false);
  if (!tests.length) return <p className="muted">Nenhum teste foi executado nesta parte.</p>;
  const order = { failed: 0, passed: 1, skipped: 2 };
  const sorted = [...tests].sort((x, y) => order[x.status] - order[y.status]);
  return (
    <>
      <ul className="tests">
        {sorted.slice(0, all ? undefined : TEST_LIMIT).map((t, i) => (
          <li key={i} className={t.status}>
            <span>{{ passed: "Passou", failed: "Falhou", skipped: "Pulado" }[t.status]}</span>
            <div>
              {t.suite}: {t.name}
              {t.status === "failed" && t.message && <pre>{t.message}</pre>}
            </div>
          </li>
        ))}
      </ul>
      {!all && tests.length > TEST_LIMIT && (
        <button type="button" className="quiet" onClick={() => setAll(true)}>
          Mostrar todos os {tests.length}
        </button>
      )}
    </>
  );
}

export function Engines({ engines }: { engines: EngineResult[] }) {
  return (
    <section>
      <h3>Como foi avaliado</h3>
      <ul className="engines">
        {engines.map((e) => (
          <li key={e.engine}>
            <strong>{e.title}</strong>{" "}
            <span className="muted">{{ completed: `concluído em ${duration(e.durationMs)}`, skipped: "não executado", error: "falhou" }[e.status]}</span>
            {e.reason && <p className={e.status === "error" ? "error" : "muted"}>{e.reason}</p>}
            {e.metrics.length > 0 && (
              <dl>
                {e.metrics.map((m) => (
                  <div key={m.name}>
                    <dt>{m.name}</dt>
                    <dd>
                      {m.value.toLocaleString("pt-BR")} {m.unit}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {e.notes.map((n) => (
              <p key={n} className="muted">
                {n}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
