import { createHash } from "node:crypto";
import { type Finding, type FindingInput, SEVERITIES } from "./types.ts";

/** Identidade estável entre execuções: não usa linha nem texto variável, que mudam sem o problema mudar. */
export function fingerprint(engine: string, f: FindingInput): string {
  const location = f.file ?? (f.url ? f.url.replace(/^https?:\/\/[^/]+/, "") : "");
  return createHash("sha256").update([engine, f.layer, f.rule, location].join("\u0000")).digest("hex").slice(0, 16);
}

export const bySeverity = (a: { severity: Finding["severity"] }, b: { severity: Finding["severity"] }) =>
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);

/** Agrupa repetições do mesmo problema no mesmo lugar, mantendo a maior severidade. */
export function consolidate(engine: string, inputs: FindingInput[]): Finding[] {
  const map = new Map<string, Finding>();
  for (const f of [...inputs].sort(bySeverity)) {
    const id = fingerprint(engine, f);
    const known = map.get(id);
    if (known) known.occurrences++;
    else map.set(id, { ...f, id, engine, occurrences: 1 });
  }
  return [...map.values()];
}

export function compare(current: Finding[], previous: Finding[], enginesRun: Set<string>): { findings: Finding[]; resolved: number } {
  const before = new Set(previous.map((f) => f.id));
  const now = new Set(current.map((f) => f.id));
  return {
    findings: current.map((f) => ({ ...f, state: before.has(f.id) ? "persisting" : "new" })),
    // Só conta como resolvido se o motor que achou o problema rodou de novo.
    resolved: previous.filter((f) => enginesRun.has(f.engine) && !now.has(f.id)).length,
  };
}
