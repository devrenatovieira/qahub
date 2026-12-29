import { useCallback, useEffect, useRef, useState } from "react";
import { type FolderListing, listFolders } from "./api.ts";

export function FolderPicker({ start, onPick, onClose }: { start: string; onPick: (path: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [data, setData] = useState<FolderListing | null>(null);
  const [error, setError] = useState("");

  const open = useCallback(async (path: string) => {
    try {
      setData(await listFolders(path));
      setError("");
      list.current?.scrollTo(0, 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível abrir a pasta");
    }
  }, []);

  useEffect(() => {
    dialog.current?.showModal();
    // Um caminho digitado pela metade não impede de navegar: volta para a pasta pessoal.
    listFolders(start.startsWith("/") ? start : "")
      .catch(() => listFolders())
      .then(setData, (e: Error) => setError(e.message));
  }, [start]);

  return (
    <dialog ref={dialog} className="picker" aria-labelledby="picker-title" onClose={onClose}>
      <h2 id="picker-title">Escolher pasta</h2>
      <p className="picker-path">{data?.path ?? "Carregando"}</p>
      <div className="picker-nav">
        <button type="button" className="quiet" disabled={!data?.parent} onClick={() => data?.parent && open(data.parent)}>
          Voltar um nível
        </button>
        <button type="button" className="quiet" disabled={!data || data.path === data.home} onClick={() => data && open(data.home)}>
          Pasta pessoal
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ul ref={list}>
        {data?.folders.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => open(f.path)}>
              <span>{f.name}</span>
              {f.project && <span className="picker-tag">projeto</span>}
            </button>
          </li>
        ))}
        {data?.folders.length === 0 && <li className="muted picker-empty">Não há outras pastas aqui dentro.</li>}
      </ul>
      <div className="picker-actions">
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
          Cancelar
        </button>
        <button
          type="button"
          className="primary"
          disabled={!data}
          onClick={() => {
            if (data) onPick(data.path);
            dialog.current?.close();
          }}
        >
          Usar esta pasta
        </button>
      </div>
    </dialog>
  );
}
