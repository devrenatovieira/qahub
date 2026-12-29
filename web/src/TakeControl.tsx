import { type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState, type WheelEvent } from "react";
import { type ControlEvent, sendControl } from "./api.ts";

const KEYS = new Set(["Enter", "Backspace", "Tab", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

interface Surface {
  tabIndex: number;
  className: string;
  onPointerUp: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onWheel: (e: WheelEvent) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onContextMenu: (e: { preventDefault: () => void }) => void;
}

/**
 * "Assumir controle" da tela ao vivo: o usuário clica e digita na imagem; os eventos vão ao robô, que pausa e os repassa à página.
 * `live` diz se há transmissão ao vivo agora (fora disso não há o que controlar).
 */
export function useTakeControl(runId: string, folder: string, live: boolean): { manual: boolean; button: ReactNode; surface: Surface } {
  const [manual, setManual] = useState(false);
  const lastMove = useRef(0);
  const lastWheel = useRef(0);

  const send = useCallback(
    (events: ControlEvent[]) => {
      sendControl(runId, folder, events).catch(() => {});
    },
    [runId, folder],
  );

  // Se a transmissão ao vivo acabar, devolve o controle sozinho.
  useEffect(() => {
    if (!live && manual) {
      setManual(false);
      send([{ t: "release" }]);
    }
  }, [live, manual, send]);

  const take = () => {
    setManual(true);
    send([{ t: "take" }]);
  };
  const release = () => {
    setManual(false);
    send([{ t: "release" }]);
  };

  const frac = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height };
  };

  const surface: Surface = {
    tabIndex: manual ? 0 : -1,
    className: manual ? "manual" : "",
    onPointerUp: (e) => {
      if (!manual) return;
      (e.currentTarget as HTMLElement).focus();
      send([{ t: "click", ...frac(e), button: e.button, double: e.detail >= 2 }]);
    },
    onPointerMove: (e) => {
      if (!manual) return;
      const now = Date.now();
      if (now - lastMove.current < 80) return;
      lastMove.current = now;
      send([{ t: "move", ...frac(e) }]);
    },
    onWheel: (e) => {
      if (!manual) return;
      const now = Date.now();
      if (now - lastWheel.current < 90) return;
      lastWheel.current = now;
      send([{ t: "wheel", deltaY: Math.max(-1000, Math.min(1000, e.deltaY)) }]);
    },
    onKeyDown: (e) => {
      if (!manual) return;
      const k = e.key;
      if (k.length === 1) send([{ t: "text", text: k }]);
      else if (KEYS.has(k)) send([{ t: "key", key: k }]);
      else return;
      e.preventDefault();
    },
    onContextMenu: (e) => {
      if (manual) e.preventDefault();
    },
  };

  const button = live ? (
    <button type="button" className={manual ? "take on" : "take"} onClick={manual ? release : take} aria-pressed={manual}>
      {manual ? "Devolver controle" : "Assumir controle"}
    </button>
  ) : null;

  return { manual, button, surface };
}
