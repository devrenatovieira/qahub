import type { ContainerSpec } from "../core/docker.ts";
import type { Environment } from "../core/environment.ts";
import type { ExecResult } from "../core/exec.ts";
import type { ProjectConfig } from "../core/options.ts";
import type { EngineOutput, FunctionalCase, Layer, PageVisit, ProjectProfile, RunEvent, RunMode, TestResult } from "../core/types.ts";

export interface EngineContext {
  runId: string;
  /** Cópia isolada do projeto. */
  root: string;
  /** Onde os motores gravam relatórios, capturas de tela e scripts gerados. */
  artifacts: string;
  cache: string;
  profile: ProjectProfile;
  config: ProjectConfig;
  mode: RunMode;
  /** Arquivo com os dados de acesso do teste. Vai montado no container para não aparecer na lista de processos. */
  accessFile: string | null;
  /** Pistas de agente de IA que o usuário marcou (ex.: "pentest"). Vazio = nenhuma. */
  agents: string[];
  signal?: AbortSignal;
  log: (message: string) => void;
  page: (page: PageVisit) => void;
  case: (item: FunctionalCase) => void;
  view: (view: NonNullable<RunEvent["view"]>) => void;
  container: (spec: Omit<ContainerSpec, "runId" | "signal">) => Promise<ExecResult>;
}

export interface LiveContext extends EngineContext {
  env: Environment;
}

interface Base<C> {
  id: string;
  title: string;
  layers: Layer[];
  /** Motivo para não rodar, ou null quando se aplica. */
  skip: (ctx: C) => string | null;
  /** Verdadeiro quando a camada existe no projeto mas não há como testá-la: conta como lacuna. */
  gap?: (ctx: C) => boolean;
  run: (ctx: C) => Promise<EngineOutput>;
}

export type StaticEngine = Base<EngineContext> & { needs: "source" };
export type LiveEngine = Base<LiveContext> & { needs: "app" };
export type Engine = StaticEngine | LiveEngine;

export const webEndpoint = (ctx: LiveContext) => ctx.env.info.endpoints.find((e) => e.html && e.status < 500);
export const apiEndpoint = (ctx: LiveContext) => ctx.env.info.endpoints.find((e) => e.openapiUrl);

export function parseJson(text: string, tool: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${tool} não devolveu um relatório válido`);
  }
}

export const truncate = (s: string, n = 1200) => (s.length > n ? `${s.slice(0, n)}…` : s);

export type { EngineOutput, TestResult };
