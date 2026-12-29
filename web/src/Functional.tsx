import { useEffect, useRef, useState } from "react";
import type { FunctionalCase } from "../../src/core/types.ts";
import { fileUrl, type RunEvent } from "./api.ts";
import { useLiveFrame } from "./BrowserView.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { useTakeControl } from "./TakeControl.tsx";

const STATUS: Record<FunctionalCase["status"], string> = {
  planned: "Na fila",
  running: "Testando",
  passed: "Passou",
  failed: "Falhou",
  attention: "Conferir",
  skipped: "Não executado",
};

/** O roteiro do testador automático ao lado do navegador em que ele trabalha. */
export function Functional({ runId, cases, view, active }: { runId: string; cases: FunctionalCase[]; view?: RunEvent["view"]; active: boolean }) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [only, setOnly] = useState<FunctionalCase["status"] | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const picked = cases.find((c) => c.id === chosen) ?? (active ? undefined : (cases.find((c) => c.status === "failed") ?? cases.find((c) => c.screenshot)));
  const live = active && !picked;
  const frame = useLiveFrame(runId, live, "functional");
  const { manual, button, surface } = useTakeControl(runId, "functional", live);
  const { className: surfaceClass, ...surfaceHandlers } = surface;
  const current = picked ?? cases.find((c) => c.status === "running");
  const src = picked ? picked.screenshot && fileUrl(runId, picked.screenshot) : frame;
  const list = useRef<HTMLDivElement>(null);
  const running = cases.find((c) => c.status === "running")?.id;
  useEffect(() => {
    if (running === undefined || chosen !== null) return;
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[data-status="running"]');
    if (box && item) box.scrollTo({ top: item.offsetTop - box.clientHeight / 2 });
  }, [running, chosen]);

  const count = (s: FunctionalCase["status"]) => cases.filter((c) => c.status === s).length;
  const done = cases.length - count("planned") - count("running");
  const shown = cases.filter((c) => !only || c.status === only);
  const pages = [...new Set(shown.map((c) => c.page))];

  return (
    <section className="functional" aria-label="Teste funcional">
      <div className="browser">
        <div className="browser-bar">
          <span className={picked ? "rec" : "rec on"}>{picked ? "Captura" : "Ao vivo"}</span>
          <span className="address">{picked?.page ?? view?.url ?? "Abrindo o navegador"}</span>
          {active && picked && (
            <button type="button" className="quiet" onClick={() => setChosen(null)}>
              Voltar ao vivo
            </button>
          )}
          {button}
        </div>
        <div className={live && surfaceClass ? `viewport ${surfaceClass}` : "viewport"} {...(live ? surfaceHandlers : {})}>
          {manual && <p className="manual-hint">Você está no controle: clique e digite na tela. O robô retoma ao devolver.</p>}
          {src && picked && (
            <button type="button" className="zoom" aria-label="Ampliar a captura" onClick={() => setZoom(src)}>
              <img src={src} alt={`Tela ao fim do teste: ${picked.title}`} />
            </button>
          )}
          {src && !picked && <img src={src} alt="Navegador do testador, ao vivo" />}
          {!src && <p className="muted">{picked ? "Sem captura deste teste" : "Aguardando a primeira imagem"}</p>}
        </div>
        <div className="case-now" role="status">
          <p>
            <b>{picked ? picked.title : (view?.action ?? "Preparando o navegador")}</b>
          </p>
          {current && <p className="muted">Esperado: {current.expected.charAt(0).toLowerCase() + current.expected.slice(1)}</p>}
          {picked && picked.status !== "planned" && picked.status !== "running" && (
            <p>
              <span className={`verdict-${picked.status}`}>{STATUS[picked.status]}</span>
              {picked.detail ? `: ${picked.detail}` : ""}
            </p>
          )}
        </div>
      </div>
      <div className="script">
        <div className="script-head">
          <h2>Roteiro de testes</h2>
          <p className="muted">
            {done} {done === 1 ? "caso testado" : "casos testados"}
          </p>
          <div className="filters">
            {(["passed", "failed", "attention"] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`verdict-${s}`}
                aria-pressed={only === s}
                disabled={!count(s)}
                onClick={() => setOnly(only === s ? null : s)}
              >
                {{ passed: "Passaram", failed: "Falharam", attention: "Conferir" }[s]} <b>{count(s)}</b>
              </button>
            ))}
          </div>
        </div>
        <div className="script-list" ref={list}>
          {pages.map((p) => (
            <section key={p}>
              <h3>{p.startsWith("/") ? `Página ${p}` : p}</h3>
              <ol>
                {shown
                  .filter((c) => c.page === p)
                  .map((c) => (
                    <li key={c.id} data-status={c.status}>
                      <button
                        type="button"
                        aria-pressed={c === picked}
                        disabled={c.status === "planned" || c.status === "running" || c.status === "skipped"}
                        onClick={() => setChosen(c.id === chosen ? null : c.id)}
                      >
                        <span className={`mark ${c.status}`} aria-hidden="true">
                          {{ passed: "✓", failed: "✕", attention: "?", planned: "", running: "", skipped: "" }[c.status]}
                        </span>
                        <span>
                          {c.title}
                          {c.detail && <small>{c.detail}</small>}
                        </span>
                        <span className="muted">{STATUS[c.status]}</span>
                      </button>
                    </li>
                  ))}
              </ol>
            </section>
          ))}
          {!cases.length && <p className="muted">O testador está lendo a página para montar o roteiro.</p>}
        </div>
      </div>
      {zoom && <Lightbox src={zoom} title={picked?.title ?? ""} onClose={() => setZoom(null)} />}
    </section>
  );
}
