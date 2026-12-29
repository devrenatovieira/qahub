// Controle manual da página ao vivo: o painel manda cliques/teclas, o robô pausa e repassa à página.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const FILE = `${process.env.OUT ?? "/out"}/control.jsonl`;

/** Coordenadas chegam como fração da imagem [0,1] para não depender da escala do stream. */
function toViewport(page, event) {
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  return { x: Math.max(0, Math.min(1, event.fx ?? 0)) * vp.width, y: Math.max(0, Math.min(1, event.fy ?? 0)) * vp.height };
}

/**
 * Liga o controle manual à página ao vivo. Devolve `{ manual, gate }`:
 * - `manual()` diz se o usuário assumiu o controle;
 * - `gate()` espera enquanto o controle está com o usuário, para a automação pausar sem fechar a página.
 * `getPage` devolve a página aberta no momento (no testador funcional é sempre a mesma).
 */
export function attachControl(getPage) {
  const state = { manual: false };
  let offset = 0;
  let busy = false;

  const dispatch = async (event) => {
    const page = getPage();
    if (!page) return;
    try {
      switch (event.t) {
        case "take":
          state.manual = true;
          break;
        case "release":
          state.manual = false;
          break;
        case "move":
          if (state.manual) {
            const { x, y } = toViewport(page, event);
            await page.mouse.move(x, y);
          }
          break;
        case "click":
          if (state.manual) {
            const { x, y } = toViewport(page, event);
            await page.mouse.click(x, y, { button: event.button === 2 ? "right" : "left", clickCount: event.double ? 2 : 1 });
          }
          break;
        case "wheel":
          if (state.manual) await page.mouse.wheel(0, Number(event.deltaY) || 0);
          break;
        case "text":
          if (state.manual && typeof event.text === "string") await page.keyboard.insertText(event.text);
          break;
        case "key":
          if (state.manual && typeof event.key === "string") await page.keyboard.press(event.key).catch(() => {});
          break;
        default:
          break;
      }
    } catch {
      // Uma falha ao repassar a interação não pode derrubar o teste.
    }
  };

  // Lê as linhas novas do arquivo de controle, sem relê-lo inteiro.
  const poll = async () => {
    if (busy) return;
    busy = true;
    try {
      let fd;
      try {
        fd = openSync(FILE, "r");
      } catch {
        return;
      }
      try {
        const size = fstatSync(fd).size;
        if (size < offset) offset = 0; // arquivo recriado
        if (size > offset) {
          const buf = Buffer.alloc(size - offset);
          readSync(fd, buf, 0, buf.length, offset);
          offset = size;
          for (const line of buf.toString("utf8").split("\n")) {
            const text = line.trim();
            if (!text) continue;
            try {
              await dispatch(JSON.parse(text));
            } catch {
              // linha inválida: ignora
            }
          }
        }
      } finally {
        closeSync(fd);
      }
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(poll, 120);
  timer.unref?.();

  return {
    manual: () => state.manual,
    /** Pausa a automação enquanto o usuário estiver no controle. */
    gate: async () => {
      while (state.manual) await new Promise((r) => setTimeout(r, 200));
    },
    stop: () => clearInterval(timer),
  };
}
