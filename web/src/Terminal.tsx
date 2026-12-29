import { useEffect, useMemo, useRef, useState } from "react";
import { SEVERITIES, SEVERITY_LABELS } from "../../src/core/types.ts";
import type { RunEvent } from "./api.ts";
import type { Entry } from "./events.ts";
import { duration } from "./format.ts";

const NAMES: Record<string, string> = {
  structure: "estrutura",
  project: "projeto",
  environment: "aplicação",
  browser: "navegador",
  functional: "testador",
  database: "banco",
};
const nameOf = (engine: string) => NAMES[engine] ?? engine;
const MAX_LINES = 6000;

interface Line {
  key: string;
  engine: string;
  kind: "command" | "output" | "ok" | "fail" | "result";
  text: string;
}

function resultOf(e: RunEvent): string {
  if (e.status === "error") return `falhou: ${e.message}`;
  const totals = SEVERITIES.map((s) => [s, Object.values(e.counts ?? {}).reduce((n, c) => n + c[s], 0)] as const).filter(([s, n]) => n > 0 && s !== "info");
  return totals.length
    ? `encontrou problemas (${totals.map(([s, n]) => `${SEVERITY_LABELS[s].toLowerCase()}: ${n}`).join(", ")})`
    : "nenhum problema encontrado";
}

export function toLines(entries: Entry[]): Line[] {
  const lines: Line[] = [];
  for (const { seq, event: e } of entries) {
    if (!e.engine) continue;
    const add = (kind: Line["kind"], text: string, i = 0) => lines.push({ key: `${seq}-${i}`, engine: e.engine ?? "", kind, text });
    if (e.kind === "command" && e.command?.code === undefined) add("command", e.message);
    else if (e.kind === "command" && e.command) {
      const time = duration(e.command.durationMs ?? 0);
      if (e.command.code === 0) add("ok", `concluído em ${time}`);
      else add("fail", `encerrou com código ${e.command.code} em ${time}`);
    } else if (e.kind === "output") {
      e.message.split("\n").forEach((text, i) => {
        add("output", text, i);
      });
    } else if (e.kind === "engine" && (e.status === "completed" || e.status === "error")) add("result", resultOf(e));
  }
  return lines;
}

export function Terminal({ entries, running, fullscreen }: { entries: Entry[]; running: boolean; fullscreen?: boolean }) {
  const [only, setOnly] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lines = useMemo(() => toLines(entries), [entries]);
  const engines = useMemo(() => [...new Set(lines.map((l) => l.engine))], [lines]);
  const matching = lines.filter((l) => !only || l.engine === only);
  const shown = matching.slice(-MAX_LINES);

  useEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown.length, only]);

  return (
    <section className={fullscreen ? "terminal terminal-full" : "terminal"} aria-label="Terminal">
      <div className="terminal-tabs">
        <button type="button" aria-pressed={!only} onClick={() => setOnly(null)}>
          Tudo
        </button>
        {engines.map((e) => (
          <button key={e} type="button" aria-pressed={only === e} onClick={() => setOnly(e)}>
            {nameOf(e)}
          </button>
        ))}
      </div>
      <div
        ref={box}
        className="terminal-body"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: permite rolar com o teclado
        tabIndex={0}
        role="log"
        aria-live="off"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {matching.length > shown.length && <p className="t-output">Mostrando as últimas {MAX_LINES} linhas</p>}
        {shown.map((l) => (
          <p key={l.key} className={`t-${l.kind}`}>
            {!only && <span className="t-name">{nameOf(l.engine)}</span>}
            <span>
              {l.kind === "command" && <b>$ </b>}
              {l.text}
            </span>
          </p>
        ))}
        {!lines.length && <p className="t-output">{running ? "Os comandos aparecem aqui assim que começarem." : "Esta análise não tem comandos gravados."}</p>}
        {running && lines.length > 0 && <span className="t-cursor" aria-hidden="true" />}
      </div>
    </section>
  );
}
