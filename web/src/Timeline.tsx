import { useMemo, useState } from "react";
import type { RunReport } from "./api.ts";
import { useRunEvents } from "./events.ts";
import { clock } from "./format.ts";
import { ToolDetail } from "./Now.tsx";
import { type Counts, summarize, worst } from "./process.ts";

/** Como a análise aconteceu: o que rodou, quando, por quanto tempo e o que rodou junto. */
export function Timeline({ report }: { report: RunReport }) {
  const { entries } = useRunEvents(report.runId);
  const [chosen, setChosen] = useState<string | null>(null);
  const process = useMemo(() => summarize(entries.map((e) => e.event)), [entries]);
  const start = Date.parse(entries[0]?.event.at ?? report.startedAt);
  const total = Math.max(Date.parse(report.finishedAt) - start, 1);
  const at = (ms: number) => `${((ms - start) / total) * 100}%`;
  const setupStart = process.stages.get("environment");
  const setupEnd = process.stages.get("app");
  const rows = [
    ...process.tools
      .filter((t) => t.since)
      .map((t) => ({ id: t.id, label: t.label, since: t.since ?? start, until: t.until ?? start + total, tone: toneOf(t) })),
    ...(setupStart && setupEnd ? [{ id: "", label: "Sobe a aplicação", since: setupStart, until: setupEnd, tone: "setup" }] : []),
  ].sort((a, b) => a.since - b.since);
  const tool = process.tools.find((t) => t.id === chosen);
  if (!entries.length) return <p className="muted">Carregando a linha do tempo</p>;
  return (
    <section className="timeline">
      <h2>Como a análise aconteceu</h2>
      <p className="muted">
        Cada barra é uma ferramenta trabalhando. Barras alinhadas na vertical rodaram ao mesmo tempo. Clique em uma para ver os comandos e os achados.
      </p>
      <ol>
        {rows.map((r) => (
          <li key={r.label}>
            <button type="button" disabled={!r.id} aria-pressed={r.id !== "" && r.id === chosen} onClick={() => setChosen(r.id === chosen ? null : r.id)}>
              <span>{r.label}</span>
              <span className="track">
                <span className={`span ${r.tone}`} style={{ left: at(r.since), width: `max(4px, ${((r.until - r.since) / total) * 100}%)` }} />
              </span>
              <span className="clock">{clock(r.until - r.since)}</span>
            </button>
          </li>
        ))}
      </ol>
      <p className="scale clock">
        <span>0:00</span>
        <span>{clock(total / 2)}</span>
        <span>{clock(total)}</span>
      </p>
      {tool && <ToolDetail key={tool.id} tool={tool} data={report} now={start + total} onClose={() => setChosen(null)} />}
    </section>
  );
}
const RANK = ["critical", "high", "medium", "low", "clean"];
function toneOf(t: { state: string; counts?: Partial<Record<string, Counts>> }): string {
  if (t.state === "error") return "error";
  return (
    Object.values(t.counts ?? {})
      .map((c) => (c ? worst(c) : "clean"))
      .sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0] ?? "clean"
  );
}
