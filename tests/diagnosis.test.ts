import { describe, expect, it } from "vitest";
import { diagnose } from "../src/core/diagnosis.ts";
import { compare, consolidate } from "../src/core/findings.ts";
import type { EngineResult, EnvironmentInfo, FindingInput, Layer } from "../src/core/types.ts";

const engine = (id: string, layers: Layer[], status: EngineResult["status"] = "completed", reason?: string, skip?: EngineResult["skip"]): EngineResult => ({
  engine: id,
  title: id,
  layers,
  evaluated: status === "completed" ? layers : [],
  status,
  reason,
  skip,
  durationMs: 1,
  metrics: [],
  artifacts: [],
  notes: [],
});
const ready: EnvironmentInfo = { status: "ready", strategy: "compose", endpoints: [] };
const finding = (extra: Partial<FindingInput> = {}): FindingInput => ({ layer: "sast", severity: "medium", rule: "r", title: "t", ...extra });
const run = (engines: EngineResult[], findings: FindingInput[] = [], environment = ready) =>
  diagnose({ engines, findings: consolidate("e", findings), tests: [], environment, resolved: 0 });

describe("diagnóstico", () => {
  it("nunca apresenta camada não avaliada como aprovada", () => {
    const d = run([engine("a", ["sast"]), engine("b", ["api"], "error", "quebrou")]);
    const api = d.layers.find((l) => l.layer === "api");
    expect(api).toMatchObject({ score: null, state: "not_evaluated", reason: "quebrou" });
    expect(d.verdict).not.toBe("approved");
    expect(d.coverage).toBeLessThan(1);
  });
  it("é inconclusivo quando quase nada rodou", () => {
    expect(run([engine("a", ["architecture"]), engine("b", ["api", "sast", "tests"], "error", "x")]).verdict).toBe("inconclusive");
    expect(run([]).score).toBeNull();
  });
  it("não deixa a média esconder um problema crítico", () => {
    const d = run([engine("a", ["sast", "api", "ui", "tests", "code"])], [finding({ severity: "critical" })]);
    expect(d).toMatchObject({ verdict: "rejected" });
    expect(d.score).toBeLessThan(50);
  });
  it("aprova quando tudo rodou sem problemas", () => {
    expect(run([engine("a", ["sast", "tests"])])).toMatchObject({ verdict: "approved", score: 100, coverage: 1 });
  });
  it("motor que não se aplica não reduz a cobertura", () => {
    expect(run([engine("a", ["sast"]), engine("h", ["infra"], "skipped", "sem Dockerfile", "not_applicable")]).coverage).toBe(1);
  });
  it("rodar um motor só não aprova o projeto", () => {
    const rest = engine("b", ["api", "ui", "tests"], "skipped", "não selecionado", "not_selected");
    expect(run([engine("a", ["sast"]), rest]).verdict).toBe("inconclusive");
  });
  it("API sem especificação é lacuna, não aprovação", () => {
    const d = run([engine("a", ["sast", "ui", "tests"]), engine("b", ["api"], "skipped", "sem OpenAPI", "gap")]);
    expect(d.coverage).toBeLessThan(1);
    expect(d.verdict).toBe("attention");
  });
  it("ambiente que não subiu reduz a cobertura", () => {
    const failed: EnvironmentInfo = { status: "failed", strategy: "compose", endpoints: [] };
    expect(run([engine("a", ["sast"]), engine("b", ["api"], "skipped", "não iniciou", "app_unavailable")], [], failed).coverage).toBe(0.5);
  });
});

describe("comparação entre execuções", () => {
  it("mantém a identidade quando a linha muda e agrupa repetições", () => {
    const [a] = consolidate("e", [finding({ file: "a.js", line: 1 })]);
    const [b] = consolidate("e", [finding({ file: "a.js", line: 90 }), finding({ file: "a.js", line: 95 })]);
    expect(b?.id).toBe(a?.id);
    expect(b?.occurrences).toBe(2);
  });
  it("só conta como resolvido se o motor rodou de novo", () => {
    const before = consolidate("semgrep", [finding()]);
    expect(compare([], before, new Set(["semgrep"])).resolved).toBe(1);
    expect(compare([], before, new Set()).resolved).toBe(0);
    expect(compare(before, before, new Set(["semgrep"])).findings[0]?.state).toBe("persisting");
  });
});
