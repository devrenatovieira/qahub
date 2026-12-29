import { useState } from "react";
import { useUser } from "./Auth.tsx";
import { deleteRun, type RunRow, rerun } from "./api.ts";
import { ConfirmModal } from "./Modal.tsx";

/** Ações de uma análise terminada, iguais na lista e na página dela. */
export function RunActions({ run, onDeleted }: { run: RunRow; onDeleted: () => void }) {
  const ctx = useUser();
  const [busy, setBusy] = useState<"rerun" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  // Leitor não altera nada: sem reprocessar nem excluir.
  if (ctx?.user.role === "leitor") return null;
  const act = async (kind: "rerun" | "delete", action: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir a ação");
    }
    setBusy(null);
  };
  const again = () =>
    act("rerun", async () => {
      const { id } = await rerun(run.id);
      window.location.hash = `#/execucao/${id}`;
    });
  const remove = () => {
    setConfirming(false);
    void act("delete", async () => {
      await deleteRun(run.id);
      onDeleted();
    });
  };
  return (
    <div className="run-actions">
      <button type="button" className="quiet" disabled={busy !== null} onClick={again} aria-label={`Reprocessar ${run.project}`}>
        {busy === "rerun" ? "Iniciando" : "Reprocessar"}
      </button>
      <button
        type="button"
        className="quiet danger"
        disabled={busy !== null}
        onClick={() => setConfirming(true)}
        aria-label={`Excluir análise de ${run.project}`}
      >
        {busy === "delete" ? "Excluindo" : "Excluir"}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirming && (
        <ConfirmModal
          title="Excluir análise"
          message={
            <>
              Excluir esta análise de <b>{run.project}</b> e seus relatórios? O projeto original não é alterado.
            </>
          }
          confirmLabel="Excluir"
          danger
          onConfirm={remove}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
