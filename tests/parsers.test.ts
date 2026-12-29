import { describe, expect, it } from "vitest";
import { parseSchemathesis } from "../src/engines/api.ts";
import { parseCrawl, parseK6, parseZap, safeGets } from "../src/engines/live.ts";
import { parseJUnit } from "../src/engines/project-checks.ts";
import { parseSarif } from "../src/engines/sarif.ts";
import { parseGitleaks, parseHadolint, parseSemgrep, parseTrivy } from "../src/engines/static.ts";

describe("leitores de relatório", () => {
  it("JUnit aninhado, com falha, erro e pulado", () => {
    const r = parseJUnit(
      '<testsuites><testsuite name="s"><testcase name="a" time="0.5"/><testcase name="b"><failure message="m">x</failure></testcase><testsuite name="t"><testcase name="c"><skipped/></testcase><testcase name="d"><error message="e"/></testcase></testsuite></testsuite></testsuites>',
      "x",
    );
    expect(r.map((t) => [t.suite, t.name, t.status])).toEqual([
      ["s", "a", "passed"],
      ["s", "b", "failed"],
      ["t", "c", "skipped"],
      ["t", "d", "failed"],
    ]);
    expect(r[0]?.durationMs).toBe(500);
  });
  it("Semgrep rebaixa regras de baixa confiança", () => {
    const base = { check_id: "js.x.sqli", path: "/src/a.js", start: { line: 3 } };
    const out = parseSemgrep({
      results: [
        { ...base, extra: { message: "m", severity: "ERROR", metadata: { confidence: "LOW" } } },
        { ...base, extra: { message: "m", severity: "ERROR" } },
      ],
    });
    expect(out.map((f) => [f.severity, f.file, f.line])).toEqual([
      ["medium", "a.js", 3],
      ["high", "a.js", 3],
    ]);
  });
  it("Trivy distingue nada analisado de nada encontrado", () => {
    expect(parseTrivy({})).toEqual({ findings: [], packages: false, configs: false });
    const out = parseTrivy({
      Results: [
        {
          Target: "package-lock.json",
          Class: "lang-pkgs",
          Vulnerabilities: [{ VulnerabilityID: "CVE-1", PkgName: "lodash", InstalledVersion: "4", FixedVersion: "5", Severity: "HIGH" }],
        },
      ],
    });
    expect(out.packages).toBe(true);
    expect(out.findings[0]).toMatchObject({ severity: "high", remediation: "Atualize lodash para 5." });
  });
  it("Gitleaks nunca carrega o valor do segredo", () => {
    const [f] = parseGitleaks([
      { RuleID: "generic-api-key", Description: "d", File: "/src/a.js", StartLine: 1, Commit: "0123456789abcdef", Secret: "REDACTED", Match: "valor" },
    ]);
    expect(f).toMatchObject({ severity: "critical", file: "a.js" });
    expect(JSON.stringify(f)).not.toContain("valor");
  });
  it("Hadolint, ZAP e k6", () => {
    expect(parseHadolint([{ file: "Dockerfile", line: 1, code: "DL3007", message: "m", level: "warning" }])[0]?.severity).toBe("low");
    const zap = parseZap({
      site: [
        {
          alerts: [
            { pluginid: "1", alert: "CSP", riskcode: "2", confidence: "3", desc: "<p>texto</p>", instances: [{ uri: "http://a/x" }, { uri: "http://a/y" }] },
          ],
        },
      ],
    });
    expect(zap).toHaveLength(1);
    expect(zap[0]).toMatchObject({ severity: "medium", description: "texto" });
    const limits = { p95Ms: 100, errorRate: 0.01 };
    const k6 = (p95: number, rate: number) => ({
      metrics: { http_req_duration: { values: { "p(95)": p95, med: 1 } }, http_reqs: { values: { count: 5, rate: 1 } }, http_req_failed: { values: { rate } } },
    });
    expect(parseK6(k6(50, 0), limits).findings).toEqual([]);
    expect(parseK6(k6(250, 0.2), limits).findings.map((f) => f.severity)).toEqual(["high", "high"]);
    expect(() => parseK6({ metrics: {} }, limits)).toThrow();
  });
  it("Schemathesis associa a falha à reprodução", () => {
    const { findings } = parseSchemathesis(
      {
        complete: true,
        operations: { total: 1, tested: 1 },
        test_cases: { generated: 9 },
        errors: [],
        failures: [{ code: "ST101", title: "Server error", severity: "critical", operations: ["GET /p/{id}"] }],
      },
      '<testsuites><testsuite name="schemathesis"><testcase name="GET /p/{id}"><failure message="ST101">1. Test Case ID: abc\n\n- ST101 Server error\n\nReproduce with:\n\n    curl -X GET http://a/p/0</failure></testcase></testsuite></testsuites>',
    );
    expect(findings[0]).toMatchObject({ severity: "high", title: "Erro interno do servidor: GET /p/{id}" });
    expect(findings[0]?.evidence).toContain("curl -X GET http://a/p/0");
  });
  it("SARIF usa a nota de segurança e separa código de URL", () => {
    const [r] = parseSarif({
      runs: [
        {
          tool: { driver: { name: "Shannon" } },
          results: [
            {
              ruleId: "a",
              level: "warning",
              message: { text: "x" },
              properties: { "security-severity": "9.8" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "src/a.ts" } } }],
            },
            { level: "error", message: { text: "y" }, locations: [{ physicalLocation: { artifactLocation: { uri: "https://a/b" } } }] },
          ],
        },
      ],
    });
    expect(r?.findings.map((f) => [f.layer, f.severity])).toEqual([
      ["sast", "critical"],
      ["dast", "high"],
    ]);
  });
  it("navegador aponta link quebrado e exceção", () => {
    const page = {
      url: "http://a:1/x",
      from: null,
      status: 200,
      title: "",
      error: null,
      exceptions: ["ReferenceError: f"],
      consoleErrors: [],
      failedRequests: [],
      axe: [],
      metrics: {},
      overflowPx: 0,
      screenshot: null,
    };
    const out = parseCrawl({ notVisited: 0, pages: [page, { ...page, url: "http://a:1/y", from: "http://a:1/x", status: 404, exceptions: [] }] });
    expect(out.findings.map((f) => f.severity)).toEqual(["high", "medium"]);
    expect(out.tests.every((t) => t.status === "failed")).toBe(true);
  });
});

describe("escolha de rotas para carga", () => {
  it("usa só GET sem parâmetro obrigatório e respeita o prefixo", () => {
    const spec = {
      openapi: "3.0.0",
      servers: [{ url: "/v1" }],
      paths: {
        "/a": { get: {} },
        "/b/{id}": { get: {} },
        "/c": { post: {} },
        "/d": { get: { parameters: [{ required: true }] } },
        "/e": { get: { parameters: [{ required: false }] } },
      },
    };
    expect(safeGets(spec, "http://x:1")).toEqual(["http://x:1/v1/a", "http://x:1/v1/e"]);
  });
});
