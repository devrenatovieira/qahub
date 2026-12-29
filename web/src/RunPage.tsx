import { useCallback, useEffect, useState } from "react";
import type { PartialReport } from "../../src/core/types.ts";
import { getRun, Offline, type RunReport, type RunRow } from "./api.ts";
import { Engines, Problems } from "./Details.tsx";
import { STATUS } from "./format.ts";
import { Live } from "./Live.tsx";
import { Report, TerminalHistory } from "./Report.tsx";
import { RunActions } from "./RunActions.tsx";

export function RunPage({ id }: { id: string }) {
  const [data, setData] = useState<{ run: RunRow; report: RunReport | null; partial: PartialReport | null } | null>(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const load = useCallback(
    () =>
      getRun(id).then(
        (d) => {
          setData(d);
          setError("");
          setOffline(false);
        },
        (e: Error) => (e instanceof Offline ? setOffline(true) : setError(e.message)),
      ),
    [id],
  );
  useEffect(() => void load(), [load]);
  // A análise continua no servidor; a tela só espera ele responder de novo.
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [offline, load]);

  if (error)
    return (
      <main>
        <p className="error" role="alert">
          {error}
        </p>
        <a href="#/">Ver todas as execuções</a>
      </main>
    );
  if (!data)
    return (
      <main aria-busy="true">
        <p className="muted">{offline ? "O servidor não está respondendo. Tentando de novo." : "Carregando a execução"}</p>
      </main>
    );
  if (data.report) return <Report report={data.report} actions={<Finished run={data.run} />} />;
  if (data.run.status === "queued" || data.run.status === "running") return <Live run={data.run} onEnd={load} />;
  return (
    <main className="stopped">
      <a className="back-link" href="#/">
        ← Todas as análises
      </a>
      <h1>
        {data.run.project}: {STATUS[data.run.status].toLowerCase()}
      </h1>
      <p className="error">{data.run.error}</p>
      <Finished run={data.run} />
      {data.partial?.engines.some((e) => e.status === "completed") && (
        <>
          <h2>O que foi apurado até a interrupção</h2>
          <Problems findings={data.partial.findings} />
          <Engines engines={data.partial.engines} />
        </>
      )}
      <TerminalHistory runId={data.run.id} />
    </main>
  );
}

function Finished({ run }: { run: RunRow }) {
  return (
    <div className="finished">
      <a className="back-link" href="#/">
        ← Todas as análises
      </a>
      <a className="primary" href="#/">
        Nova análise
      </a>
      <RunActions
        run={run}
        onDeleted={() => {
          window.location.hash = "#/";
        }}
      />
    </div>
  );
}
