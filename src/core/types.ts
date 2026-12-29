export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Papéis de usuário do painel. */
export type Role = "admin" | "operador" | "leitor";
/** Usuário sem o hash de senha — seguro para enviar ao painel. */
export interface User {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
}

export const LAYERS = [
  "architecture",
  "code",
  "tests",
  "sast",
  "dependencies",
  "secrets",
  "infra",
  "database",
  "api",
  "ui",
  "accessibility",
  "performance",
  "dast",
] as const;
export type Layer = (typeof LAYERS)[number];

export const LAYER_LABELS: Record<Layer, string> = {
  architecture: "Arquitetura",
  code: "Qualidade do código",
  tests: "Testes do projeto",
  sast: "Segurança do código",
  dependencies: "Dependências",
  secrets: "Segredos expostos",
  infra: "Infraestrutura",
  database: "Banco de dados",
  api: "API",
  ui: "Interface",
  accessibility: "Acessibilidade",
  performance: "Desempenho",
  dast: "Segurança em execução",
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: "Crítico",
  high: "Alto",
  medium: "Médio",
  low: "Baixo",
  info: "Informativo",
};

export interface FindingInput {
  layer: Layer;
  severity: Severity;
  rule: string;
  title: string;
  description?: string;
  remediation?: string;
  evidence?: string;
  file?: string;
  line?: number;
  url?: string;
  references?: string[];
}

export interface Finding extends FindingInput {
  id: string;
  engine: string;
  occurrences: number;
  /** Texto em inglês da ferramenta, quando o exibido foi traduzido. */
  original?: string;
  /** Comparação com a execução anterior do mesmo projeto. */
  state?: "new" | "persisting";
}

export interface TestResult {
  layer: Layer;
  suite: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  message?: string;
}

export interface Metric {
  name: string;
  value: number;
  unit: string;
}

export interface EngineOutput {
  findings: FindingInput[];
  tests?: TestResult[];
  metrics?: Metric[];
  /** Arquivos relativos ao diretório de artefatos da execução. */
  artifacts?: string[];
  /** Camadas de fato avaliadas; o padrão é a lista declarada pelo motor. */
  evaluated?: Layer[];
  /** Limitações que o leitor precisa saber para interpretar o resultado. */
  notes?: string[];
}

/** Só "not_applicable" significa que não havia o que avaliar. */
export type SkipKind = "not_applicable" | "not_selected" | "app_unavailable" | "gap";
export type EngineStatus = "completed" | "skipped" | "error";

export interface EngineResult {
  engine: string;
  title: string;
  layers: Layer[];
  evaluated: Layer[];
  status: EngineStatus;
  skip?: SkipKind;
  reason?: string;
  durationMs: number;
  metrics: Metric[];
  artifacts: string[];
  notes: string[];
}

export type Ecosystem = "node" | "python" | "go" | "java" | "dotnet" | "rust" | "php" | "ruby" | "static";

export interface Service {
  name: string;
  /** Caminho relativo à raiz do projeto; "." para a raiz. */
  path: string;
  ecosystem: Ecosystem;
  frameworks: string[];
  kind: "web" | "api" | "library" | "unknown";
  packageManager?: "npm" | "pnpm" | "yarn" | "bun";
  scripts: Record<string, string>;
  hasLockfile: boolean;
  testFiles: number;
}

export interface ProjectProfile {
  name: string;
  languages: { name: string; files: number; lines: number }[];
  services: Service[];
  databases: string[];
  openapi: string[];
  composeFile?: string;
  dockerfiles: string[];
  ci: string[];
  hasReadme: boolean;
  isGit: boolean;
  totalFiles: number;
}

export interface Endpoint {
  service: string;
  url: string;
  status: number;
  html: boolean;
  openapiUrl?: string;
}

export type EnvironmentStatus = "ready" | "failed" | "skipped";

export interface EnvironmentInfo {
  status: EnvironmentStatus;
  strategy: "external" | "compose" | "dockerfile" | "generated" | "none";
  reason?: string;
  endpoints: Endpoint[];
}

export interface LayerScore {
  layer: Layer;
  score: number | null;
  state: "evaluated" | "partial" | "not_evaluated";
  counts: Record<Severity, number>;
  reason?: string;
}

export interface Diagnosis {
  score: number | null;
  verdict: "approved" | "attention" | "rejected" | "inconclusive";
  coverage: number;
  layers: LayerScore[];
  summary: string[];
  priorities: { findingId: string; why: string }[];
  resolved: number;
}

export interface RunReport {
  schemaVersion: 1;
  runId: string;
  project: string;
  source: string;
  commit?: string;
  startedAt: string;
  finishedAt: string;
  mode: RunMode;
  profile: ProjectProfile;
  environment: EnvironmentInfo;
  engines: EngineResult[];
  findings: Finding[];
  tests: TestResult[];
  diagnosis: Diagnosis;
}

export type RunMode = "static" | "standard" | "deep" | "blackbox";

export const STAGES = ["copy", "understand", "source", "project", "environment", "app", "diagnosis"] as const;
export type Stage = (typeof STAGES)[number];

export interface PageVisit {
  url: string;
  status: number;
  problems: number;
  screenshot: string | null;
  /** Captura com os elementos inacessíveis contornados. */
  marked?: string | null;
  checks?: { exceptions: number; requests: number; accessibility: number; overflowPx: number };
}

/** Campos cujo valor não volta para a tela nem aparece em relatórios. */
export const isSecretField = (name: string) => /senha|pass|token|\bpin\b|secret|segredo|c[oó]digo|chave|\bkey\b|cart[aã]o|\bcvv\b/i.test(name);

/** Dados de acesso já salvos, sem os valores secretos. */
export interface SavedAccess {
  path: string;
  user: string;
  email: string;
  hasPassword: boolean;
  /** Em vez de credenciais informadas, o QA Hub cria um usuário de teste pela tela de cadastro. */
  create: boolean;
  signupPath: string;
  fields: { name: string; value?: string; saved?: boolean }[];
}

/** Um passo do roteiro que o testador automático executa na interface. */
export interface FunctionalCase {
  id: number;
  page: string;
  title: string;
  expected: string;
  /** "attention" é o que só uma pessoa consegue decidir se está certo. */
  status: "planned" | "running" | "passed" | "failed" | "attention" | "skipped";
  detail: string | null;
  screenshot: string | null;
}

/** O que já foi apurado enquanto a análise não termina. */
export interface PartialReport {
  engines: EngineResult[];
  findings: Finding[];
  tests: TestResult[];
}

export interface RunEvent {
  at: string;
  /** "command" e "output" são o terminal; "page" é uma página concluída e "view" o que o navegador faz agora. */
  kind: "stage" | "engine" | "log" | "error" | "command" | "output" | "page" | "view" | "case";
  message: string;
  stage?: Stage;
  engine?: string;
  layers?: Layer[];
  status?: EngineStatus | "running";
  /** Problemas por camada, enviados quando a ferramenta termina. */
  counts?: Partial<Record<Layer, Record<Severity, number>>>;
  /** Sem `code`, o comando começou; com `code`, terminou. */
  command?: { id: number; code?: number; durationMs?: number };
  page?: PageVisit;
  case?: FunctionalCase;
  view?: { url: string; device: "desktop" | "mobile"; action: string };
  /** O que foi reconhecido no projeto e a situação da aplicação, assim que são conhecidos. */
  profile?: ProjectProfile;
  environment?: EnvironmentInfo;
}

export type RunStatus = "queued" | "running" | "completed" | "failed" | "canceled";

export interface RunRow {
  id: string;
  project: string;
  source: string;
  mode: string;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  score: number | null;
  verdict: string | null;
  error: string | null;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  project: boolean;
  folders: { name: string; path: string; project: boolean }[];
}
