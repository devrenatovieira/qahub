import { type FormEvent, useEffect, useState } from "react";
import { AccessFields } from "./AccessFields.tsx";
import { useUser } from "./Auth.tsx";
import { type AccessInput, createRun, listRuns, type RunMode, type RunRow, uploadProject } from "./api.ts";
import { FolderPicker } from "./FolderPicker.tsx";
import { MODES, STATUS, verdictLabel, when } from "./format.ts";
import { RunActions } from "./RunActions.tsx";

export function Home() {
  const ctx = useUser();
  const canRun = ctx?.user.role !== "leitor";
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    let alive = true;
    const load = () =>
      listRuns().then(
        (r) => {
          if (!alive) return;
          setRuns(r);
          setLoadError("");
        },
        (e: Error) => alive && setLoadError(e.message),
      );
    void load();
    const timer = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const rodando = runs?.filter((r) => r.status === "running" || r.status === "queued") ?? [];

  return (
    <main className="home">
      {rodando.length > 0 && (
        <section className="running-now" aria-label="Análises em execução agora">
          <h2 className="running-now-title">
            <span className="running-dot" aria-hidden="true" />
            Rodando agora <span className="running-count">{rodando.length}</span>
          </h2>
          <ul className="running-list">
            {rodando.map((r) => (
              <li key={r.id}>
                <a href={`#/execucao/${r.id}`}>
                  <span className="running-project">{r.project}</span>
                  <span className={`running-state ${r.status}`}>{r.status === "running" ? "analisando" : "na fila"}</span>
                  <span className="running-open">Acompanhar →</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="running-hint muted">
            Cada análise segue no servidor mesmo se você fechar a aba. Abra em abas separadas para acompanhar várias ao mesmo tempo.
          </p>
        </section>
      )}
      <div className="home-cols">
        {canRun ? (
          <NewRunForm />
        ) : (
          <p className="muted readonly-note">Seu perfil é somente leitura: você acompanha as análises abaixo, mas não inicia novas.</p>
        )}
        <section className="history" aria-labelledby="historico">
          <h2 id="historico">Execuções</h2>
          {loadError && (
            <p className="error" role="alert">
              {loadError}
            </p>
          )}
          {runs?.length === 0 && <p className="muted">Nenhum projeto foi analisado ainda. Informe a pasta de um projeto para começar.</p>}
          {!!runs?.length && (
            <ul className="runs">
              {runs.map((r) => (
                <li key={r.id}>
                  <a href={`#/execucao/${r.id}`}>
                    <span className={`runs-badge ${r.status === "completed" ? (r.verdict ?? "") : r.status}`}>{r.score ?? "—"}</span>
                    <span className="runs-main">
                      <span className="runs-project">{r.project}</span>
                      <time dateTime={r.createdAt}>{when(r.createdAt)}</time>
                    </span>
                    <span className={`runs-verdict ${r.verdict ?? r.status}`}>{r.status === "completed" ? verdictLabel(r.verdict) : STATUS[r.status]}</span>
                  </a>
                  {r.status !== "queued" && r.status !== "running" && (
                    <RunActions run={r} onDeleted={() => setRuns((all) => all?.filter((x) => x.id !== r.id) ?? null)} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

const isLocal = (url: string) => {
  if (!URL.canParse(url)) return true;
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
};

const DRAFT = "qahub:nova-analise";
type Origin = "code" | "upload" | "web";

// Pastas e arquivos que não fazem sentido enviar: pesados e reconstruíveis.
const IGNORED = /(^|\/)(node_modules|\.git|dist|build|\.next|out|coverage|\.cache|\.venv|venv|__pycache__|target|\.turbo|\.vercel|vendor|bin|obj)(\/|$)/i;
function pickProjectFiles(list: FileList | null): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const f of Array.from(list)) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (IGNORED.test(rel) || f.size > 30 * 1024 * 1024) continue;
    out.push(f);
  }
  return out;
}
const totalMb = (files: File[]) => (files.reduce((s, f) => s + f.size, 0) / 1024 / 1024).toFixed(1);

// Testes aplicáveis a um site em produção (sem código). Banco e pentest (white-box) ficam de fora.
const BLACKBOX_CHECKS: readonly [string, string][] = [
  ["functional", "Testa como um analista"],
  ["browser", "Usa as telas"],
  ["k6", "Simula muita gente"],
  ["schemathesis", "Provoca a API"],
  ["zap", "Procura brechas (OWASP ZAP)"],
];

function readDraft(): { source: string; mode: RunMode; url: string; pentest: boolean; kind: Origin } {
  const empty = { source: "", mode: "standard" as RunMode, url: "", pentest: true, kind: "code" as Origin };
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? "{}") as Partial<typeof empty>;
    const kind: Origin = d.kind === "web" ? "web" : d.kind === "upload" ? "upload" : "code";
    return {
      source: String(d.source ?? ""),
      mode: d.mode && d.mode in MODES ? d.mode : "standard",
      url: String(d.url ?? ""),
      pentest: Boolean(d.pentest),
      kind,
    };
  } catch {
    return empty;
  }
}

function NewRunForm() {
  const [draft] = useState(readDraft);
  const [kind, setKind] = useState<Origin>(draft.kind);
  const [source, setSource] = useState(draft.source);
  const [files, setFiles] = useState<File[]>([]);
  const [picking, setPicking] = useState(false);
  const [mode, setMode] = useState<RunMode>(draft.mode);
  const [url, setUrl] = useState(draft.url);
  const [access, setAccess] = useState<AccessInput>();
  const [authorized, setAuthorized] = useState(false);
  const [pentest, setPentest] = useState(draft.pentest);
  const [only, setOnly] = useState<string[]>(() => BLACKBOX_CHECKS.map(([id]) => id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toggleCheck = (id: string) => setOnly((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  // code: pasta/git no servidor · upload: envia a pasta do navegador · web: site em produção (blackbox).
  const code = kind === "code";
  const upload = kind === "upload";
  const web = kind === "web";
  const effectiveMode: RunMode = web ? "blackbox" : mode;

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT, JSON.stringify({ source, mode, url, pentest, kind }));
    } catch {
      // Sem armazenamento no navegador, só o rascunho do formulário deixa de ser lembrado.
    }
  }, [source, mode, url, pentest, kind]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      let src = source.trim();
      if (web && only.length === 0) throw new Error("Escolha ao menos um teste para rodar no site.");
      if (upload) {
        if (!files.length) throw new Error("Escolha a pasta do projeto para enviar.");
        src = (await uploadProject(files)).source;
      }
      const { id } = await createRun({
        source: src,
        mode: effectiveMode,
        url: web ? undefined : url.trim() || undefined,
        authorized,
        access: effectiveMode !== "static" ? access : undefined,
        agents: !web && mode !== "static" && pentest && url.trim() ? ["pentest"] : undefined,
        only: web ? only : undefined,
      });
      setSource("");
      setUrl("");
      setFiles([]);
      window.location.hash = `#/execucao/${id}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível iniciar a análise");
      setBusy(false);
    }
  };

  return (
    <form className="new" onSubmit={submit}>
      <h1>Analise um projeto, camada por camada</h1>
      <fieldset className="origin">
        <legend>O que você quer testar</legend>
        <label className="mode">
          <input type="radio" name="origin" checked={code} onChange={() => setKind("code")} />
          <span>
            <strong>Código no servidor (pasta ou git)</strong>
            Uma pasta desta máquina ou um repositório git.
          </span>
        </label>
        <label className="mode">
          <input type="radio" name="origin" checked={upload} onChange={() => setKind("upload")} />
          <span>
            <strong>Enviar projeto (upload)</strong>
            Escolha a pasta do seu projeto no navegador; os arquivos são enviados ao servidor.
          </span>
        </label>
        <label className="mode">
          <input type="radio" name="origin" checked={web} onChange={() => setKind("web")} />
          <span>
            <strong>Site em produção (sem código)</strong>
            Só o endereço. Testa o site no ar como uma caixa-preta.
          </span>
        </label>
      </fieldset>
      <label htmlFor="source">{web ? "Endereço do site em produção" : upload ? "Projeto para enviar" : "Pasta do computador ou endereço git"}</label>
      {upload ? (
        <div className="source">
          <input
            id="source"
            type="file"
            multiple
            onChange={(e) => setFiles(pickProjectFiles(e.target.files))}
            ref={(el) => {
              if (el) {
                el.setAttribute("webkitdirectory", "");
                el.setAttribute("directory", "");
              }
            }}
          />
        </div>
      ) : (
        <div className="source">
          <input
            id="source"
            required
            type={web ? "url" : "text"}
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder={web ? "https://seusite.com.br" : "/home/voce/projetos/loja"}
            autoComplete="off"
            spellCheck={false}
          />
          {code && (
            <button type="button" className="quiet" onClick={() => setPicking(true)}>
              Escolher pasta
            </button>
          )}
        </div>
      )}
      {picking && code && <FolderPicker start={source.trim()} onPick={setSource} onClose={() => setPicking(false)} />}
      {upload && (
        <p className="muted">
          {files.length > 0
            ? `${files.length} arquivos selecionados (${totalMb(files)} MB). node_modules, .git e pastas de build são descartados no envio.`
            : "Escolha a pasta do projeto. Os arquivos são enviados ao servidor do QA Hub e analisados lá; node_modules, .git e builds são ignorados."}
        </p>
      )}
      {web && !isLocal(source) && (
        <label className="check">
          <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} />
          Tenho permissão para testar este site. Os testes enviam carga e entradas inválidas.
        </label>
      )}
      {web && (
        <>
          <fieldset className="checks">
            <legend>O que testar neste site</legend>
            {BLACKBOX_CHECKS.map(([id, label]) => (
              <label key={id} className="check">
                <input type="checkbox" checked={only.includes(id)} onChange={() => toggleCheck(id)} />
                {label}
              </label>
            ))}
          </fieldset>
          <p className="muted">
            Sem o código, não rodam o exame do banco (precisa de credenciais) nem o pentest (precisa da fonte). Para passar por um login, use “Assumir controle”
            enquanto a tela estiver ao vivo.
          </p>
        </>
      )}
      {!web && (
        <fieldset>
          <legend>Tipo de análise</legend>
          {(Object.keys(MODES) as (keyof typeof MODES)[]).map((m) => {
            const info = MODES[m];
            return (
              <label key={m} className={info.recommended ? "mode recommended" : "mode"}>
                <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
                <span>
                  <strong>
                    {info.label}
                    {info.recommended && <em className="mode-badge rec">Recomendada</em>}
                    <em className={m === "deep" ? "mode-badge slow" : "mode-badge"}>{info.speed}</em>
                  </strong>
                  {info.desc}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {(code || upload || web) && effectiveMode !== "static" && source.trim() !== "" && (
        <AccessFields source={source.trim()} running={web || url.trim() !== ""} onChange={setAccess} />
      )}
      {!web && mode !== "static" && (
        <details open={url !== "" || undefined}>
          <summary>A aplicação já está no ar</summary>
          <label htmlFor="url">Endereço</label>
          <input id="url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:3000" />
          {!isLocal(url) && !pentest && (
            <label className="check">
              <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} />
              Tenho permissão para testar este endereço. Os testes enviam carga e entradas inválidas.
            </label>
          )}
        </details>
      )}
      {!web && mode !== "static" && (
        <fieldset className="agents">
          <legend>Agentes de IA</legend>
          <label className="check">
            <input type="checkbox" checked={pentest} onChange={(e) => setPentest(e.target.checked)} />
            <span>
              <strong>Pentest com IA (Shannon)</strong>
              Lê o código-fonte e comprova cada vulnerabilidade explorando a aplicação no ar. Exige a aplicação em um endereço e sua autorização.
            </span>
          </label>
          {pentest && (
            <div className="agent-detail">
              {url.trim() === "" && <p className="notice">O pentest precisa do endereço da aplicação. Preencha “a aplicação já está no ar”, acima.</p>}
              <label className="check">
                <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} />
                Tenho permissão para fazer um teste de invasão neste alvo. O agente envia ataques simulados.
              </label>
              <p className="muted">
                Precisa do SYSTEM-TESTE (Shannon) configurado com <code>QAHUB_SYT_HOME</code> apontando para a raiz dele. Sem isso, o pentest é pulado com um
                aviso.
              </p>
            </div>
          )}
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? (upload ? "Enviando" : "Iniciando") : web ? "Testar site" : upload ? "Enviar e analisar" : "Analisar projeto"}
      </button>
    </form>
  );
}
