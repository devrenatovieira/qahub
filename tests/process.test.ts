import { describe, expect, it } from "vitest";
import { redactor } from "../src/core/terminal.ts";
import type { FunctionalCase, RunEvent } from "../src/core/types.ts";
import { parseFunctional } from "../src/engines/functional.ts";
import { gauges, type Step, summarize } from "../web/src/process.ts";

const at = (s: number) => new Date(1_800_000_000_000 + s * 1000).toISOString();
const step = (lines: string[], cut = false): Step => ({ id: 1, text: "x", since: 0, lines, cut });
const counts = { sast: { critical: 0, high: 2, medium: 0, low: 1, info: 5 } };

describe("mapa do processo", () => {
  it("reconstrói cada ferramenta, seus comandos e as camadas a partir dos eventos", () => {
    const events: RunEvent[] = [
      { at: at(0), kind: "stage", stage: "source", message: "" },
      { at: at(1), kind: "engine", engine: "semgrep", layers: ["sast"], status: "running", message: "Semgrep" },
      { at: at(1), kind: "command", engine: "semgrep", message: "semgrep scan", command: { id: 1 } },
      { at: at(5), kind: "command", engine: "semgrep", message: "", command: { id: 1, code: 0, durationMs: 4000 } },
      { at: at(5), kind: "log", engine: "semgrep", message: "Organizando e traduzindo os achados: 3" },
      { at: at(6), kind: "engine", engine: "zap", layers: ["dast"], status: "skipped", message: "A aplicação não foi iniciada." },
      { at: at(6), kind: "command", engine: "environment", message: "docker compose up", command: { id: 2 } },
    ];
    const during = summarize(events);
    const semgrep = (p = during) => p.tools.find((t) => t.id === "semgrep");
    expect(semgrep()).toMatchObject({ state: "running", activity: "Organizando e traduzindo os achados: 3", steps: [{ text: "semgrep scan", code: 0 }] });
    expect(during.busy).toEqual(new Set(["sast"]));
    expect(during.tools.find((t) => t.id === "zap")).toMatchObject({ state: "skipped", reason: "A aplicação não foi iniciada." });
    expect(during.setup.map((s) => s.text)).toEqual(["docker compose up"]);
    const after = summarize([...events, { at: at(9), kind: "engine", engine: "semgrep", status: "completed", counts, message: "Semgrep" }]);
    expect(semgrep(after)?.state).toBe("done");
    expect(after.totals).toMatchObject({ high: 2, low: 1 });
    expect(after.busy.size).toBe(0);
  });

  it("guarda só a situação mais recente de cada caso do roteiro", () => {
    const item: FunctionalCase = { id: 1, page: "/", title: "a", expected: "b", status: "planned", detail: null, screenshot: null };
    const event = (status: FunctionalCase["status"]): RunEvent => ({ at: at(0), kind: "case", engine: "functional", message: "", case: { ...item, status } });
    expect(summarize([event("planned"), event("running"), event("passed")]).cases).toEqual([{ ...item, status: "passed" }]);
  });

  it("lê os medidores da saída real e não inventa quando faltam dados", () => {
    expect(gauges("project", step(["Packages: +1798", "Progress: resolved 1798, reused 0, downloaded 18, added 18"]))).toEqual([
      { label: "Pacotes instalados", value: 18, total: 1798 },
    ]);
    const k6 = ["running (01.0s), 03/10 VUs, 4 complete and 0 interrupted iterations", "default   [  35% ] 03/10 VUs  01.0s/20.0s"];
    expect(gauges("k6", step(k6)).map((g) => [g.value, g.total])).toEqual([
      [35, 100],
      [3, 10],
      [4, undefined],
    ]);
    const tests = ["✓ soma", "✓ desconto", "✕ total"];
    expect(gauges("project", step(tests)).map((g) => g.value)).toEqual([2, 1]);
    expect(gauges("project", step(tests, true))).toEqual([]);
    expect(gauges("semgrep", step([]))).toEqual([]);
  });
});

describe("testador automático", () => {
  const item = {
    page: "/contato",
    url: "http://localhost/contato",
    expected: "Reage ao clique sem erro",
    type: "button",
    durationMs: 10,
    screenshot: "cases/001.jpg",
  };

  it("transforma falhas em problemas e deixa a dúvida para a pessoa", () => {
    const r = parseFunctional({
      signedIn: false,
      cases: [
        { ...item, id: 1, title: "Clicar em “A”", status: "passed", detail: null, rule: null },
        { ...item, id: 2, title: "Clicar em “B”", status: "failed", detail: "Erro de JavaScript: x", rule: "javascript" },
        { ...item, id: 3, title: "Clicar em “C”", status: "attention", detail: "Nada mudou na tela", rule: "sem-reacao" },
        { ...item, id: 4, title: "Clicar em “D”", status: "attention", detail: "O servidor recusou com 422", rule: null },
        { ...item, id: 5, title: "Clicar em “E”", status: "skipped", detail: "x", rule: null },
      ],
    });
    expect(r.findings.map((f) => f.severity)).toEqual(["high", "low"]);
    expect(r.tests.map((t) => t.status)).toEqual(["passed", "failed", "skipped", "skipped"]);
    expect(r.notes.join(" ")).toMatch(/parte pública.*1 casos/);
  });

  it("conta uma vez a mesma falha vista em casos diferentes", () => {
    const failed = { ...item, status: "failed", detail: "O servidor respondeu 500 em POST /x", rule: "servidor" };
    const { findings } = parseFunctional({
      signedIn: null,
      cases: [
        { ...failed, id: 1, title: "Enviar vazio" },
        { ...failed, id: 2, title: "Enviar inválido" },
        { ...failed, id: 3, title: "Clicar em A", detail: "Outro elemento está na frente", rule: "coberto" },
        { ...failed, id: 4, title: "Clicar em B", detail: "Outro elemento está na frente", rule: "coberto" },
      ],
    });
    expect(findings).toHaveLength(3);
    expect(findings[0]?.evidence).toContain("- Enviar inválido");
  });

  it("não aceita captura fora da pasta do testador", () => {
    const cases = [{ ...item, id: 1, title: "a", status: "passed", detail: null, rule: null, screenshot: "../../segredo.jpg" }];
    expect(() => parseFunctional({ signedIn: null, cases })).toThrow();
  });

  it("diz quando o usuário informado não entrou", () => {
    const r = parseFunctional({ signedIn: false, signInProblem: "A aplicação não aceitou o usuário e a senha", cases: [] });
    expect(r.notes[0]).toBe("Só a parte pública foi testada. A aplicação não aceitou o usuário e a senha.");
  });

  it("oculta a senha do usuário de teste no terminal", () => {
    const redact = redactor({ headers: {}, env: {}, login: { path: "/", user: "ana", password: "senha-de-exemplo" } });
    expect(redact("entrou com senha-de-exemplo")).toBe("entrou com •••");
  });
});
