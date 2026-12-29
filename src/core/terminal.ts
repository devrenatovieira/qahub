import type { ContainerSpec } from "./docker.ts";
import type { ProjectConfig } from "./options.ts";
import type { RunEvent } from "./types.ts";

export interface Command {
  output: (line: string) => void;
  end: (code: number) => void;
}
/** Registra um comando para a pessoa acompanhar no terminal do painel. */
export type Terminal = (text: string) => Command;

const FLUSH_MS = 300;
// Lote de linhas por evento de saída: limita o tamanho de cada evento sem perder nada.
const BATCH = 200;
// Teto por comando, só como proteção contra saídas descontroladas (ex.: um loop infinito).
const MAX_LINES = 5000;

const quote = (arg: string) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

/** O comando como alguém o digitaria, sem os detalhes do container em que ele roda. */
export function commandText(spec: Pick<ContainerSpec, "image" | "command" | "entrypoint" | "display">): string {
  if (spec.display) return spec.display;
  const [first, ...rest] = spec.command ?? [];
  if (first === "sh" && rest[0] === "-c") return rest[1] ?? "";
  const tool =
    spec.entrypoint ??
    spec.image
      .replace(/[:@].*$/, "")
      .split("/")
      .at(-1) ??
    spec.image;
  const args = first === undefined || first === tool ? rest : [first, ...rest];
  return [tool, ...args].map(quote).join(" ");
}

/** Oculta cabeçalhos de autenticação, a senha de teste e variáveis do qahub.yaml em tudo que vai para a tela. */
export function redactor(config: Pick<ProjectConfig, "headers" | "env" | "login">, extra: string[] = []): (text: string) => string {
  const values = [...Object.values(config.headers).flatMap((v) => [v, ...v.split(/\s+/)]), ...Object.values(config.env), config.login?.password ?? ""];
  const secrets = [...new Set([...values.filter((v) => v.length >= 8), ...extra])].sort((a, b) => b.length - a.length);
  return (text) => secrets.reduce((t, s) => t.replaceAll(s, "•••"), text);
}

/** Transmite a saída completa do comando em lotes, como um terminal de verdade: nada é descartado até o teto de segurança. */
export function createTerminal(engine: string, show: (event: Omit<RunEvent, "at">) => void, redact: (text: string) => string, nextId: () => number): Terminal {
  return (text) => {
    const id = nextId();
    const started = Date.now();
    let lines: string[] = [];
    let total = 0;
    let dropped = 0;
    let timer: NodeJS.Timeout | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!lines.length) return;
      show({ kind: "output", engine, message: lines.join("\n"), command: { id } });
      lines = [];
    };
    show({ kind: "command", engine, message: redact(text).slice(0, 4000), command: { id } });
    return {
      output: (line) => {
        const clean = redact(line.trimEnd()).slice(0, 2000);
        if (!clean.trim()) return;
        if (total >= MAX_LINES) {
          dropped++;
          return;
        }
        lines.push(clean);
        total++;
        // Fecha o lote assim que enche, pra o evento não ficar gigante; senão, solta no tempo.
        if (lines.length >= BATCH) flush();
        else timer ??= setTimeout(flush, FLUSH_MS).unref();
      },
      end: (code) => {
        if (dropped) lines.push(`[mais ${dropped} linhas omitidas: o comando passou do teto de ${MAX_LINES} linhas]`);
        flush();
        show({ kind: "command", engine, message: "", command: { id, code, durationMs: Date.now() - started } });
      },
    };
  };
}
