import { useEffect, useRef } from "react";

/** Imagem ampliada. O elemento dialog já fecha com Esc e devolve o foco a quem o abriu. */
export function Lightbox({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc e o botão Fechar atendem o teclado
    <dialog ref={dialog} className="lightbox" aria-label={title} onClose={onClose} onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <div className="lightbox-bar">
        <strong>{title}</strong>
        <button type="button" className="close" aria-label="Fechar imagem" onClick={() => dialog.current?.close()}>
          ✕
        </button>
      </div>
      <div className="lightbox-body">
        <img src={src} alt={title} />
      </div>
    </dialog>
  );
}
