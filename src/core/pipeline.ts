import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Engine, EngineContext, EngineOutput } from "../engines/engine.ts";
import { AGENT_ENGINES, ALL_ENGINES, LIVE_ENGINES, STATIC_ENGINES } from "../engines/index.ts";
import { parseSarif } from "../engines/sarif.ts";
import { writeReports } from "../report/index.ts";
import { accessSchema, generateTestUser, secretValues } from "./access.ts";
import { detectProject } from "./detect.ts";
import { countBySeverity, diagnose } from "./diagnosis.ts";
import { cleanupRun, docker, ensureImage, IMAGES, runContainer } from "./docker.ts";
import { type Environment, probeExternal, startEnvironment } from "./environment.ts";
import { compare, consolidate } from "./findings.ts";
import { isGitUrl, runLabel, takeSnapshot } from "./intake.ts";
import { type ProjectConfig, projectConfigSchema, type RunOptions } from "./options.ts";
import type { Store } from "./store.ts";
import { commandText, createTerminal, redactor } from "./terminal.ts";
import { translateFindings } from "./translate.ts";
import type { EngineResult, Finding, Layer, ProjectProfile, RunEvent, RunReport, Stage, TestResult } from "./types.ts";

export const newRunId = () => `${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(4).toString("hex")}`;

const isLocalHost = (host: string) => host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);

export function assertAuthorized(options: RunOptions): void {
  if (options.url && !isLocalHost(new URL(options.url).hostname) && !options.authorized) {
    throw new Error("Os testes enviam carga e entradas inválidas. Para um endereço que não é local, confirme que você tem permissão para testá-lo.");
  }
}

/** Recusa cedo o que falharia depois de minutos de execução. */
export async function validateOptions(options: RunOptions): Promise<RunOptions> {
  // Site em produção: só a URL, sem fonte. Usa o próprio endereço como a aplicação no ar.
  if (options.mode === "blackbox") {
    let target: URL;
    try {
      target = new URL(options.source);
    } catch {
      throw new Error("Informe o endereço do site em produção, por exemplo https://seusite.com");
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("O site em produção precisa de um endereço http:// ou https://");
    options = { ...options, url: options.source };
  }
  assertAuthorized(options);
  if (options.agents.includes("pentest")) {
    if (!options.url) throw new Error("O pentest precisa da aplicação no ar: informe o endereço em “a aplicação já está no ar”.");
    if (!options.authorized) throw new Error("O pentest envia ataques simulados. Confirme que você tem permissão para testar o alvo.");
  }
  const unknown = options.only?.filter((id) => !ALL_ENGINES.some((e) => e.id === id)) ?? [];
  if (unknown.length) throw new Error(`Motor desconhecido: ${unknown.join(", ")}. Disponíveis: ${ALL_ENGINES.map((e) => e.id).join(", ")}`);
  if (options.mode === "blackbox") return options; // não há pasta para validar
  if (isGitUrl(options.source)) return options;
  const source = path.resolve(options.source);
  const info = await stat(source).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Pasta não encontrada: ${source}`);
  return { ...options, source };
}

/** Perfil mínimo para o modo blackbox: não há fonte para analisar, só o site no ar. */
function blackboxProfile(name: string): ProjectProfile {
  return { name, languages: [], services: [], databases: [], openapi: [], dockerfiles: [], ci: [], hasReadme: false, isGit: false, totalFiles: 0 };
}

export async function loadProjectConfig(root: string): Promise<ProjectConfig> {
  const text = await readFile(path.join(root, "qahub.yaml"), "utf8").catch(() => null);
  if (text === null) return projectConfigSchema.parse({});
  const parsed = projectConfigSchema.safeParse(parseYaml(text) ?? {});
  if (!parsed.success) throw new Error(`qahub.yaml inválido:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function ensureImages(log: (m: string) => void, signal?: AbortSignal): Promise<void> {
  if ((await docker(["version"], 15_000).catch(() => ({ code: 1 }))).code !== 0)
    throw new Error("O Docker não está acessível. Inicie o serviço e tente de novo.");
  for (const [image, name] of [
    [IMAGES.browser, "do navegador"],
    [IMAGES.translator, "do tradutor"],
  ] as const) {
    if ((await docker(["image", "inspect", image])).code !== 0) log(`Preparando a imagem ${name} (só na primeira vez)`);
    await ensureImage(image, signal);
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await fn(next);
    }),
  );
}

const countsByLayer = (findings: Finding[], layers: Layer[]): RunEvent["counts"] =>
  Object.fromEntries(layers.map((layer) => [layer, countBySeverity(findings.filter((f) => f.layer === layer))]));

/** Motivo de cancelamento usado quando o painel é encerrado: a execução volta para a fila. */
export const SHUTDOWN = "shutdown";

type LiveFeed = Pick<EngineContext, "container" | "page" | "case" | "view" | "log">;

export interface RunHandlers {
  onEvent?: (event: RunEvent) => void;
  signal?: AbortSignal;
  keepWorkspace?: boolean;
}

export async function executeRun(store: Store, runId: string, options: RunOptions, handlers: RunHandlers = {}): Promise<RunReport> {
  const { signal } = handlers;
  const startedAt = new Date().toISOString();
  const runDir = path.join(store.dir, "runs", runId);
  const workspace = path.join(runDir, "workspace");
  const artifacts = path.join(runDir, "artifacts");
  const accessPath = path.join(runDir, "access.json");
  const emit = (event: Omit<RunEvent, "at">) => {
    const full: RunEvent = { at: new Date().toISOString(), ...event };
    store.addEvent(runId, full);
    handlers.onEvent?.(full);
  };
  const stage = (id: Stage, message: string) => emit({ kind: "stage", stage: id, message });
  const log = (message: string) => emit({ kind: "log", message });

  store.setRunning(runId);
  let env: Environment | undefined;
  try {
    // Restos de uma tentativa interrompida se misturariam com os resultados desta.
    await removeWorkspace(runId, workspace);
    await rm(runDir, { recursive: true, force: true });
    await mkdir(artifacts, { recursive: true });
    await mkdir(path.join(store.dir, "cache"), { recursive: true });

    const blackbox = options.mode === "blackbox";
    const root = path.join(workspace, "src");
    let profile: ProjectProfile;
    let commit: string | undefined;
    if (blackbox) {
      // Site em produção: não há fonte para copiar nem analisar.
      stage("understand", "Preparando o teste do site em produção");
      await mkdir(root, { recursive: true });
      profile = blackboxProfile(runLabel(options.source, options.mode));
    } else {
      stage("copy", "Copiando o projeto");
      const snapshot = await takeSnapshot(options.source, root, options.withEnv, signal);
      commit = snapshot.commit;
      if (snapshot.excludedEnvFiles.length) log(`Fora da análise por conter configuração real: ${snapshot.excludedEnvFiles.join(", ")}`);
      if (snapshot.excludedLinks.length) log(`Links que saem do projeto foram ignorados: ${snapshot.excludedLinks.slice(0, 5).join(", ")}`);
      stage("understand", "Entendendo a arquitetura");
      profile = await detectProject(root, options.source, snapshot.isGit);
    }
    const config = await loadProjectConfig(root);
    // O que foi informado no painel vale mais do que o qahub.yaml.
    let access = store.access.load(options.source) ?? (config.login ? accessSchema.parse(config.login) : undefined);
    let testUserName = "";
    if (access?.create) {
      // Gera credenciais de teste frescas; o runner cria a conta pela tela de cadastro.
      const gen = generateTestUser();
      access = { ...access, user: access.user || gen.user, email: access.email || gen.email, password: gen.password };
      testUserName = gen.name;
      log(`Usuário de teste que será criado no cadastro: ${access.email}`);
    }
    const secrets = secretValues(access);
    if (access) await writeFile(accessPath, JSON.stringify({ ...access, name: testUserName, secrets }), { mode: 0o600 });
    const accessFile = access ? accessPath : null;
    const languages = profile.languages.slice(0, 3).map((l) => l.name);
    emit({
      kind: "log",
      profile,
      message: blackbox
        ? `Site em produção: ${options.source}`
        : `Módulos: ${profile.services.length}. Arquivos: ${profile.totalFiles}. Linguagens: ${languages.join(", ") || "nenhuma linguagem reconhecida"}`,
    });
    await ensureImages(log, signal);

    const engines: EngineResult[] = [];
    const tests: TestResult[] = [];
    let findings: Finding[] = [];
    const ctx: EngineContext = {
      runId,
      root,
      artifacts,
      cache: path.join(store.dir, "cache"),
      profile,
      config,
      accessFile,
      agents: options.agents,
      mode: options.mode,
      signal,
      log,
      page: () => {},
      case: () => {},
      view: () => {},
      container: (spec) => runContainer({ ...spec, runId, signal }),
    };

    const record = (
      engine: Pick<Engine, "id" | "title" | "layers">,
      result: Partial<EngineResult> & Pick<EngineResult, "status">,
      durationMs = 0,
      counts?: RunEvent["counts"],
    ) => {
      engines.push({
        engine: engine.id,
        title: engine.title,
        layers: engine.layers,
        evaluated: [],
        durationMs,
        metrics: [],
        artifacts: [],
        notes: [],
        ...result,
      });
      // Gravado antes do aviso, para que o painel já encontre os detalhes ao recebê-lo.
      store.savePartial(runId, { engines, findings, tests });
      emit({ kind: "engine", engine: engine.id, layers: engine.layers, status: result.status, counts, message: result.reason ?? engine.title });
    };
    let commands = 0;
    const redact = redactor(config, secrets);
    // Roda dentro da leitura do processo: um erro aqui (disco cheio, por exemplo) encerraria o painel inteiro.
    const show = (event: Omit<RunEvent, "at">) => {
      try {
        emit(event);
      } catch {
        // Perder uma linha do acompanhamento é aceitável; o resultado da ferramenta não depende dela.
      }
    };
    const terminal = (engine: string) => createTerminal(engine, show, redact, () => ++commands);
    const liveFeed = (engine: string): LiveFeed => ({
      log: (message) => show({ kind: "log", engine, message }),
      page: (page) => show({ kind: "page", engine, page, message: page.url }),
      case: (item) => show({ kind: "case", engine, case: item, message: item.title }),
      view: (view) => show({ kind: "view", engine, view, message: view.action }),
      container: async (spec) => {
        const command = terminal(engine)(commandText(spec));
        try {
          const r = await runContainer({
            ...spec,
            runId,
            signal,
            onLine: (line) => {
              const handled = spec.onLine?.(line) ?? false;
              if (!handled) command.output(line);
              return handled;
            },
          });
          command.end(r.code);
          return r;
        } catch (e) {
          command.end(-1);
          throw e;
        }
      },
    });
    const selected = (id: string) => !options.only || options.only.includes(id);
    const runEngine = async (
      engine: Pick<Engine, "id" | "title" | "layers">,
      skip: () => string | null,
      run: (live: LiveFeed) => Promise<EngineOutput>,
      gap?: () => boolean,
    ) => {
      if (!selected(engine.id)) return record(engine, { status: "skipped", skip: "not_selected", reason: "Não foi selecionado nesta execução." });
      if (config.disable.includes(engine.id)) return record(engine, { status: "skipped", skip: "not_selected", reason: "Desligado no qahub.yaml." });
      const reason = skip();
      if (reason) return record(engine, { status: "skipped", skip: gap?.() ? "gap" : "not_applicable", reason });
      emit({ kind: "engine", engine: engine.id, layers: engine.layers, status: "running", message: engine.title });
      const start = Date.now();
      try {
        const live = liveFeed(engine.id);
        const out = await run(live);
        if (out.findings.length) live.log(`Organizando e traduzindo os achados: ${out.findings.length}`);
        const found = await translateFindings(consolidate(engine.id, out.findings), { runId, cache: ctx.cache, signal }).catch((e: unknown) => {
          if (signal?.aborted) throw e;
          log(`Textos de ${engine.title} ficaram em inglês: ${e instanceof Error ? e.message : String(e)}`);
          return consolidate(engine.id, out.findings);
        });
        findings.push(...found);
        tests.push(...(out.tests ?? []));
        record(
          engine,
          {
            status: "completed",
            evaluated: out.evaluated ?? engine.layers,
            metrics: out.metrics ?? [],
            artifacts: out.artifacts ?? [],
            notes: out.notes ?? [],
          },
          Date.now() - start,
          countsByLayer(found, out.evaluated ?? engine.layers),
        );
      } catch (e) {
        if (signal?.aborted) throw e;
        record(engine, { status: "error", reason: e instanceof Error ? e.message : String(e) }, Date.now() - start);
      }
    };

    if (!blackbox) {
      stage("source", "Analisando o código");
      // As verificações do projeto instalam pacotes na cópia; as leituras terminam antes para ver só o código dele.
      await mapLimit(
        STATIC_ENGINES.filter((e) => e.id !== "project"),
        3,
        (e) =>
          runEngine(
            e,
            () => e.skip(ctx),
            (live) => e.run({ ...ctx, ...live }),
          ),
      );
    }
    for (const file of options.sarif) {
      const name = path.basename(file);
      await runEngine(
        { id: `sarif:${name}`, title: `Relatório importado (${name})`, layers: ["sast", "dast"] },
        () => null,
        async () => {
          const reports = parseSarif(JSON.parse(await readFile(file, "utf8")));
          const imported = reports.flatMap((r) => r.findings);
          return { findings: imported, evaluated: [...new Set(imported.map((f) => f.layer))], notes: [`Origem: ${reports.map((r) => r.tool).join(", ")}.`] };
        },
      );
    }
    if (!blackbox) {
      stage("project", "Rodando as verificações do projeto");
      for (const e of STATIC_ENGINES.filter((x) => x.id === "project"))
        await runEngine(
          e,
          () => e.skip(ctx),
          (live) => e.run({ ...ctx, ...live }),
        );
    }

    const requestedAgents = AGENT_ENGINES.filter((e) => (options.agents as string[]).includes(e.id));
    const wantsApp = options.mode !== "static" && (requestedAgents.length > 0 || LIVE_ENGINES.some((e) => selected(e.id) && !config.disable.includes(e.id)));
    if (wantsApp) {
      stage("environment", "Preparando o ambiente");
      env = options.url
        ? await probeExternal(runId, options.url, signal)
        : await startEnvironment({ runId, root, workDir: workspace, profile, config, signal, log, terminal: terminal("environment") });
      emit({
        kind: "log",
        environment: env.info,
        message: env.info.status === "ready" ? `Aplicação no ar: ${env.info.endpoints.map((e) => e.url).join(", ")}` : "A aplicação não ficou no ar",
      });
      stage("app", "Testando a aplicação em execução");
    }
    const environment = env?.info ?? { status: "skipped" as const, strategy: "none" as const, reason: "Execução só com análise de código.", endpoints: [] };
    // Uma biblioteca não tem aplicação para iniciar; nos outros casos, não testar é uma lacuna.
    const runnable = Boolean(options.url || profile.composeFile || profile.dockerfiles.length || profile.services.some((x) => x.kind !== "library"));
    for (const e of [...LIVE_ENGINES, ...requestedAgents]) {
      const live = env;
      if (selected(e.id) && !config.disable.includes(e.id) && (environment.status !== "ready" || !live)) {
        const reason = options.mode === "static" ? "Execução só com análise de código." : "A aplicação não foi iniciada.";
        record(e, {
          status: "skipped",
          skip: runnable ? "app_unavailable" : "not_applicable",
          reason: runnable ? reason : "O projeto não tem uma aplicação para iniciar.",
        });
        continue;
      }
      const target = { ...ctx, env: live as Environment };
      await runEngine(
        e,
        () => e.skip(target),
        (live) => e.run({ ...target, ...live }),
        () => e.gap?.(target) ?? false,
      );
    }

    stage("diagnosis", "Montando o diagnóstico");
    const previous = store.previousReport(options.source, runId);
    const completed = new Set(engines.filter((e) => e.status === "completed").map((e) => e.engine));
    const compared = previous ? compare(findings, previous.findings, completed) : { findings, resolved: 0 };
    findings = compared.findings;
    const report: RunReport = {
      schemaVersion: 1,
      runId,
      project: runLabel(options.source, options.mode),
      source: options.source,
      commit,
      startedAt,
      finishedAt: new Date().toISOString(),
      mode: options.mode,
      profile,
      environment,
      engines,
      findings,
      tests,
      diagnosis: diagnose({ engines, findings, tests, environment, resolved: compared.resolved }),
    };
    await writeReports(report, artifacts);
    store.complete(report);
    emit({ kind: "stage", message: "Concluído" });
    return report;
  } catch (e) {
    if (signal?.aborted && signal.reason === SHUTDOWN) {
      store.suspend(runId);
      emit({ kind: "log", message: "O painel foi encerrado. A análise recomeça quando ele voltar." });
      throw e;
    }
    const canceled = signal?.aborted ?? false;
    const message = canceled ? "Execução cancelada" : e instanceof Error ? e.message : String(e);
    store.fail(runId, canceled ? "canceled" : "failed", message);
    emit({ kind: "error", message });
    throw e;
  } finally {
    await cleanupRun(runId).catch(() => {});
    await rm(accessPath, { force: true });
    if (!handlers.keepWorkspace) await removeWorkspace(runId, workspace);
  }
}

/** Containers de compose podem gravar como root; nesse caso só outro container consegue apagar. */
async function removeWorkspace(runId: string, workspace: string): Promise<void> {
  try {
    await rm(workspace, { recursive: true, force: true });
  } catch {
    await docker([
      "run",
      "--rm",
      "--network",
      "none",
      "--label",
      `qahub.run=${runId}`,
      "--mount",
      `type=bind,"src=${workspace}",dst=/w`,
      IMAGES.node,
      "find",
      "/w",
      "-mindepth",
      "1",
      "-delete",
    ]).catch(() => {});
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}
