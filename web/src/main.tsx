import "./styles.css";
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AuthGate, UserMenu, useUser } from "./Auth.tsx";
import { Docs } from "./Docs.tsx";
import { Home } from "./Home.tsx";
import { RunPage } from "./RunPage.tsx";

type Route = { name: "home" } | { name: "run"; id: string } | { name: "docs" };

/** Só rotas de verdade mudam a tela. Âncoras internas (#doc-...) são tratadas na própria página, sem trocar de rota. */
function parseRoute(): Route {
  const hash = window.location.hash;
  const run = /^#\/execucao\/([\w-]+)/.exec(hash);
  const id = run?.[1];
  if (id) return { name: "run", id };
  if (/^#\/docs\b/.test(hash)) return { name: "docs" };
  return { name: "home" };
}

/** Marquinha da marca Zire no canto do cabeçalho. O começo do vídeo é um flash branco, então o loop recomeça em 0,4 s. */
function BrandVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const restart = () => {
      video.currentTime = 0.4;
      void video.play();
    };
    video.addEventListener("ended", restart);
    void video.play();
    return () => video.removeEventListener("ended", restart);
  }, []);
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: vídeo decorativo sem controles, não é focável
    <video ref={ref} className="brand-video" src="/brand/zire.mp4#t=0.4" autoPlay muted playsInline preload="auto" aria-hidden="true" disablePictureInPicture />
  );
}

function IconGrid() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </svg>
  );
}
function IconBook() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" />
      <path d="M4 5.5V21.5" />
    </svg>
  );
}
function IconChevron() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M15 6 9 12l6 6" />
    </svg>
  );
}
function IconExit() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
      <path d="M10 17l-5-5 5-5" />
      <path d="M5 12h12" />
    </svg>
  );
}

function Sidebar({ route, collapsed, onToggle }: { route: Route; collapsed: boolean; onToggle: () => void }) {
  const onAnalyses = route.name === "home" || route.name === "run";
  const ctx = useUser();
  return (
    <aside className="sidebar">
      <div className="side-head">
        <a href="#/" className="brand" aria-label="Zire QA HUB, início">
          <BrandVideo />
          <span className="brand-name">
            Zire <b>QA HUB</b>
          </span>
        </a>
        <button type="button" className="side-toggle" onClick={onToggle} aria-label={collapsed ? "Expandir menu" : "Recolher menu"} aria-expanded={!collapsed}>
          <IconChevron />
        </button>
      </div>
      <a href="#/" className="side-cta" aria-label="Nova análise" title="Nova análise">
        <span className="ico" aria-hidden="true">
          +
        </span>
        <span className="lbl">Nova análise</span>
      </a>
      <nav className="side-nav" aria-label="Navegação principal">
        <a href="#/" aria-current={onAnalyses ? "page" : undefined} title="Análises">
          <IconGrid />
          <span className="lbl">Análises</span>
        </a>
        <a href="#/docs" aria-current={route.name === "docs" ? "page" : undefined} title="Documentação">
          <IconBook />
          <span className="lbl">Documentação</span>
        </a>
      </nav>
      <div className="side-foot">
        {collapsed ? (
          <button type="button" className="side-logout" onClick={() => ctx?.signOut()} aria-label="Sair" title={ctx ? `${ctx.user.username} — sair` : "Sair"}>
            <IconExit />
          </button>
        ) : (
          <UserMenu />
        )}
        {!collapsed && (
          <small className="side-credit">
            © {new Date().getFullYear()} <b>Renato Vieira</b>
          </small>
        )}
      </div>
    </aside>
  );
}

function App() {
  const [route, setRoute] = useState(parseRoute);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("qahub:sidebar") === "1");
  useEffect(() => {
    try {
      localStorage.setItem("qahub:sidebar", collapsed ? "1" : "0");
    } catch {
      // Sem armazenamento, o estado do menu só não é lembrado entre visitas.
    }
  }, [collapsed]);
  useEffect(() => {
    const update = () => {
      const next = parseRoute();
      setRoute((prev) => {
        // Trocou de tela de verdade: volta ao topo. Mesma rota (âncora interna): não mexe na rolagem.
        if (prev.name !== next.name || (prev.name === "run" && next.name === "run" && prev.id !== next.id)) window.scrollTo(0, 0);
        return next;
      });
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return (
    <AuthGate>
      <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
        <Sidebar route={route} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
        <div className="app-main">{route.name === "run" ? <RunPage key={route.id} id={route.id} /> : route.name === "docs" ? <Docs /> : <Home />}</div>
      </div>
    </AuthGate>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
