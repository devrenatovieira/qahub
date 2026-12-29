import type { Finding } from "../../src/core/types.ts";

export const VERDICTS = { approved: "Aprovado", attention: "Requer atenção", rejected: "Reprovado", inconclusive: "Inconclusivo" } as const;
export const verdictLabel = (v: string | null) => (v && v in VERDICTS ? VERDICTS[v as keyof typeof VERDICTS] : "");
export const STATUS = { queued: "Na fila", running: "Em andamento", completed: "Concluída", failed: "Falhou", canceled: "Cancelada" } as const;
export type ModeInfo = { label: string; desc: string; speed: string; recommended?: boolean };
export const MODES: Record<"static" | "standard" | "deep", ModeInfo> = {
  static: { label: "Só o código", desc: "Lê o código, roda os testes do projeto e não inicia a aplicação.", speed: "a mais rápida" },
  standard: {
    label: "Completa",
    desc: "Também inicia a aplicação e testa interface, API, banco e desempenho. É o suficiente para o dia a dia.",
    speed: "rápida",
    recommended: true,
  },
  deep: {
    label: "Profunda",
    desc: "Inclui ataques simulados (varredura ativa do ZAP) e muito mais casos por endpoint. Use só quando precisar disso: costuma passar de 30 min.",
    speed: "bem mais lenta",
  },
};
export const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
export const duration = (ms: number) => (ms < 1000 ? "menos de 1 s" : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const place = (f: Finding) => (f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : (f.url ?? ""));
