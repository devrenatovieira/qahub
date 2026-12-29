import {
  type EnvironmentInfo,
  type FunctionalCase,
  type Layer,
  type PageVisit,
  type ProjectProfile,
  type RunEvent,
  SEVERITIES,
  type Severity,
  type Stage,
} from "../../src/core/types.ts";

export type Counts = Record<Severity, number>;
type State = "waiting" | "running" | "done" | "error" | "skipped";

/** Um comando executado, do início ao fim. */
export interface Step {
  id: number;
  text: string;
  since: number;
  until?: number;
  code?: number;
  lines: string[];
  /** Houve mais saída do que o terminal registra, então contar linhas daria um número errado. */
  cut: boolean;
}
export interface Tool {
  id: string;
  label: string;
  /** Nome da ferramenta, para quem quiser saber o que roda por trás. */
  tool: string;
  doing: string;
  group: "app" | "source";
  layers: Layer[];
  state: State;
  since?: number;
  until?: number;
  activity?: string;
  reason?: string;
  counts?: Partial<Record<Layer, Counts>>;
  steps: Step[];
}

/** Na mesma ordem das camadas que cada uma avalia, para as ligações do mapa não se cruzarem. */
const CATALOG: Pick<Tool, "id" | "label" | "tool" | "doing" | "group" | "layers">[] = [
  {
    id: "functional",
    label: "Testa como um analista",
    tool: "Testador do Zire QA HUB",
    doing: "Monta um roteiro, clica nos botões, preenche os formulários e confere cada resultado.",
    group: "app",
    layers: ["ui"],
  },
  {
    id: "browser",
    label: "Usa as telas",
    tool: "Playwright e axe-core",
    doing: "Abre cada página em um navegador real, no computador e no celular.",
    group: "app",
    layers: ["ui", "accessibility"],
  },
  {
    id: "k6",
    label: "Simula muita gente",
    tool: "k6",
    doing: "Simula várias pessoas usando a aplicação ao mesmo tempo.",
    group: "app",
    layers: ["performance"],
  },
  {
    id: "schemathesis",
    label: "Provoca a API",
    tool: "Schemathesis",
    doing: "Envia centenas de requisições, válidas e inválidas, para a API.",
    group: "app",
    layers: ["api"],
  },
  { id: "zap", label: "Procura brechas", tool: "OWASP ZAP", doing: "Navega pela aplicação procurando falhas de segurança.", group: "app", layers: ["dast"] },
  {
    id: "pentest",
    label: "Pentest com IA",
    tool: "ARTEX",
    doing: "Um agente de IA procura e comprova vulnerabilidades na aplicação no ar.",
    group: "app",
    layers: ["dast"],
  },
  {
    id: "database",
    label: "Examina o banco",
    tool: "Consulta ao esquema",
    doing: "Examina a estrutura das tabelas.",
    group: "app",
    layers: ["database"],
  },
  {
    id: "project",
    label: "Roda os testes dele",
    tool: "Comandos do projeto",
    doing: "Instala as dependências e roda os comandos do próprio projeto.",
    group: "source",
    layers: ["code", "tests"],
  },
  {
    id: "semgrep",
    label: "Lê o código",
    tool: "Semgrep",
    doing: "Procura no código padrões que abrem brechas de segurança.",
    group: "source",
    layers: ["sast"],
  },
  {
    id: "gitleaks",
    label: "Caça senhas",
    tool: "Gitleaks",
    doing: "Procura senhas e chaves esquecidas nos arquivos e no histórico.",
    group: "source",
    layers: ["secrets"],
  },
  {
    id: "trivy",
    label: "Confere os pacotes",
    tool: "Trivy",
    doing: "Compara as dependências com a lista pública de vulnerabilidades.",
    group: "source",
    layers: ["dependencies", "infra"],
  },
  { id: "hadolint", label: "Revisa o Docker", tool: "Hadolint", doing: "Revisa as boas práticas dos Dockerfiles.", group: "source", layers: ["infra"] },
  {
    id: "structure",
    label: "Confere a estrutura",
    tool: "Zire QA HUB",
    doing: "Confere se há testes, integração contínua, lockfile e documentação.",
    group: "source",
    layers: ["architecture"],
  },
];

const none = (): Counts => ({ critical: 0, high: 0, medium: 0, low: 0, info: 0 });
export const addCounts = (all: (Counts | undefined)[]): Counts => {
  const sum = none();
  for (const c of all) for (const s of SEVERITIES) sum[s] += c?.[s] ?? 0;
  return sum;
};
export const worst = (counts: Counts): Severity | "clean" => SEVERITIES.find((s) => counts[s] > 0 && s !== "info") ?? "clean";
export const problems = (counts: Counts) => SEVERITIES.reduce((sum, s) => sum + (s === "info" ? 0 : counts[s]), 0);

const LINES = 400;

/** Reconstrói o estado da tela só a partir dos eventos, então recarregar a página não perde nada. */
export function summarize(events: RunEvent[]) {
  const stages = new Map<Stage, number>();
  const tools = new Map<string, Tool>(CATALOG.map((t) => [t.id, { ...t, state: "waiting", steps: [] }]));
  const commands = new Map<number, Step>();
  const setup: Step[] = [];
  const pages: PageVisit[] = [];
  const cases = new Map<number, FunctionalCase>();
  let view: RunEvent["view"];
  let latest: string | undefined;
  let profile: ProjectProfile | undefined;
  let environment: EnvironmentInfo | undefined;

  for (const e of events) {
    const at = Date.parse(e.at);
    if (e.kind === "stage" && e.stage) stages.set(e.stage, at);
    if (e.kind === "page" && e.page) pages.push(e.page);
    if (e.case) cases.set(e.case.id, e.case);
    if (e.view) view = e.view;
    if (e.profile) profile = e.profile;
    if (e.environment) environment = e.environment;
    if (e.kind === "log") latest = e.message;
    if (!e.engine) continue;

    let tool = tools.get(e.engine);
    if (e.kind === "engine") {
      if (!tool) {
        // Relatórios importados não fazem parte do catálogo.
        tool = {
          id: e.engine,
          label: e.message,
          tool: "Importado",
          doing: "Lê os achados de um relatório externo.",
          group: "source",
          layers: e.layers ?? [],
          state: "waiting",
          steps: [],
        };
        tools.set(e.engine, tool);
      }
      if (e.status === "running") {
        tool.state = "running";
        tool.since = at;
      } else {
        tool.state = e.status === "completed" ? "done" : e.status === "error" ? "error" : "skipped";
        tool.until = at;
        tool.counts = e.counts;
        if (tool.state !== "done") tool.reason = e.message;
      }
    } else if (tool && (e.kind === "log" || e.kind === "view")) tool.activity = e.message;
    else if (e.kind === "command" && e.command) {
      const known = commands.get(e.command.id);
      if (known) {
        known.code = e.command.code;
        known.until = at;
      } else {
        const step: Step = { id: e.command.id, text: e.message, since: at, lines: [], cut: false };
        commands.set(step.id, step);
        (tool?.steps ?? setup).push(step);
      }
    } else if (e.kind === "output" && e.command) {
      const step = commands.get(e.command.id);
      if (!step) continue;
      const lines = e.message.split("\n");
      if (/^\[\d+ linhas omitidas\]$/.test(lines[0] ?? "")) step.cut = true;
      step.lines.push(...lines);
      if (step.lines.length > LINES) {
        step.lines.splice(0, step.lines.length - LINES);
        step.cut = true;
      }
    }
  }

  const all = [...tools.values()];
  const live = new Map<Layer, Counts>();
  for (const t of all) for (const [layer, c] of Object.entries(t.counts ?? {}) as [Layer, Counts][]) live.set(layer, addCounts([live.get(layer), c]));
  return {
    stages,
    tools: all,
    setup,
    live,
    totals: addCounts([...live.values()]),
    pages,
    cases: [...cases.values()],
    view,
    latest,
    profile,
    environment,
    finished: all.filter((t) => t.until !== undefined).length,
    busy: new Set(all.flatMap((t) => (t.state === "running" ? t.layers : []))),
  };
}
export type Process = ReturnType<typeof summarize>;

export interface Gauge {
  label: string;
  value: number;
  /** Só existe quando a própria ferramenta informa o total. */
  total?: number;
  unit?: string;
}

const last = (lines: string[], pattern: RegExp) => {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i]?.match(pattern);
    if (m) return m;
  }
};

/** Medidores lidos da saída real do comando. Sem número na saída, não há medidor. */
export function gauges(tool: string, step: Step | undefined): Gauge[] {
  if (!step) return [];
  const { lines } = step;
  if (tool === "k6") {
    const run = last(lines, /running \([^)]+\), (\d+)\/(\d+) VUs, (\d+) complete/);
    const percent = last(lines, /\[\s*(\d+)%\s*\]/);
    return [
      ...(percent ? [{ label: "Teste de carga", value: Number(percent[1]), total: 100, unit: "%" }] : []),
      ...(run
        ? [
            { label: "Pessoas simuladas agora", value: Number(run[1]), total: Number(run[2]) },
            { label: "Visitas completas", value: Number(run[3]) },
          ]
        : []),
    ];
  }
  const install = last(lines, /Progress: resolved (\d+), reused \d+, downloaded \d+, added (\d+)/);
  if (install) {
    const total = Number(last(lines, /^Packages: \+(\d+)/)?.[1] ?? install[1]);
    return [{ label: "Pacotes instalados", value: Number(install[2]), total: total > 1 ? total : undefined }];
  }
  if (tool === "project" && !step.cut) {
    const passed = lines.filter((l) => /^\s*(✓|✔|√|ok \d|PASS\s)/.test(l)).length;
    const failed = lines.filter((l) => /^\s*(✕|✗|✖|×|not ok \d|FAIL\s)/.test(l)).length;
    if (passed + failed)
      return [
        { label: "Passaram", value: passed },
        { label: "Falharam", value: failed },
      ];
  }
  return [];
}
