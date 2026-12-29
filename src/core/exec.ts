import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Chamado quando o processo precisa ser interrompido (timeout ou cancelamento). */
  onKill?: () => void;
  maxOutput?: number;
  /** Recebe cada linha assim que sai, para acompanhamento ao vivo. */
  onLine?: (line: string) => void;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Só o necessário para git e docker: o ambiente do usuário não vaza para o projeto analisado. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "USER", "LANG", "XDG_RUNTIME_DIR", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "SSH_AUTH_SOCK"];
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
}

/** Mantém o começo e o fim da saída, que é onde erros costumam aparecer. */
class Capture {
  private head = "";
  private tail = "";
  private readonly half: number;
  constructor(max: number) {
    this.half = Math.floor(max / 2);
  }
  add(text: string): void {
    const room = this.half - this.head.length;
    if (room > 0) {
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    if (text) this.tail = (this.tail + text).slice(-this.half);
  }
  toString(): string {
    return this.head + this.tail;
  }
}

export function exec(command: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  const { timeoutMs = 120_000, signal, maxOutput = 20_000_000 } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Execução cancelada"));
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? cleanEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = new Capture(maxOutput);
    const err = new Capture(maxOutput);
    const splitter = () => {
      let rest = "";
      return (text: string) => {
        if (!options.onLine) return;
        const lines = (rest + text).split(/\r?\n|\r/);
        rest = (lines.pop() ?? "").slice(-4000);
        for (const line of lines) options.onLine(stripVTControlCharacters(line));
      };
    };
    const outLines = splitter();
    const errLines = splitter();
    let timedOut = false;
    const kill = () => {
      options.onKill?.();
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
    };
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out.add(d);
      outLines(d);
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      err.add(d);
      errLines(d);
    });
    child.on("error", (e) => {
      cleanup();
      reject(e);
    });
    child.on("close", (code) => {
      cleanup();
      if (signal?.aborted) return reject(new Error("Execução cancelada"));
      resolve({ code: code ?? -1, stdout: out.toString(), stderr: err.toString(), timedOut });
    });
  });
}

export function lastLines(text: string, count = 15): string {
  return stripVTControlCharacters(text).trim().split("\n").slice(-count).join("\n");
}
