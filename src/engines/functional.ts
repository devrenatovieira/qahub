import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { IMAGES } from "../core/docker.ts";
import { lastLines } from "../core/exec.ts";
import type { FindingInput, Metric, Severity, TestResult } from "../core/types.ts";
import { type LiveEngine, parseJson, webEndpoint } from "./engine.ts";
import { accessFor, browserTarget, jsonLine, NO_WEB, outputDir, signInNote, viewSchema } from "./live.ts";

const caseSchema = z.object({
  id: z.number(),
  page: z.string(),
  title: z.string(),
  expected: z.string(),
  status: z.enum(["planned", "running", "passed", "failed", "attention", "skipped"]),
  detail: z.string().nullable(),
  screenshot: z
    .string()
    .regex(/^cases\/\d+\.jpg$/)
    .nullable(),
});
const resultSchema = z.object({
  signedIn: z.boolean().nullable(),
  signInProblem: z.string().nullish(),
  cases: z.array(caseSchema.extend({ url: z.string(), type: z.string(), durationMs: z.number(), rule: z.string().nullable() })),
});

const FAILURES: Record<string, { severity: Severity; remediation: string }> = {
  javascript: { severity: "high", remediation: "Trate o erro na função ligada a este elemento e repita a ação." },
  servidor: { severity: "high", remediation: "Veja o erro nos registros do servidor. Uma entrada inesperada deve gerar uma mensagem, não uma falha." },
  destino: { severity: "medium", remediation: "Corrija o destino do link ou restaure a página." },
  coberto: { severity: "medium", remediation: "Revise a posição e o z-index do elemento que está por cima." },
  validacao: { severity: "medium", remediation: "Valide os campos no formulário e também no servidor, mostrando o motivo da recusa." },
};

export function parseFunctional(json: unknown): { findings: FindingInput[]; tests: TestResult[]; metrics: Metric[]; notes: string[]; screens: string[] } {
  const { cases, ...login } = resultSchema.parse(json);
  const count = (s: string) => cases.filter((c) => c.status === s).length;
  // A mesma falha costuma aparecer em vários casos: é um problema só, com a lista de como chegar nele.
  const groups = new Map<string, typeof cases>();
  for (const c of cases) {
    if (!(c.status === "failed" && FAILURES[c.rule ?? ""]) && c.rule !== "sem-reacao") continue;
    const shared = c.rule === "servidor" || c.rule === "javascript";
    const key = shared ? `${c.rule}:${c.page}:${c.detail}` : `${c.rule}:${c.page}:${c.title}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const findings = [...groups].flatMap(([key, group]): FindingInput[] => {
    const [c] = group;
    if (!c) return [];
    const failure = FAILURES[c.rule ?? ""];
    return [
      {
        layer: "ui",
        severity: failure?.severity ?? "low",
        rule: `funcional:${key}`,
        title: failure ? `${c.title}: ${c.detail}` : `${c.title} não causa nenhuma reação visível`,
        description: `Página ${c.page}. Esperado: ${c.expected.charAt(0).toLowerCase()}${c.expected.slice(1)}.`,
        evidence: [...(group.length > 1 ? ["Acontece ao:", ...group.map((x) => `- ${x.title}`)] : []), c.detail].filter(Boolean).join("\n") || undefined,
        url: c.url,
        remediation: failure?.remediation ?? "Confira se a ação está ligada ao botão. Se estiver, mostre um retorno para quem clica.",
      },
    ];
  });
  const notes = [...signInNote(login), "Itens para conferir são os que só uma pessoa consegue dizer se estão certos."];
  if (count("skipped")) notes.push(`${count("skipped")} casos planejados não couberam no limite desta análise. O modo profundo testa mais.`);
  return {
    findings,
    tests: cases
      .filter((c) => c.status !== "skipped")
      .map((c) => ({
        layer: "ui",
        suite: "Teste funcional",
        name: `${c.page}: ${c.title}`,
        status: c.status === "failed" ? "failed" : c.status === "passed" ? "passed" : "skipped",
        durationMs: c.durationMs,
        message: c.detail ?? undefined,
      })),
    metrics: [
      { name: "Casos executados", value: cases.length - count("skipped"), unit: "" },
      { name: "Passaram", value: count("passed"), unit: "" },
      { name: "Falharam", value: count("failed"), unit: "" },
      { name: "Para conferir", value: count("attention"), unit: "" },
    ],
    notes,
    screens: cases.flatMap((c) => c.screenshot ?? []),
  };
}

const crawled = z.object({ pages: z.array(z.object({ url: z.string(), status: z.number() })) });

export const functional: LiveEngine = {
  id: "functional",
  title: "Teste funcional automático",
  layers: ["ui"],
  needs: "app",
  skip: (ctx) => (webEndpoint(ctx) ? null : NO_WEB),
  run: async (ctx) => {
    const out = await outputDir(ctx, "functional");
    const target = webEndpoint(ctx);
    if (!target) throw new Error(NO_WEB);
    const { base, external, env } = browserTarget(ctx, target.url);
    const access = accessFor(ctx);
    const deep = ctx.mode === "deep";
    const budget = deep ? 900_000 : 300_000;
    // As páginas que a navegação já encontrou poupam o tempo de procurá-las de novo.
    const pages = await readFile(path.join(ctx.artifacts, "browser/result.json"), "utf8")
      .then((t) => crawled.parse(JSON.parse(t)).pages.flatMap((p) => (p.status > 0 && p.status < 400 ? [p.url] : [])))
      .catch(() => []);
    const r = await ctx.container({
      name: "functional",
      display: `testador automático em ${base.href}`,
      image: IMAGES.browser,
      network: ctx.env.network,
      memory: "3g",
      timeoutMs: budget + 90_000,
      mounts: [{ host: out, container: "/out" }, ...access.mounts],
      env: {
        HOME: "/tmp",
        ...env,
        PAGES: JSON.stringify(pages),
        MAX_PAGES: String(deep ? ctx.config.maxPages * 3 : ctx.config.maxPages),
        MAX_CASES: deep ? "250" : "80",
        BUDGET_MS: String(budget),
        ISOLATED: String(!external),
        ...access.env,
      },
      command: ["node", "explore.mjs"],
      onLine: (line) => {
        const [, kind, json] = line.match(/^(CASE|VIEW) (.+)$/) ?? [];
        if (!kind || !json) return false;
        const item = kind === "CASE" ? jsonLine.pipe(caseSchema).safeParse(json) : undefined;
        if (item?.success) ctx.case({ ...item.data, screenshot: item.data.screenshot && `functional/${item.data.screenshot}` });
        const view = kind === "VIEW" ? jsonLine.pipe(viewSchema).safeParse(json) : undefined;
        if (view?.success) ctx.view(view.data);
        return true;
      },
    });
    const text = await readFile(path.join(out, "result.json"), "utf8").catch(() => null);
    if (!text) throw new Error(`O testador não concluiu: ${lastLines(r.stderr || r.stdout, 5)}`);
    const { screens, notes, ...rest } = parseFunctional(parseJson(text, "O testador"));
    if (external) notes.push("O endereço informado pode ter dados reais, então todo envio que gravaria algo foi barrado.");
    return { ...rest, notes, artifacts: ["functional/result.json", ...screens.map((s) => `functional/${s}`)] };
  },
};
