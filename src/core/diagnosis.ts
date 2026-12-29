import { bySeverity } from "./findings.ts";
import {
  type Diagnosis,
  type EngineResult,
  type EnvironmentInfo,
  type Finding,
  LAYER_LABELS,
  LAYERS,
  type Layer,
  type LayerScore,
  SEVERITIES,
  type Severity,
  type TestResult,
} from "./types.ts";

const PENALTY: Record<Severity, number> = { critical: 45, high: 18, medium: 6, low: 1.5, info: 0 };
/** Muitos problemas pequenos não podem pesar como um grave. */
const PENALTY_CAP: Record<Severity, number> = { critical: 100, high: 70, medium: 40, low: 15, info: 0 };
const WEIGHT: Record<Layer, number> = {
  architecture: 1,
  code: 1,
  tests: 2,
  sast: 2,
  dependencies: 1.5,
  secrets: 2,
  infra: 1,
  database: 1,
  api: 2,
  ui: 1.5,
  accessibility: 1,
  performance: 1.5,
  dast: 1.5,
};
const MIN_COVERAGE = 0.5;

export const countBySeverity = (list: { severity: Severity }[]): Record<Severity, number> => {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of list) counts[f.severity]++;
  return counts;
};

export function layerScore(counts: Record<Severity, number>): number {
  const lost = SEVERITIES.reduce((sum, s) => sum + Math.min(counts[s] * PENALTY[s], PENALTY_CAP[s]), 0);
  return Math.max(0, Math.round(100 - lost));
}

export function diagnose(input: {
  engines: EngineResult[];
  findings: Finding[];
  tests: TestResult[];
  environment: EnvironmentInfo;
  resolved: number;
}): Diagnosis {
  const { engines, findings, environment } = input;
  const layers: LayerScore[] = LAYERS.map((layer) => {
    const related = engines.filter((e) => e.layers.includes(layer));
    const evaluated = related.some((e) => e.status === "completed" && e.evaluated.includes(layer));
    const broken = related.filter((e) => e.status === "error");
    const counts = countBySeverity(findings.filter((f) => f.layer === layer));
    if (!evaluated) {
      const reasons = [...new Set(related.map((e) => e.reason).filter(Boolean))];
      return { layer, score: null, state: "not_evaluated", counts, reason: reasons.join(" ") || "Nenhuma verificação se aplica a este projeto" };
    }
    return {
      layer,
      score: layerScore(counts),
      state: broken.length ? "partial" : "evaluated",
      counts,
      reason: broken.length ? `Não concluiu: ${broken.map((e) => e.title).join(", ")}` : undefined,
    };
  });

  const scored = layers.filter((l): l is LayerScore & { score: number } => l.score !== null);
  // Camada em que nada se aplica não conta contra a cobertura; todo outro motivo para não ter resultado conta.
  const missing = layers.filter(
    (l) =>
      l.score === null && engines.some((e) => e.layers.includes(l.layer) && (e.status === "error" || (e.status === "skipped" && e.skip !== "not_applicable"))),
  );
  const weigh = (list: LayerScore[]) => list.reduce((sum, l) => sum + WEIGHT[l.layer], 0);
  const total = weigh(scored) + weigh(missing);
  const coverage = total ? weigh(scored) / total : 0;
  const counts = countBySeverity(findings);
  let score: number | null = scored.length ? Math.round(scored.reduce((sum, l) => sum + l.score * WEIGHT[l.layer], 0) / weigh(scored)) : null;
  // Uma média boa não pode esconder um problema grave.
  if (score !== null && counts.critical) score = Math.min(score, 49);
  else if (score !== null && counts.high) score = Math.min(score, 79);

  const verdict: Diagnosis["verdict"] = counts.critical
    ? "rejected"
    : score === null || coverage < MIN_COVERAGE
      ? "inconclusive"
      : score < 50
        ? "rejected"
        : counts.high || score < 80 || missing.length
          ? "attention"
          : "approved";

  const failed = input.tests.filter((t) => t.status === "failed").length;
  const summary: string[] = [];
  summary.push(
    counts.critical || counts.high
      ? `Antes de publicar, corrija ${[counts.critical && plural(counts.critical, "problema crítico", "problemas críticos"), counts.high && plural(counts.high, "problema de severidade alta", "problemas de severidade alta")].filter(Boolean).join(" e ")}.`
      : "Nenhum problema crítico ou alto foi encontrado nas camadas avaliadas.",
  );
  const worst = [...scored]
    .sort((a, b) => a.score - b.score)
    .filter((l) => l.score < 80)
    .slice(0, 3);
  if (worst.length) summary.push(`Camadas mais frágeis: ${worst.map((l) => `${LAYER_LABELS[l.layer]} (${l.score})`).join(", ")}.`);
  if (input.tests.length)
    summary.push(
      failed ? `${failed} de ${input.tests.length} testes executados falharam.` : `Os ${input.tests.length} testes executados não apontaram falhas.`,
    );
  if (environment.status === "failed") summary.push("A aplicação não pôde ser iniciada, então as camadas que dependem dela não foram avaliadas.");
  if (missing.length) summary.push(`Sem resultado: ${missing.map((l) => LAYER_LABELS[l.layer]).join(", ")}. Isso não significa que estejam corretas.`);

  return {
    score,
    verdict,
    coverage: Math.round(coverage * 100) / 100,
    layers,
    summary,
    resolved: input.resolved,
    priorities: [...findings]
      .filter((f) => f.severity !== "info" && f.severity !== "low")
      .sort((a, b) => bySeverity(a, b) || WEIGHT[b.layer] - WEIGHT[a.layer])
      .slice(0, 10)
      .map((f) => ({ findingId: f.id, why: priorityReason(f) })),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function priorityReason(f: Finding): string {
  if (f.layer === "secrets") return "Credenciais expostas devem ser trocadas, não só apagadas do código.";
  if (f.layer === "dependencies") return "Há versão corrigida ou alerta público para esta dependência.";
  if (f.layer === "sast" || f.layer === "dast") return "Pode ser explorado por terceiros.";
  if (f.layer === "tests" || f.layer === "code") return "O próprio projeto já aponta esta falha.";
  if (f.layer === "api" || f.layer === "ui") return "Afeta diretamente quem usa o sistema.";
  if (f.layer === "accessibility") return "Impede ou dificulta o uso por parte das pessoas.";
  return "Tem impacto alto em relação ao esforço de correção.";
}
