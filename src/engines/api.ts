import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { IMAGES } from "../core/docker.ts";
import { lastLines } from "../core/exec.ts";
import type { FindingInput, Severity } from "../core/types.ts";
import { apiEndpoint, type LiveEngine, parseJson, truncate } from "./engine.ts";
import { parseJUnit } from "./project-checks.ts";

const reportSchema = z.object({
  complete: z.boolean(),
  operations: z.object({ total: z.number(), tested: z.number() }),
  test_cases: z.object({ generated: z.number() }),
  failures: z.array(z.object({ code: z.string(), title: z.string(), severity: z.string(), operations: z.array(z.string()) })),
  errors: z.array(z.unknown()),
});

const TITLES: Record<string, string> = {
  ST101: "Erro interno do servidor",
  ST103: "Código de resposta fora do contrato",
  ST108: "Resposta não segue o esquema documentado",
  ST204: "Método não documentado não é recusado",
};

/** Trecho do JUnit que explica a falha e traz o comando para reproduzi-la. */
function evidenceFor(code: string, message = ""): string | undefined {
  const block = message.split(/\n(?=\d+\. Test Case ID)/).find((b) => b.includes(`- ${code} `));
  return block && truncate(block.replace(/^.*Test Case ID: \w+\s*/s, "").trim(), 1000);
}

export function parseSchemathesis(json: unknown, junit: string) {
  const report = reportSchema.parse(json);
  const tests = parseJUnit(junit, "Contrato da API", "api").map((t) => ({ ...t, suite: "Contrato da API" }));
  const levels: Record<string, Severity> = { critical: "high", high: "medium", medium: "low", low: "info" };
  const findings: FindingInput[] = report.failures.flatMap((f) =>
    f.operations.map(
      (operation): FindingInput => ({
        layer: "api",
        severity: levels[f.severity] ?? "medium",
        rule: `${f.code}:${operation}`,
        title: `${TITLES[f.code] ?? f.title}: ${operation === "Stateful tests" ? "sequências de chamadas" : operation}`,
        evidence: evidenceFor(f.code, tests.find((t) => t.name === operation)?.message),
        references: ["https://schemathesis.readthedocs.io/en/stable/reference/checks/"],
      }),
    ),
  );
  const { total, tested } = report.operations;
  return {
    findings,
    tests,
    metrics: [
      { name: "Operações testadas", value: tested, unit: `de ${total}` },
      { name: "Requisições geradas", value: report.test_cases.generated, unit: "" },
    ],
    notes: [
      ...(report.complete ? [] : ["O tempo acabou antes de todos os casos serem gerados."]),
      ...(report.errors.length ? [`${report.errors.length} erros impediram parte dos testes.`] : []),
    ],
    tested,
  };
}

export const schemathesis: LiveEngine = {
  id: "schemathesis",
  title: "Schemathesis",
  layers: ["api"],
  needs: "app",
  skip: (ctx) => {
    if (apiEndpoint(ctx) || (ctx.profile.openapi.length && ctx.env.info.endpoints.some((e) => !e.html))) return null;
    return "A aplicação não publica uma especificação OpenAPI, necessária para gerar os testes de API.";
  },
  gap: ({ profile }) => profile.services.some((s) => s.kind === "api"),
  run: async (ctx) => {
    const out = path.join(ctx.artifacts, "schemathesis");
    await mkdir(out, { recursive: true });
    const api = apiEndpoint(ctx);
    const base = api?.url ?? ctx.env.info.endpoints.find((e) => !e.html)?.url ?? "";
    const deep = ctx.mode === "deep";
    const r = await ctx.container({
      name: "schemathesis",
      image: IMAGES.schemathesis,
      network: ctx.env.network,
      workdir: "/tmp",
      timeoutMs: deep ? 1_200_000 : 420_000,
      mounts: [
        { host: out, container: "/out" },
        { host: ctx.root, container: "/src", readonly: true },
      ],
      env: { HOME: "/tmp", PYTHONUNBUFFERED: "1" },
      command: [
        "run",
        api?.openapiUrl ?? `/src/${ctx.profile.openapi[0]}`,
        "--origin",
        new URL(base).origin,
        "--report",
        "json,junit",
        "--report-json-path",
        "/out/report.json",
        "--report-junit-path",
        "/out/junit.xml",
        "--max-examples",
        deep ? "100" : "40",
        "--workers",
        "4",
        "--continue-on-failure",
        // Mesmas entradas em toda execução: sem isso a comparação com a anterior não teria sentido.
        "--generation-deterministic",
        "--request-timeout",
        "10",
        ...Object.entries(ctx.config.headers).flatMap(([k, v]) => ["--header", `${k}:${v}`]),
      ],
    });
    const [json, junit] = await Promise.all(["report.json", "junit.xml"].map((f) => readFile(path.join(out, f), "utf8").catch(() => null)));
    if (!json) throw new Error(`Schemathesis falhou: ${lastLines(r.stderr || r.stdout, 6)}`);
    const { tested, ...result } = parseSchemathesis(parseJson(json, "Schemathesis"), junit ?? "");
    if (!tested) throw new Error("Nenhuma operação da API pôde ser testada");
    return { ...result, artifacts: ["schemathesis/report.json", "schemathesis/junit.xml"] };
  },
};
