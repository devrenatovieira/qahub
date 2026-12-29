import { useEffect, useState } from "react";
import type { PageVisit } from "../../src/core/types.ts";
import { fileUrl, type RunEvent } from "./api.ts";
import { Lightbox } from "./Lightbox.tsx";
import { useTakeControl } from "./TakeControl.tsx";

const route = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url);

/** Quadro mais recente do navegador, trocado só depois de carregado para não piscar. */
export function useLiveFrame(runId: string, active: boolean, folder = "browser"): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const image = new Image();
      const url = `${fileUrl(runId, `${folder}/live.jpg`)}?t=${Date.now()}`;
      const again = (loaded: boolean) => {
        if (stopped) return;
        if (loaded) setSrc(url);
        timer = setTimeout(next, loaded ? 250 : 800);
      };
      image.onload = () => again(true);
      image.onerror = () => again(false);
      image.src = url;
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [runId, active, folder]);
  return active ? src : null;
}

export function BrowserView({ runId, view, pages, active }: { runId: string; view?: RunEvent["view"]; pages: PageVisit[]; active: boolean }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [marked, setMarked] = useState(true);
  const [zoom, setZoom] = useState<string | null>(null);
  const frame = useLiveFrame(runId, active && !chosen);
  const picked = pages.find((p) => p.url === chosen) ?? (active ? undefined : pages.findLast((p) => p.screenshot));
  const live = active && !picked;
  const { manual, button, surface } = useTakeControl(runId, "browser", live);
  const { className: surfaceClass, ...surfaceHandlers } = surface;
  const still = picked && ((marked && picked.marked) || picked.screenshot);
  const src = live ? frame : still ? fileUrl(runId, still) : null;
  const url = picked?.url ?? view?.url ?? "";

  return (
    <section className="browser" aria-label="Navegador de teste">
      <div className="browser-bar">
        <span className={live ? "rec on" : "rec"}>{live ? "Ao vivo" : "Captura"}</span>
        <span className="address">{url || "Abrindo o navegador"}</span>
        {live && view && <span className="muted">{view.device === "mobile" ? "celular" : "computador"}</span>}
        {picked?.marked && (
          <label className="check">
            <input type="checkbox" checked={marked} onChange={(e) => setMarked(e.target.checked)} />
            Marcar problemas
          </label>
        )}
        {active && picked && (
          <button type="button" className="quiet" onClick={() => setChosen(null)}>
            Voltar ao vivo
          </button>
        )}
        {button}
      </div>
      <div className={`${picked ? "viewport still" : "viewport"}${live && surfaceClass ? ` ${surfaceClass}` : ""}`} {...(live ? surfaceHandlers : {})}>
        {manual && <p className="manual-hint">Você está no controle: clique e digite na tela. O robô retoma ao devolver.</p>}
        {src && live && <img src={src} alt={`Página ${route(url)}`} />}
        {src && !live && (
          <button type="button" className="zoom" aria-label={`Ampliar a página ${route(url)}`} onClick={() => setZoom(src)}>
            <img src={src} alt="" />
          </button>
        )}
        {!src && <p className="muted">{live ? "Aguardando a primeira imagem" : "Sem captura desta página"}</p>}
      </div>
      {zoom && <Lightbox src={zoom} title={route(url)} onClose={() => setZoom(null)} />}
      {live && view && (
        <p className="browser-action" role="status">
          {view.action}
        </p>
      )}
      {picked?.checks && <Checks page={picked} />}
      {pages.length > 0 && (
        <ul className="visits">
          {pages.map((p) => (
            <li key={p.url}>
              <button type="button" aria-pressed={p === picked} onClick={() => setChosen(p.url === chosen ? null : p.url)}>
                <span className={p.problems ? "dot bad" : "dot"} aria-hidden="true" />
                <span className="visit-path">{route(p.url)}</span>
                <span className="muted">{!p.checks ? "" : p.problems ? `${p.problems} ${p.problems === 1 ? "problema" : "problemas"}` : "sem problemas"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Checks({ page }: { page: PageVisit }) {
  const c = page.checks;
  const items: [string, boolean][] = [[page.status ? `Respondeu com ${page.status}` : "Não abriu", page.status > 0 && page.status < 400]];
  if (c && page.status > 0 && page.status < 400)
    items.push(
      [c.exceptions ? `${c.exceptions} erros de JavaScript` : "Sem erros de JavaScript", !c.exceptions],
      [c.requests ? `${c.requests} requisições falharam` : "Todas as requisições funcionaram", !c.requests],
      [c.accessibility ? `${c.accessibility} regras de acessibilidade violadas` : "Acessibilidade sem violações", !c.accessibility],
      [c.overflowPx ? `Passa ${Math.round(c.overflowPx)} px da tela do celular` : "Cabe na tela do celular", !c.overflowPx],
    );
  return (
    <ul className="checks">
      {items.map(([text, ok]) => (
        <li key={text} className={ok ? "ok" : "bad"}>
          <span aria-hidden="true">{ok ? "✓" : "✕"}</span> {text}
        </li>
      ))}
    </ul>
  );
}
