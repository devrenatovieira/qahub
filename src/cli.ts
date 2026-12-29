#!/usr/bin/env node
/*
 * QA Hub — central de qualidade e segurança (roda 100% local).
 * Copyright (c) 2026 Renato Vieira. Licença MIT (ver LICENSE/NOTICE).
 * Autor: Renato Vieira.
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { detectProject } from "./core/detect.ts";
import { docker, IMAGES } from "./core/docker.ts";
import { copyReport, EXPORT_TARGETS, exportRun } from "./core/export.ts";
import { runLabel } from "./core/intake.ts";
import { runOptionsSchema } from "./core/options.ts";
import { executeRun, newRunId, validateOptions } from "./core/pipeline.ts";
import { Store } from "./core/store.ts";
import { LAYER_LABELS, type RunReport, SEVERITIES, SEVERITY_LABELS, type Severity } from "./core/types.ts";
import { locationOf, VERDICTS } from "./report/text.ts";
import { serve } from "./server/index.ts";

const HELP = `QA Hub: diagnóstico completo de projetos de software

Uso:
  qahub analyze <pasta|url-git>   Analisa um projeto
      --mode static|standard|deep   static lê só o código; deep simula ataques (padrão: standard)
      --url <endereço>              Testa uma aplicação que já está no ar
      --authorized                  Confirma que você pode testar um endereço que não é local
      --only <motor,...>            Roda só estes motores
      --agents <id,...>             Liga agentes de IA (ex.: pentest) — precisa de --url e --authorized
      --sarif <arquivo>             Inclui achados de outra ferramenta (pode repetir)
      --with-env                    Inclui os .env reais na análise (cuidado com produção)
      --fail-on <severidade>        Sai com código 1 se houver achado desta severidade ou maior (padrão: high)
      --out <pasta>                 Copia os relatórios para esta pasta
      --keep                        Mantém a cópia do projeto usada na análise
  qahub detect <pasta>            Mostra a arquitetura detectada, sem testar nada
  qahub runs                      Lista as execuções
  qahub export <execução> --to ${EXPORT_TARGETS.join("|")} [--out <pasta>] [--url <endereço>]
  qahub serve [--port 4400] [--host 127.0.0.1]
  qahub doctor                    Confere se a máquina está pronta

Códigos de saída: 0 aprovado, 1 reprovado pelo critério de --fail-on, 2 erro ou resultado inconclusivo`;

const color = (code: number, s: string) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[${code}m${s}\u001b[0m` : s);
const TONE: Record<Severity, number> = { critical: 91, high: 31, medium: 33, low: 36, info: 90 };

function printReport(r: RunReport, artifacts: string): void {
  const d = r.diagnosis;
  console.log(`\n${color(1, `${r.project}: ${VERDICTS[d.verdict]}`)}  nota ${d.score ?? "indisponível"}/100, cobertura ${Math.round(d.coverage * 100)}%\n`);
  for (const l of d.layers) {
    const bar = l.score === null ? color(90, "não avaliada".padEnd(20)) : "█".repeat(Math.round(l.score / 5)).padEnd(20, "░");
    console.log(
      `  ${LAYER_LABELS[l.layer].padEnd(24)}${bar} ${String(l.score ?? "").padStart(3)}  ${color(90, (l.reason ?? "").split("\n")[0]?.slice(0, 90) ?? "")}`,
    );
  }
  console.log("");
  for (const s of d.summary) console.log(`  ${s}`);
  if (d.priorities.length) console.log(`\n${color(1, "O que corrigir primeiro")}`);
  for (const p of d.priorities) {
    const f = r.findings.find((x) => x.id === p.findingId);
    if (f) console.log(`  ${color(TONE[f.severity], SEVERITY_LABELS[f.severity].padEnd(8))} ${f.title}  ${color(90, locationOf(f))}`);
  }
  for (const e of r.engines.filter((x) => x.status === "error")) console.log(`\n${color(33, `${e.title} falhou`)}: ${e.reason}`);
  console.log(`\nRelatório: ${path.join(artifacts, "report.html")}`);
}

async function analyze(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      url: { type: "string" },
      authorized: { type: "boolean" },
      only: { type: "string" },
      agents: { type: "string" },
      sarif: { type: "string", multiple: true },
      "with-env": { type: "boolean" },
      "fail-on": { type: "string", default: "high" },
      out: { type: "string" },
      keep: { type: "boolean" },
    },
  });
  const failOn = z.enum(SEVERITIES).parse(values["fail-on"]);
  const options = await validateOptions(
    runOptionsSchema.parse({
      source: positionals[0] ?? "",
      mode: values.mode,
      url: values.url,
      authorized: values.authorized,
      withEnv: values["with-env"],
      only: values.only?.split(",").map((s) => s.trim()),
      agents: values.agents?.split(",").map((s) => s.trim()),
      sarif: values.sarif?.map((f) => path.resolve(f)),
    }),
  );
  const store = new Store();
  const id = newRunId();
  store.createRun(id, runLabel(options.source, options.mode), options);
  const abort = new AbortController();
  process.once("SIGINT", () => {
    console.error("\nCancelando e limpando os containers...");
    abort.abort();
  });
  process.once("SIGTERM", () => abort.abort());
  try {
    const report = await executeRun(store, id, options, {
      signal: abort.signal,
      keepWorkspace: values.keep,
      onEvent: (e) => {
        if (e.kind === "stage") console.log(color(1, `\n${e.message}`));
        else if (e.kind === "engine")
          console.log(
            `  ${{ running: "…", completed: "✓", skipped: "–", error: "✗" }[e.status ?? "running"]} ${e.engine}${e.status === "error" || e.status === "skipped" ? `: ${e.message.split("\n")[0]}` : ""}`,
          );
        else if (e.kind === "log" || e.kind === "error") console.log(color(90, `    ${e.message}`));
      },
    });
    const artifacts = path.join(store.dir, "runs", id, "artifacts");
    printReport(report, artifacts);
    if (values.out) await copyReport(artifacts, path.resolve(values.out));
    const limit = SEVERITIES.indexOf(failOn);
    if (report.findings.some((f) => SEVERITIES.indexOf(f.severity) <= limit)) return 1;
    return report.diagnosis.verdict === "inconclusive" ? 2 : 0;
  } finally {
    store.close();
  }
}

async function doctor(): Promise<number> {
  let ok = true;
  const check = (pass: boolean, label: string, fix: string) => {
    ok &&= pass;
    console.log(`${pass ? "✓" : "✗"} ${label}${pass ? "" : `. ${fix}`}`);
  };
  check(Number(process.versions.node.split(".")[0]) >= 24, `Node ${process.versions.node}`, "Instale o Node 24 ou mais novo");
  check((await docker(["version"], 15_000)).code === 0, "Docker acessível", "Inicie o Docker e confira se seu usuário está no grupo docker");
  check((await docker(["compose", "version"], 15_000)).code === 0, "Docker Compose", "Instale o plugin docker compose");
  for (const [name, image] of Object.entries(IMAGES)) {
    const present = (await docker(["image", "inspect", image])).code === 0;
    console.log(`${present ? "✓" : "–"} ${name}: ${image}${present ? "" : " (será baixada no primeiro uso)"}`);
  }
  return ok ? 0 : 2;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case "analyze":
      return analyze(args);
    case "detect": {
      const dir = path.resolve(args[0] ?? ".");
      console.log(JSON.stringify(await detectProject(dir, dir, true), null, 2));
      return 0;
    }
    case "runs": {
      const store = new Store();
      for (const r of store.listRuns()) console.log(`${r.id}  ${r.status.padEnd(10)} ${String(r.score ?? "").padStart(3)}  ${r.project}  ${r.createdAt}`);
      store.close();
      return 0;
    }
    case "export": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { to: { type: "string" }, out: { type: "string" }, url: { type: "string" } },
      });
      const target = z.enum(EXPORT_TARGETS).parse(values.to);
      const store = new Store();
      const report = store.getReport(positionals[0] ?? "");
      store.close();
      if (!report) throw new Error("Execução não encontrada ou ainda sem relatório. Veja a lista com: qahub runs");
      const out = path.resolve(values.out ?? `qahub-${target}`);
      console.log(await exportRun(target, { report, artifacts: path.join(store.dir, "runs", report.runId, "artifacts"), out, url: values.url }));
      return 0;
    }
    case "serve": {
      const { values } = parseArgs({ args, options: { port: { type: "string", default: "4400" }, host: { type: "string", default: "127.0.0.1" } } });
      const store = new Store();
      await serve(store, { port: Number(values.port), host: values.host, token: process.env.QAHUB_TOKEN });
      return 0;
    }
    case "doctor":
      return doctor();
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;
    default:
      console.error(`Comando desconhecido: ${command}\n\n${HELP}`);
      return 2;
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof z.ZodError ? z.prettifyError(e) : e instanceof Error ? e.message : e);
  process.exitCode = 2;
}
