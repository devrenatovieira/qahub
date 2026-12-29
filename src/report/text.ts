import { bySeverity } from "../core/findings.ts";
import { type Finding, LAYER_LABELS, type RunReport, SEVERITY_LABELS, type Severity } from "../core/types.ts";
import { fence, toPrompt } from "./plan.ts";

export const VERDICTS: Record<RunReport["diagnosis"]["verdict"], string> = {
  approved: "Aprovado",
  attention: "Requer atenção",
  rejected: "Reprovado",
  inconclusive: "Inconclusivo",
};
export const locationOf = (f: Finding) => (f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : (f.url ?? ""));
const cell = (s: string) =>
  s
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ")
    .replace(/</g, "&lt;");

export function toMarkdown(r: RunReport): string {
  const d = r.diagnosis;
  const lines = [
    `# Diagnóstico de qualidade: ${r.project}`,
    "",
    `**${VERDICTS[d.verdict]}**, nota ${d.score ?? "indisponível"} de 100, com ${Math.round(d.coverage * 100)}% das camadas aplicáveis avaliadas.`,
    "",
    ...d.summary.map((s) => `- ${s}`),
    "",
    "## Camadas",
    "",
    "| Camada | Nota | Crítico | Alto | Médio | Baixo | Observação |",
    "|---|---:|---:|---:|---:|---:|---|",
    ...d.layers.map(
      (l) =>
        `| ${LAYER_LABELS[l.layer]} | ${l.score ?? "não avaliada"} | ${l.counts.critical} | ${l.counts.high} | ${l.counts.medium} | ${l.counts.low} | ${cell(l.reason ?? "")} |`,
    ),
  ];
  if (d.priorities.length) {
    lines.push("", "## O que corrigir primeiro", "");
    d.priorities.forEach((p, i) => {
      const f = r.findings.find((x) => x.id === p.findingId);
      if (f)
        lines.push(`${i + 1}. **${cell(f.title)}** (${SEVERITY_LABELS[f.severity]}) ${cell(locationOf(f))}. ${f.remediation ? cell(f.remediation) : p.why}`);
    });
  }
  lines.push("", "## Todos os achados", "", "| Severidade | Camada | Problema | Local |", "|---|---|---|---|");
  for (const f of [...r.findings].sort(bySeverity))
    lines.push(`| ${SEVERITY_LABELS[f.severity]} | ${LAYER_LABELS[f.layer]} | ${cell(f.title)} | ${cell(locationOf(f))} |`);
  lines.push("", "## Motores", "");
  for (const e of r.engines)
    lines.push(
      `- **${e.title}**: ${{ completed: "concluído", skipped: "não executado", error: "falhou" }[e.status]}${e.reason ? `. ${cell(e.reason)}` : ""}${e.notes.length ? ` ${cell(e.notes.join(" "))}` : ""}`,
    );
  lines.push(
    "",
    "## Prompt para IA",
    "",
    "Copie o bloco abaixo e envie para a sua IA de programação, com acesso ao projeto. Ele contém trechos do código: confira se pode compartilhá-los.",
    "",
    fence(toPrompt(r)),
  );
  return `${lines.join("\n")}\n`;
}

export const escapeXml = (s: string) =>
  s.replace(/[^\P{Cc}\t\n\r]/gu, "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

export function toJUnit(r: RunReport): string {
  const suites = r.diagnosis.layers
    .filter((l) => l.state !== "not_evaluated")
    .map(({ layer }) => {
      const tests = r.tests.filter((t) => t.layer === layer);
      const findings = r.findings.filter((f) => f.layer === layer && (f.severity === "critical" || f.severity === "high"));
      const cases = [
        ...tests.map(
          (t) =>
            `<testcase classname="${escapeXml(t.suite)}" name="${escapeXml(t.name)}" time="${t.durationMs / 1000}">${t.status === "failed" ? `<failure message="${escapeXml(t.message?.split("\n")[0] ?? "falhou")}">${escapeXml(t.message ?? "")}</failure>` : t.status === "skipped" ? "<skipped/>" : ""}</testcase>`,
        ),
        ...findings.map(
          (f) =>
            `<testcase classname="${escapeXml(f.engine)}" name="${escapeXml(`${f.title} [${f.id}]`)}" time="0"><failure message="${escapeXml(f.title)}">${escapeXml([locationOf(f), f.description, f.remediation].filter(Boolean).join("\n"))}</failure></testcase>`,
        ),
      ];
      if (!cases.length) cases.push(`<testcase classname="qahub" name="Nenhum problema grave" time="0"/>`);
      const failures = tests.filter((t) => t.status === "failed").length + findings.length;
      return `<testsuite name="${escapeXml(LAYER_LABELS[layer])}" tests="${cases.length}" failures="${failures}">${cases.join("\n")}</testsuite>`;
    });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${escapeXml(r.project)}">\n${suites.join("\n")}\n</testsuites>\n`;
}

const LEVEL: Record<Severity, string> = { critical: "error", high: "error", medium: "warning", low: "note", info: "note" };
const SCORE: Record<Severity, string> = { critical: "9.5", high: "8.0", medium: "5.0", low: "2.0", info: "0.0" };

export function toSarif(r: RunReport) {
  const ids = [...new Set(r.findings.map((f) => `${f.engine}/${f.rule}`))];
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "QA Hub",
            version: "0.1.0",
            rules: ids.map((id) => {
              const f = r.findings.find((x) => `${x.engine}/${x.rule}` === id);
              return {
                id,
                shortDescription: { text: f?.title ?? id },
                ...(f?.remediation ? { help: { text: f.remediation } } : {}),
                properties: { "security-severity": SCORE[f?.severity ?? "info"] },
              };
            }),
          },
        },
        results: r.findings.map((f) => ({
          ruleId: `${f.engine}/${f.rule}`,
          ruleIndex: ids.indexOf(`${f.engine}/${f.rule}`),
          level: LEVEL[f.severity],
          message: { text: [f.title, f.description].filter(Boolean).join("\n") },
          partialFingerprints: { "qahub/v1": f.id },
          locations: [{ physicalLocation: { artifactLocation: { uri: f.file ?? f.url ?? "." }, ...(f.line ? { region: { startLine: f.line } } : {}) } }],
        })),
      },
    ],
  };
}
