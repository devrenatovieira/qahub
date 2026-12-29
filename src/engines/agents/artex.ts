import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { FindingInput, Severity } from "../../core/types.ts";
import type { LiveContext, LiveEngine } from "../engine.ts";
import { outputDir } from "../live.ts";
import { agentClient, agentService, hasError, liveTarget, scopeKind } from "./agent.ts";

/** Estados em que a tarefa do ARTEX ainda está trabalhando. Fora deles, terminou. */
const WORKING = new Set(["created", "pending", "queued", "planning", "running", "active", "paused", "wrapping_up", "wrapup"]);
const SEVERITY: Record<string, Severity> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  moderate: "medium",
  low: "low",
  info: "info",
  informational: "info",
  none: "info",
  unknown: "info",
};

/** Achado do ARTEX. Os campos variam entre versões, então cada um é opcional e lido com folga. */
const findingSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    title: z.string().optional(),
    name: z.string().optional(),
    summary: z.string().optional(),
    severity: z.string().optional(),
    status: z.string().optional(),
    verification: z.string().optional(),
    description: z.string().optional(),
    detail: z.string().optional(),
    remediation: z.string().optional(),
    recommendation: z.string().optional(),
    evidence: z.string().optional(),
    proof: z.string().optional(),
    url: z.string().optional(),
    target: z.string().optional(),
    location: z.string().optional(),
    cwe: z.union([z.string(), z.number()]).optional(),
    cve: z.string().optional(),
    rule: z.string().optional(),
    type: z.string().optional(),
    category: z.string().optional(),
    references: z.array(z.string()).optional(),
  })
  .passthrough();

/** A lista pode vir como array direto ou embrulhada em { findings } / { items } / { data }. */
const findingsEnvelope = z.union([
  z.array(findingSchema),
  z.object({ findings: z.array(findingSchema) }).transform((o) => o.findings),
  z.object({ items: z.array(findingSchema) }).transform((o) => o.items),
  z.object({ data: z.array(findingSchema) }).transform((o) => o.data),
]);

const taskCreated = z.object({ id: z.union([z.string(), z.number()]).transform(String) }).passthrough();
const taskStatus = z
  .object({ status: z.string().optional(), state: z.string().optional(), findings_count: z.number().optional(), progress: z.number().optional() })
  .passthrough();

const first = <T>(...values: (T | undefined | null | "")[]): T | undefined => values.find((v) => v !== undefined && v !== null && v !== "") as T | undefined;

function toFinding(raw: z.infer<typeof findingSchema>, fallbackUrl: string): FindingInput {
  const references = [...(raw.references ?? [])];
  if (raw.cwe) references.push(`CWE-${String(raw.cwe).replace(/^CWE-/i, "")}`);
  if (raw.cve) references.push(String(raw.cve));
  const verification = raw.verification ?? raw.status;
  return {
    layer: "dast",
    severity: SEVERITY[(raw.severity ?? "").toLowerCase()] ?? "medium",
    rule: `artex:${first(raw.rule, raw.type, raw.category, "finding")}`,
    title: first(raw.title, raw.name, raw.summary) ?? "Vulnerabilidade encontrada pelo pentest",
    description: first(raw.description, raw.detail, raw.summary),
    remediation: first(raw.remediation, raw.recommendation),
    evidence: first(raw.evidence, raw.proof),
    url: first(raw.url, raw.target, raw.location, fallbackUrl),
    references: references.length ? [...new Set(references)] : undefined,
    // Só o que o ARTEX comprovou vira achado com severidade; o resto fica rebaixado para conferência.
    ...(verification && !/\b(verified|confirmed|proven)\b/i.test(verification) ? { severity: "info" as Severity } : {}),
  };
}

export const artex: LiveEngine = {
  id: "pentest",
  title: "Pentest (ARTEX)",
  layers: ["dast"],
  needs: "app",
  skip: (ctx) => {
    if (!ctx.agents.includes("pentest")) return "Não foi selecionado nesta execução.";
    const service = agentService("artex");
    if (hasError(service)) return `Pentest não configurado: ${service.error}.`;
    if (!liveTarget(ctx)) return "O pentest precisa da aplicação no ar em um endereço que o ARTEX alcance. Preencha “a aplicação já está no ar”.";
    return null;
  },
  run: async (ctx: LiveContext) => {
    const service = agentService("artex");
    if (hasError(service)) throw new Error(service.error);
    const target = liveTarget(ctx);
    if (!target) throw new Error("Nenhum endereço no ar para o pentest");
    const host = new URL(target).hostname;
    const out = await outputDir(ctx, "artex");
    const client = agentClient(service, ctx.signal);
    const deep = ctx.mode === "deep";
    const timeoutSeconds = deep ? 2400 : 900;

    ctx.log(`Abrindo a tarefa de pentest no ARTEX contra ${target}`);
    const goal =
      `Faça um teste de invasão autorizado da aplicação web em ${target} e relate cada vulnerabilidade encontrada ` +
      "com a requisição e a resposta que a comprovam. Mantenha-se estritamente dentro deste alvo.";
    const created = taskCreated.parse(
      await client.json("POST", "/api/tasks", {
        name: `QA Hub — pentest de ${ctx.profile.name ?? host}`,
        description: `Pentest autorizado iniciado pelo QA Hub contra ${target}.`,
        goal,
        timeout_seconds: timeoutSeconds,
        seed_first_intent: true,
        turbo: true,
        target_gate: true,
      }),
    );
    const taskId = created.id;
    ctx.log(`Tarefa ${taskId} criada. Autorizando o alvo ${host}.`);
    await client
      .json("POST", `/api/tasks/${encodeURIComponent(taskId)}/scope`, { kind: scopeKind(host), value: host, reason: "Alvo autorizado informado no QA Hub." })
      .catch((e: unknown) =>
        ctx.log(`Aviso: não consegui registrar o alvo no escopo (${e instanceof Error ? e.message : String(e)}). O ARTEX pode pedir aprovação.`),
      );

    const deadline = Date.now() + (timeoutSeconds + 180) * 1000;
    let lastStatus = "";
    let lastCount = -1;
    let status = "running";
    while (Date.now() < deadline) {
      if (ctx.signal?.aborted) {
        await client.json("POST", `/api/tasks/${encodeURIComponent(taskId)}/control`, { action: "stop" }).catch(() => {});
        throw new Error("Pentest cancelado");
      }
      await new Promise((r) => setTimeout(r, service.pollMs));
      const info = taskStatus.parse(await client.json("GET", `/api/tasks/${encodeURIComponent(taskId)}`).catch(() => ({})));
      status = (info.status ?? info.state ?? status).toLowerCase();
      if (status !== lastStatus) {
        ctx.log(`ARTEX: ${status}`);
        lastStatus = status;
      }
      if (typeof info.findings_count === "number" && info.findings_count !== lastCount) {
        ctx.log(`ARTEX encontrou ${info.findings_count} ${info.findings_count === 1 ? "achado" : "achados"} até agora`);
        lastCount = info.findings_count;
      }
      if (!WORKING.has(status)) break;
    }
    const timedOut = WORKING.has(status);

    const raw = findingsEnvelope.safeParse(await client.json("GET", `/api/exploration/findings?task=${encodeURIComponent(taskId)}`).catch(() => []));
    const findings = (raw.success ? raw.data : []).map((f) => toFinding(f, target));
    const report = await client.text("GET", `/api/report?task=${encodeURIComponent(taskId)}`, "text/markdown, text/plain;q=0.9, */*;q=0.1").catch(() => "");
    const artifacts: string[] = [];
    if (report.trim()) {
      await writeFile(path.join(out, "artex-report.md"), report);
      artifacts.push("artex/artex-report.md");
    }

    const notes = [
      "Pentest executado por um agente de IA (ARTEX) contra a aplicação no ar, com sua autorização.",
      service.model ? `Modelo: ${service.model}.` : "",
      findings.length ? "Cada achado traz a evidência que o ARTEX usou; confira antes de agir." : "O ARTEX não encontrou vulnerabilidades comprovadas.",
      timedOut ? `O tempo (${Math.round(timeoutSeconds / 60)} min) acabou antes de o ARTEX concluir; o resultado é parcial.` : "",
    ].filter(Boolean);

    return { findings, artifacts, evaluated: ["dast"], notes };
  },
};

/** Lido só em teste, para conferir o mapeamento sem subir um ARTEX. */
export const _internal = { toFinding, findingsEnvelope, WORKING };
