import { randomBytes } from "node:crypto";
import { access, copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { cleanupRun, containerArgs, docker, dockerOk, ensureImage, IMAGES, LABEL, runContainer } from "./docker.ts";
import { exampleEnv } from "./env.ts";
import { cleanEnv, exec, lastLines } from "./exec.ts";
import type { ProjectConfig } from "./options.ts";
import type { Terminal } from "./terminal.ts";
import { shell, toolchainFor } from "./toolchain.ts";
import type { Endpoint, EnvironmentInfo, ProjectProfile, Service } from "./types.ts";

export class UnsafeComposeError extends Error {}

const composeSchema = z.looseObject({
  services: z.record(z.string(), z.looseObject({})),
  volumes: z.record(z.string(), z.looseObject({}).nullable()).optional(),
  configs: z.record(z.string(), z.looseObject({ file: z.string().optional() })).optional(),
  secrets: z.record(z.string(), z.looseObject({ file: z.string().optional() })).optional(),
});

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Opções que dão ao container acesso à máquina hospedeira. */
const FORBIDDEN = [
  "privileged",
  "cap_add",
  "devices",
  "device_cgroup_rules",
  "pid",
  "ipc",
  "userns_mode",
  "uts",
  "cgroup",
  "cgroup_parent",
  "volumes_from",
  "security_opt",
  "gpus",
  "runtime",
  "use_api_socket",
  "credential_spec",
  "provider",
  "external_links",
  "post_start",
  "pre_stop",
];

export interface SanitizedCompose {
  document: Record<string, unknown>;
  ports: Record<string, number[]>;
  removed: string[];
}

/**
 * Reescreve um compose de terceiros para rodar isolado: sem portas no host, sem redes externas e sem
 * montar nada de fora do projeto. O que não dá para isolar com segurança é recusado.
 */
export function sanitizeCompose(input: unknown, root: string, runId: string): SanitizedCompose {
  const doc = composeSchema.parse(input);
  const removed: string[] = [];
  const ports: Record<string, number[]> = {};
  const inside = (p: unknown, what: string) => {
    if (typeof p !== "string") throw new UnsafeComposeError(`${what}: caminho inválido`);
    const abs = path.resolve(root, p);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new UnsafeComposeError(`${what} aponta para fora do projeto (${p})`);
  };

  const services: Record<string, unknown> = {};
  for (const [name, original] of Object.entries(doc.services)) {
    const s: Record<string, unknown> = { ...original };
    for (const key of FORBIDDEN) {
      const v = s[key];
      if (v === undefined || v === null || v === false || (Array.isArray(v) && !v.length)) continue;
      throw new UnsafeComposeError(`o serviço "${name}" usa "${key}", que dá acesso à máquina hospedeira`);
    }
    if (typeof s.network_mode === "string" && s.network_mode !== "bridge") {
      throw new UnsafeComposeError(`o serviço "${name}" usa network_mode "${s.network_mode}"`);
    }
    for (const v of Array.isArray(s.volumes) ? s.volumes : []) {
      if (!isObject(v)) throw new UnsafeComposeError(`volume não reconhecido em "${name}"`);
      if (v.type === "bind") inside(v.source, `um volume de "${name}"`);
      else if (v.type !== "volume" && v.type !== "tmpfs") throw new UnsafeComposeError(`volume do tipo "${String(v.type)}" em "${name}"`);
    }
    if (isObject(s.build)) {
      const b = s.build;
      if (b.privileged || b.ssh || b.entitlements || b.network === "host") throw new UnsafeComposeError(`o build de "${name}" pede privilégios`);
      inside(b.context ?? ".", `o build de "${name}"`);
      for (const extra of Object.values(isObject(b.additional_contexts) ? b.additional_contexts : {})) inside(extra, `o build de "${name}"`);
      s.build = { ...b, labels: { [LABEL]: runId } };
      s.image = `qahub-run/${runId}-${name}`.toLowerCase();
    }
    for (const e of Array.isArray(s.env_file) ? s.env_file : []) inside(isObject(e) ? e.path : e, `env_file de "${name}"`);
    const targets = [
      ...(Array.isArray(s.ports) ? s.ports : []).map((p) => (isObject(p) ? Number(p.target) : Number.NaN)),
      ...(Array.isArray(s.expose) ? s.expose : []).map(Number),
    ].filter((n) => Number.isInteger(n) && n > 0);
    ports[name] = [...new Set(targets)];
    for (const key of ["ports", "networks", "network_mode", "container_name", "deploy", "extra_hosts", "logging", "profiles", "restart"]) {
      if (s[key] !== undefined) {
        delete s[key];
        if (key === "deploy" || key === "extra_hosts") removed.push(`${name}.${key}`);
      }
    }
    s.labels = { ...(isObject(s.labels) ? s.labels : {}), [LABEL]: runId };
    s.mem_limit = "2g";
    s.pids_limit = 2048;
    services[name] = s;
  }

  const volumes: Record<string, unknown> = {};
  for (const [name, v] of Object.entries(doc.volumes ?? {})) {
    if (v?.external) throw new UnsafeComposeError(`o volume "${name}" é externo e poderia conter dados reais`);
    if (v?.driver_opts) throw new UnsafeComposeError(`o volume "${name}" usa driver_opts`);
    volumes[name] = { labels: { [LABEL]: runId } };
  }
  for (const kind of ["configs", "secrets"] as const) {
    for (const [name, v] of Object.entries(doc[kind] ?? {})) {
      if (v.external) throw new UnsafeComposeError(`${kind} "${name}" é externo`);
      if (v.file) inside(v.file, `${kind} "${name}"`);
    }
  }
  return {
    document: {
      name: `qahub-${runId}`,
      services,
      volumes,
      ...(doc.configs ? { configs: doc.configs } : {}),
      ...(doc.secrets ? { secrets: doc.secrets } : {}),
      networks: { default: { external: true, name: networkName(runId) } },
    },
    ports,
    removed,
  };
}

export const networkName = (runId: string) => `qahub-${runId}`;

export interface EnvironmentContext {
  runId: string;
  root: string;
  workDir: string;
  profile: ProjectProfile;
  config: ProjectConfig;
  signal?: AbortSignal;
  terminal: Terminal;
  log: (message: string) => void;
}

export interface Environment {
  info: EnvironmentInfo;
  /** Rede em que os motores devem rodar para enxergar a aplicação. */
  network: string;
  composeServices: Record<string, { image: string; env: Record<string, string> }>;
  stop: () => Promise<void>;
}

const WEB_PORTS = [3000, 3001, 4000, 4173, 4200, 5000, 5173, 8000, 8080, 8081, 80];
const SPEC_PATHS = [
  "/openapi.json",
  "/openapi.yaml",
  "/api/openapi.json",
  "/swagger.json",
  "/swagger/v1/swagger.json",
  "/v3/api-docs",
  "/api-json",
  "/api/docs-json",
  "/docs-json",
  "/docs/openapi.json",
];

const PROBE = `
const targets = JSON.parse(process.env.TARGETS), specs = JSON.parse(process.env.SPECS);
const get = (u) => fetch(u, { redirect: "manual", signal: AbortSignal.timeout(6000) });
const out = await Promise.all(targets.map(async ({ service, url }) => {
  try {
    const r = await get(url);
    const type = r.headers.get("content-type") ?? "";
    await r.body?.cancel();
    const e = { service, url, status: r.status, html: type.includes("text/html") || (r.status >= 300 && r.status < 400) };
    for (const p of specs) {
      try {
        const s = await get(url + p);
        const body = (await s.text()).slice(0, 5e6);
        if (s.status === 200 && /["']?(openapi|swagger)["']?\\s*:/.test(body.slice(0, 5000)) && !body.trimStart().startsWith("<")) { e.openapiUrl = url + p; break; }
      } catch {}
    }
    return e;
  } catch { return null; }
}));
console.log(JSON.stringify(out.filter(Boolean)));
`;

const endpointsSchema = z.array(z.object({ service: z.string(), url: z.string(), status: z.number(), html: z.boolean(), openapiUrl: z.string().optional() }));

async function probe(ctx: Pick<EnvironmentContext, "runId" | "signal">, network: string, targets: { service: string; url: string }[]): Promise<Endpoint[]> {
  if (!targets.length) return [];
  const r = await runContainer({
    runId: ctx.runId,
    name: `probe-${randomBytes(3).toString("hex")}`,
    image: IMAGES.node,
    network,
    memory: "512m",
    timeoutMs: 90_000,
    signal: ctx.signal,
    env: { TARGETS: JSON.stringify(targets), SPECS: JSON.stringify(SPEC_PATHS) },
    command: ["node", "--input-type=module", "-e", PROBE],
  });
  try {
    return endpointsSchema.parse(JSON.parse(r.stdout.trim() || "[]"));
  } catch {
    return [];
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForEndpoints(
  ctx: EnvironmentContext,
  targets: { service: string; url: string }[],
  alive: () => Promise<boolean>,
  timeoutMs = 180_000,
): Promise<Endpoint[]> {
  const deadline = Date.now() + timeoutMs;
  let best: Endpoint[] = [];
  let stable = 0;
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw new Error("Execução cancelada");
    const found = await probe(ctx, networkName(ctx.runId), targets);
    // Serviços sobem em tempos diferentes: espera a lista parar de crescer.
    stable = found.length > 0 && found.length <= best.length ? stable + 1 : 0;
    if (found.length >= best.length) best = found;
    if (stable >= 2 || (targets.length === 1 && best.length === 1)) break;
    if (!best.length && !(await alive())) break;
    await sleep(2_000);
  }
  return best;
}

/** Interfaces antes de APIs, erros por último. */
export function sortEndpoints(list: Endpoint[]): Endpoint[] {
  const rank = (e: Endpoint) => (e.status >= 500 ? 4 : 0) + (e.html ? 0 : 1) + (e.status === 404 ? 1 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

const none = (strategy: EnvironmentInfo["strategy"], status: EnvironmentInfo["status"], reason: string): EnvironmentInfo => ({
  strategy,
  status,
  reason,
  endpoints: [],
});

export async function probeExternal(runId: string, url: string, signal?: AbortSignal): Promise<Environment> {
  const base = url.replace(/\/+$/, "");
  const endpoints = await probe({ runId, signal }, "host", [{ service: "externo", url: base }]);
  return {
    network: "host",
    composeServices: {},
    info: endpoints.length ? { strategy: "external", status: "ready", endpoints } : none("external", "failed", `Nada respondeu em ${base}`),
    stop: async () => {},
  };
}

export async function startEnvironment(ctx: EnvironmentContext): Promise<Environment> {
  const network = networkName(ctx.runId);
  const env: Environment = {
    network,
    composeServices: {},
    info: none("none", "skipped", "Nenhuma forma conhecida de iniciar a aplicação"),
    stop: () => cleanupRun(ctx.runId),
  };
  await dockerOk(["network", "create", "--label", `${LABEL}=${ctx.runId}`, network]);
  const failures: string[] = [];
  const attempts: [boolean, () => Promise<EnvironmentInfo>][] = [
    [Boolean(ctx.profile.composeFile), () => viaCompose(ctx, env)],
    [ctx.profile.dockerfiles.length > 0, () => viaDockerfiles(ctx)],
    [true, () => viaGenerated(ctx)],
  ];
  for (const [applies, attempt] of attempts) {
    if (!applies) continue;
    let info: EnvironmentInfo;
    try {
      info = await attempt();
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      info = none("none", "failed", e instanceof Error ? e.message : String(e));
    }
    if (info.status === "ready") {
      env.info = { ...info, reason: failures.length ? failures.join("\n") : undefined, endpoints: sortEndpoints(info.endpoints) };
      return env;
    }
    if (info.reason) {
      failures.push(info.reason);
      ctx.log(info.reason);
    }
    env.composeServices = {};
    env.info = { ...info, reason: failures.join("\n") || info.reason };
    await removeContainers(ctx.runId);
  }
  return env;
}

async function removeContainers(runId: string): Promise<void> {
  const ids = (await docker(["ps", "-aq", "--filter", `label=${LABEL}=${runId}`])).stdout.split("\n").filter(Boolean);
  if (ids.length) await docker(["rm", "-f", "-v", ...ids]);
}

async function viaCompose(ctx: EnvironmentContext, env: Environment): Promise<EnvironmentInfo> {
  const file = path.join(ctx.root, ctx.profile.composeFile ?? "");
  const dir = path.dirname(file);
  ctx.log(`Preparando o ambiente com ${ctx.profile.composeFile}`);
  const example = path.join(dir, ".env.example");
  const real = path.join(dir, ".env");
  const exists = (p: string) =>
    access(p).then(
      () => true,
      () => false,
    );
  if (!(await exists(real)) && (await exists(example))) await copyFile(example, real);

  const vars = { ...cleanEnv(), ...ctx.config.env };
  const config = async (...extra: string[]) => {
    const r = await exec("docker", ["compose", "-f", file, "--project-directory", dir, "config", "--format", "json", ...extra], {
      cwd: dir,
      env: vars,
      signal: ctx.signal,
    });
    if (r.code !== 0) throw new Error(`O compose do projeto é inválido: ${lastLines(r.stderr, 4)}`);
    return JSON.parse(r.stdout) as unknown;
  };
  // Primeiro sem abrir env_file: assim um caminho malicioso é recusado antes de ser lido.
  try {
    sanitizeCompose(await config("--no-env-resolution"), ctx.root, ctx.runId);
    const safe = sanitizeCompose(await config(), ctx.root, ctx.runId);
    if (safe.removed.length) ctx.log(`Opções ignoradas do compose: ${safe.removed.join(", ")}`);
    const target = path.join(ctx.workDir, "compose.json");
    await writeFile(target, JSON.stringify(safe.document, null, 2));
    const base = ["compose", "-p", `qahub-${ctx.runId}`, "-f", target, "--project-directory", dir];
    const command = ctx.terminal("docker compose up -d --build");
    const up = await exec("docker", [...base, "up", "-d", "--build", "--quiet-pull"], { timeoutMs: 1_200_000, signal: ctx.signal, onLine: command.output });
    command.end(up.code);
    if (up.code !== 0) return none("compose", "failed", `O docker compose não subiu: ${lastLines(up.stderr, 8)}`);

    for (const [name, s] of Object.entries(safe.document.services as Record<string, Record<string, unknown>>)) {
      env.composeServices[name] = {
        image: String(s.image ?? ""),
        env: Object.fromEntries(Object.entries(isObject(s.environment) ? s.environment : {}).map(([k, v]) => [k, String(v ?? "")])),
      };
    }
    const targets = Object.entries(safe.ports).flatMap(([service, list]) =>
      list.filter((p) => ![5432, 3306, 1433, 6379, 27017, 5672, 9092].includes(p)).map((p) => ({ service, url: `http://${service}:${p}` })),
    );
    if (!targets.length) return none("compose", "failed", "O compose não expõe nenhuma porta de aplicação");
    const alive = async () => (await docker(["ps", "-q", "--filter", `label=${LABEL}=${ctx.runId}`])).stdout.trim() !== "";
    const endpoints = await waitForEndpoints(ctx, targets, alive);
    if (!endpoints.length) {
      const logs = await exec("docker", [...base, "logs", "--no-color", "--tail", "15"]);
      return none("compose", "failed", `Os containers subiram, mas nenhuma porta HTTP respondeu: ${lastLines(logs.stdout + logs.stderr, 12)}`);
    }
    return { strategy: "compose", status: "ready", endpoints };
  } catch (e) {
    if (e instanceof UnsafeComposeError) return none("compose", "failed", `Compose recusado por segurança: ${e.message}`);
    throw e;
  }
}

async function runDetached(ctx: EnvironmentContext, name: string, args: string[]): Promise<() => Promise<boolean>> {
  await dockerOk(["run", "-d", "--init", "--network-alias", name, ...args], 120_000, ctx.signal);
  const container = `qahub-${ctx.runId}-${name}`;
  return async () => (await docker(["inspect", "-f", "{{.State.Running}}", container])).stdout.trim() === "true";
}

const logsOf = async (ctx: EnvironmentContext, name: string) => {
  const r = await docker(["logs", "--tail", "20", `qahub-${ctx.runId}-${name}`]);
  return lastLines(r.stdout + r.stderr, 12);
};

async function viaDockerfiles(ctx: EnvironmentContext): Promise<EnvironmentInfo> {
  const endpoints: Endpoint[] = [];
  const failures: string[] = [];
  for (const [i, file] of ctx.profile.dockerfiles.slice(0, 4).entries()) {
    const name = `app${i}`;
    const tag = `qahub-run/${ctx.runId}-${name}`;
    ctx.log(`Construindo a imagem de ${file}`);
    const command = ctx.terminal(`docker build -f ${file} .`);
    const build = await exec(
      "docker",
      ["build", "--progress", "plain", "--label", `${LABEL}=${ctx.runId}`, "-t", tag, "-f", path.join(ctx.root, file), path.join(ctx.root, path.dirname(file))],
      { timeoutMs: 1_200_000, signal: ctx.signal, onLine: command.output },
    );
    command.end(build.code);
    if (build.code !== 0) {
      failures.push(`Falha ao construir ${file}: ${lastLines(build.stderr, 6)}`);
      continue;
    }
    const exposed = await dockerOk(["image", "inspect", "-f", "{{range $p, $_ := .Config.ExposedPorts}}{{$p}} {{end}}", tag]);
    const ports = exposed
      .split(/\s+/)
      .map((p) => Number.parseInt(p, 10))
      .filter((p) => p > 0);
    // Aqui o usuário é o da própria imagem; as demais restrições continuam valendo.
    const args = [
      "--name",
      `qahub-${ctx.runId}-${name}`,
      "--label",
      `${LABEL}=${ctx.runId}`,
      "--network",
      networkName(ctx.runId),
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "2048",
      "--memory",
      "2g",
      ...Object.entries({ ...(await exampleEnv(ctx.root, path.dirname(file))), ...ctx.config.env }).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
      tag,
    ];
    const alive = await runDetached(ctx, name, args);
    const found = await waitForEndpoints(
      ctx,
      (ports.length ? ports : WEB_PORTS).map((p) => ({ service: name, url: `http://${name}:${p}` })),
      alive,
      90_000,
    );
    if (found.length) endpoints.push(...found);
    else failures.push(`A imagem de ${file} não respondeu por HTTP: ${await logsOf(ctx, name)}`);
  }
  return endpoints.length ? { strategy: "dockerfile", status: "ready", endpoints } : none("dockerfile", "failed", failures.join("\n"));
}

function startCandidates(services: Service[], config: ProjectConfig): { service: Service; image: string; command: string[]; display: string }[] {
  return services.flatMap((service) => {
    if (service.ecosystem === "static") {
      return [
        { service, image: "python:3.13-bookworm", command: ["sh", "-c", "python -m http.server 8080 --bind 0.0.0.0"], display: "python -m http.server 8080" },
      ];
    }
    const chain = toolchainFor(service, config);
    if (!chain?.start || (service.kind === "library" && !config.start)) return [];
    return [{ service, image: chain.image, command: shell(chain, chain.start), display: chain.start }];
  });
}

async function viaGenerated(ctx: EnvironmentContext): Promise<EnvironmentInfo> {
  const candidates = startCandidates(ctx.profile.services, ctx.config).slice(0, 4);
  if (!candidates.length) return none("none", "skipped", "Nenhuma forma conhecida de iniciar a aplicação");
  const endpoints: Endpoint[] = [];
  const failures: string[] = [];
  const cache = path.join(ctx.workDir, "home");
  await mkdir(cache, { recursive: true });
  for (const [i, { service, image, command, display }] of candidates.entries()) {
    const name = `app${i}`;
    ctx.log(`Iniciando ${service.name} com o comando detectado`);
    await ensureImage(image, ctx.signal);
    const args = containerArgs({
      runId: ctx.runId,
      name,
      image,
      network: networkName(ctx.runId),
      workdir: path.posix.join("/work", service.path),
      mounts: [
        { host: ctx.root, container: "/work" },
        { host: cache, container: "/home/qahub" },
      ],
      env: {
        ...(await exampleEnv(ctx.root, service.path)),
        HOME: "/home/qahub",
        COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
        HOST: "0.0.0.0",
        HOSTNAME: "0.0.0.0",
        PORT: "3000",
        __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: name,
        ...ctx.config.env,
      },
      command,
    });
    const shown = ctx.terminal(display);
    const alive = await runDetached(ctx, name, args);
    const found = await waitForEndpoints(
      ctx,
      WEB_PORTS.map((p) => ({ service: name, url: `http://${name}:${p}` })),
      alive,
      120_000,
    );
    const logs = await logsOf(ctx, name);
    for (const line of logs.split("\n")) shown.output(line);
    shown.end(found.length ? 0 : 1);
    if (found.length) endpoints.push(...found.map((e) => ({ ...e, service: service.name })));
    else failures.push(`${service.name} não respondeu por HTTP: ${logs}`);
  }
  return endpoints.length ? { strategy: "generated", status: "ready", endpoints } : none("generated", "failed", failures.join("\n"));
}
