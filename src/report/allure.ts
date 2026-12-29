import { createHash, randomUUID } from "node:crypto";
import { LAYER_LABELS, type RunReport, type Severity } from "../core/types.ts";

const SEVERITY: Record<Severity, string> = { critical: "blocker", high: "critical", medium: "normal", low: "minor", info: "trivial" };

/** Resultados no formato do Allure. O historyId estável é o que permite ver a evolução entre execuções. */
export function toAllure(report: RunReport) {
  const start = Date.parse(report.startedAt);
  const base = (key: string, name: string, layer: keyof typeof LAYER_LABELS, suite: string) => ({
    uuid: randomUUID(),
    historyId: createHash("md5").update(`${report.source}|${key}`).digest("hex"),
    name,
    fullName: key,
    stage: "finished",
    start,
    labels: [
      { name: "parentSuite", value: LAYER_LABELS[layer] },
      { name: "suite", value: suite },
      { name: "feature", value: LAYER_LABELS[layer] },
    ],
  });
  const tests = report.tests.map((t) => ({
    ...base(`${t.layer}/${t.suite}/${t.name}`, t.name, t.layer, t.suite),
    stop: start + t.durationMs,
    status: t.status,
    statusDetails: t.message ? { message: t.message } : {},
  }));
  const findings = report.findings
    .filter((f) => f.severity !== "info")
    .map((f) => {
      const b = base(f.id, f.title, f.layer, f.engine);
      return {
        ...b,
        stop: start,
        status: "failed",
        labels: [...b.labels, { name: "severity", value: SEVERITY[f.severity] }],
        statusDetails: { message: [f.file && `${f.file}${f.line ? `:${f.line}` : ""}`, f.url, f.description, f.remediation].filter(Boolean).join("\n") },
      };
    });
  return [...tests, ...findings];
}
