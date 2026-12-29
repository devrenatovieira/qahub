import path from "node:path";
import { type ExecResult, exec } from "./exec.ts";

export const IMAGES = {
  semgrep: "semgrep/semgrep:1.190.0",
  trivy: "aquasec/trivy:0.76.2",
  gitleaks: "zricethezav/gitleaks:v8.30.1",
  hadolint: "hadolint/hadolint:v2.18.0",
  schemathesis: "schemathesis/schemathesis:4.36.5",
  k6: "grafana/k6:2.4.0",
  zap: "zaproxy/zap-stable:2.17.1",
  browser: "qahub/browser:9",
  translator: "qahub/translator:1",
  node: "node:24-slim",
} as const;

/** Imagens próprias, construídas no primeiro uso a partir destas pastas. */
const LOCAL_IMAGES: Record<string, string> = { [IMAGES.browser]: "runner", [IMAGES.translator]: "translator" };

export interface Mount {
  host: string;
  container: string;
  readonly?: boolean;
}

export interface ContainerSpec {
  runId: string;
  name: string;
  image: string;
  command?: string[];
  entrypoint?: string;
  mounts?: Mount[];
  env?: Record<string, string>;
  /** Rede docker, "none" ou "host". O padrão é a bridge, com acesso à internet. */
  network?: string;
  workdir?: string;
  user?: string;
  memory?: string;
  cpus?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Devolver verdadeiro indica que a linha foi tratada e não deve ir para o terminal. */
  onLine?: (line: string) => boolean;
  /** Comando a mostrar no terminal, quando o real tem preparação que só atrapalharia a leitura. */
  display?: string;
}

export const LABEL = "qahub.run";
export const hostUser = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;

export function containerArgs(spec: ContainerSpec): string[] {
  const args = [
    "--name",
    `qahub-${spec.runId}-${spec.name}`,
    "--label",
    `${LABEL}=${spec.runId}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "2048",
    "--memory",
    spec.memory ?? "2g",
    "--cpus",
    spec.cpus ?? "4",
    "--user",
    spec.user ?? hostUser,
  ];
  if (spec.network) args.push("--network", spec.network);
  if (spec.workdir) args.push("--workdir", spec.workdir);
  if (spec.entrypoint !== undefined) args.push("--entrypoint", spec.entrypoint);
  for (const m of spec.mounts ?? []) {
    args.push("--mount", `type=bind,"src=${m.host}","dst=${m.container}"${m.readonly ? ",readonly" : ""}`);
  }
  for (const [k, v] of Object.entries(spec.env ?? {})) args.push("--env", `${k}=${v}`);
  return [...args, spec.image, ...(spec.command ?? [])];
}

const ready = new Map<string, Promise<void>>();

/** Baixa a imagem à parte, para uma rede lenta não consumir o tempo limite da ferramenta. */
export function ensureImage(image: string, signal?: AbortSignal): Promise<void> {
  const known = ready.get(image);
  if (known) return known;
  const task = (async () => {
    if ((await docker(["image", "inspect", image], 30_000, signal)).code === 0) return;
    const folder = LOCAL_IMAGES[image];
    const get = folder ? ["build", "-q", "-t", image, path.resolve(import.meta.dirname, "../..", folder)] : ["pull", "-q", image];
    await dockerOk(get, 3_600_000, signal);
  })();
  ready.set(image, task);
  task.catch(() => ready.delete(image));
  return task;
}

export async function runContainer(spec: ContainerSpec): Promise<ExecResult> {
  await ensureImage(spec.image, spec.signal);
  const result = await exec("docker", ["run", "--rm", "--init", "--pull", "never", ...containerArgs(spec)], {
    timeoutMs: spec.timeoutMs ?? 600_000,
    signal: spec.signal,
    onLine: spec.onLine && ((line) => void spec.onLine?.(line)),
    onKill: () => void exec("docker", ["rm", "-f", `qahub-${spec.runId}-${spec.name}`]).catch(() => {}),
  });
  // 125: o próprio docker falhou (imagem ausente, mount inválido), não a ferramenta.
  if (result.code === 125) throw new Error(`Docker não iniciou ${spec.image}: ${result.stderr.trim().slice(-500)}`);
  return result;
}

export async function docker(args: string[], timeoutMs = 60_000, signal?: AbortSignal): Promise<ExecResult> {
  return exec("docker", args, { timeoutMs, signal });
}

export async function dockerOk(args: string[], timeoutMs?: number, signal?: AbortSignal): Promise<string> {
  const r = await docker(args, timeoutMs, signal);
  if (r.code !== 0) throw new Error(`docker ${args[0]} falhou: ${(r.stderr || r.stdout).trim().slice(-1500)}`);
  return r.stdout.trim();
}

/** Remove tudo que uma execução criou. Só toca em recursos com o rótulo dela. */
export async function cleanupRun(runId: string): Promise<void> {
  const filter = ["--filter", `label=${LABEL}=${runId}`];
  const list = async (args: string[]) => (await docker(args)).stdout.split("\n").filter(Boolean);
  const containers = await list(["ps", "-aq", ...filter]);
  if (containers.length) await docker(["rm", "-f", "-v", ...containers]);
  const networks = await list(["network", "ls", "-q", ...filter]);
  if (networks.length) await docker(["network", "rm", ...networks]);
  const images = await list(["images", "-q", ...filter]);
  if (images.length) await docker(["rmi", "-f", ...new Set(images)]);
}
