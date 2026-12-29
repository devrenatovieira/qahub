import { existsSync, readdirSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanEnv, exec } from "../../core/exec.ts";
import type { FindingInput, Severity } from "../../core/types.ts";
import type { LiveContext, LiveEngine } from "../engine.ts";
import { outputDir } from "../live.ts";
import { parseSarif } from "../sarif.ts";

/**
 * Pentest por agentes de IA via SYSTEM-TESTE (o wrapper `syt`), que orquestra:
 *   - Shannon  — white-box, lê a fonte e explora o alvo no ar;
 *   - Decepticon — black-box, red team só contra o alvo no ar.
 * O `syt` é CLI + Docker (não é um serviço HTTP como o ARTEX), então aqui ele é
 * chamado por subprocesso. A chave do modelo (NVIDIA NIM) e a stack do Decepticon
 * ficam no próprio SYSTEM-TESTE; o QA Hub só aponta QAHUB_SYT_HOME para a raiz dele.
 */

const SEVERITY: Record<string, Severity> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  moderate: "medium",
  low: "low",
  info: "info",
  informational: "info",
};

interface SytPaths {
  home: string;
  orchestrator: string;
  envFile: string;
}

/** Lê e valida QAHUB_SYT_HOME (raiz do SYSTEM-TESTE). Devolve { error } quando falta algo. */
function sytPaths(): SytPaths | { error: string } {
  const home = process.env.QAHUB_SYT_HOME?.trim();
  if (!home) return { error: "defina QAHUB_SYT_HOME apontando para a raiz do SYSTEM-TESTE (Shannon + Decepticon + orchestrator)" };
  const orchestrator = path.join(home, "orchestrator");
  const envFile = process.env.QAHUB_SYT_ENV_FILE?.trim() || path.join(home, ".env.shared");
  if (!existsSync(path.join(orchestrator, "pyproject.toml"))) return { error: `não encontrei o orchestrator em ${orchestrator}` };
  if (!existsSync(envFile)) return { error: `não encontrei o .env.shared em ${envFile} (sem ele não há chave do modelo)` };
  return { home, orchestrator, envFile };
}

/** Há código-fonte no run? No modo black-box o QA Hub cria `ctx.root` vazio (só o site no ar). */
function hasSource(ctx: LiveContext): boolean {
  try {
    return existsSync(ctx.root) && readdirSync(ctx.root).length > 0;
  } catch {
    return false;
  }
}

/** Endereço no ar que o pentest vai atacar: o primeiro endpoint saudável do ambiente. */
function targetUrl(ctx: LiveContext): string | null {
  const eps = ctx.env.info.endpoints;
  return eps.find((e) => e.status < 500)?.url ?? eps[0]?.url ?? null;
}

/**
 * Os worker do Shannon e a stack do Decepticon rodam em containers; um alvo
 * local do host (localhost/127.0.0.1) só é alcançável por eles como
 * `host.docker.internal`. O QA Hub enxerga o host, então reescrevemos aqui.
 */
function containerReachable(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "0.0.0.0") {
      u.hostname = "host.docker.internal";
      return u.toString();
    }
  } catch {
    // mantém a url como está se não parsear
  }
  return url;
}

/** Target spec mínimo do `syt`. A autorização vem da pista `pentest` marcada no QA Hub. */
function targetSpec(name: string, url: string, root: string, host: string, agent: "shannon" | "decepticon"): string {
  const whiteBox = agent === "shannon";
  return [
    `name: ${name}`,
    `target_url: ${url}`,
    `repo_path: ${JSON.stringify(root)}`,
    "authorized: true",
    "scope:",
    "  in_scope:",
    `    - ${host}`,
    "shannon:",
    `  enabled: ${whiteBox}`,
    "decepticon:",
    `  enabled: ${!whiteBox}`,
    "",
  ].join("\n");
}

/** Roda `syt run ... --only <agent>` e devolve o diretório do run (lido do marcador RUN_DIR=). */
async function runSyt(
  ctx: LiveContext,
  paths: SytPaths,
  agent: "shannon" | "decepticon",
  timeoutMs: number,
): Promise<{ runDir: string | null; timedOut: boolean; code: number }> {
  const seen = targetUrl(ctx);
  if (!seen) throw new Error("nenhum endereço no ar para o pentest");
  const url = containerReachable(seen);
  const host = new URL(url).host;
  const out = await outputDir(ctx, agent);
  const specPath = path.join(out, "target.yaml");
  await writeFile(specPath, targetSpec(ctx.profile.name ?? host, url, ctx.root, host, agent));

  ctx.log(`Iniciando pentest ${agent === "shannon" ? "white-box (Shannon)" : "black-box (Decepticon)"} contra ${url}`);
  const res = await exec(
    "uv",
    ["run", "--project", paths.orchestrator, "syt", "run", specPath, "--only", agent, "-y", "--env-file", paths.envFile, "--runs-dir", out],
    {
      cwd: paths.home,
      env: { ...cleanEnv(), QAHUB_SYT_HOME: paths.home },
      timeoutMs,
      signal: ctx.signal,
      onLine: (line) => {
        const t = line.trim();
        if (t) ctx.log(t.length > 200 ? `${t.slice(0, 200)}…` : t);
      },
    },
  );
  const match = res.stdout.match(/^RUN_DIR=(.+)$/m);
  return { runDir: match?.[1]?.trim() ?? null, timedOut: res.timedOut, code: res.code };
}

/** Converte o SARIF de um run (se existir e tiver resultados) em achados do QA Hub. */
async function findingsFromSarif(file: string): Promise<FindingInput[]> {
  if (!existsSync(file)) return [];
  try {
    const parsed = parseSarif(JSON.parse(await readFile(file, "utf8")));
    return parsed.flatMap((run) => run.findings);
  } catch {
    return [];
  }
}

/**
 * Recupera achados das evidências por-agente do Shannon quando o SARIF final sai
 * vazio (o agente de reconciliação do Shannon falha com modelos fracos, mas as
 * evidências de exploração sobrevivem). Lê blocos `### <ID>: <título>` + Severity.
 */
async function findingsFromEvidence(evidenceDir: string, url: string): Promise<FindingInput[]> {
  if (!existsSync(evidenceDir)) return [];
  const out: FindingInput[] = [];
  const files = (await readdir(evidenceDir)).filter((f) => f.endsWith("_exploitation_evidence.md"));
  for (const name of files) {
    const text = await readFile(path.join(evidenceDir, name), "utf8");
    for (const block of text.split(/^###\s+/m).slice(1)) {
      const title = (block.split(/\r?\n/)[0] ?? "").trim();
      const sev = block.match(/severity[:*\s]+\**\s*(critical|high|medium|moderate|low|info|informational)\b/i)?.[1];
      const impact = block.match(/impact[:*\s]+\**\s*(.+)/i)?.[1];
      out.push({
        layer: "dast",
        severity: sev ? (SEVERITY[sev.toLowerCase()] ?? "medium") : "medium",
        rule: `shannon:${(title.split(":")[0] || "finding").trim()}`,
        title: title.length > 200 ? `${title.slice(0, 200)}…` : title,
        description: impact ? impact.trim().slice(0, 1000) : undefined,
        evidence: `Evidência completa em shannon/${path.basename(path.dirname(evidenceDir))}/shannon-evidence/${name}`,
        url,
      });
    }
  }
  return out;
}

/** Artefatos relativos à pasta de artefatos da execução do QA Hub. */
function relArtifacts(ctx: LiveContext, runDir: string, names: string[]): string[] {
  return names.filter((n) => existsSync(path.join(runDir, n))).map((n) => path.relative(ctx.artifacts, path.join(runDir, n)));
}

export const shannon: LiveEngine = {
  // Ocupa o slot "pentest" do QA Hub: é o pentest padrão (no lugar do ARTEX, que
  // era um teste não finalizado). A pista "pentest" da UI já aponta para cá.
  id: "pentest",
  title: "Pentest white-box (Shannon)",
  layers: ["dast", "sast"],
  needs: "app",
  skip: (ctx) => {
    if (!ctx.agents.includes("pentest")) return "Não foi selecionado nesta execução.";
    // White-box: sem código-fonte (ex.: modo black-box) não há o que o Shannon leia.
    if (!hasSource(ctx)) return "Sem código-fonte neste run: o Shannon é white-box. Use o pentest black-box (Decepticon).";
    const paths = sytPaths();
    if ("error" in paths) return `Pentest (Shannon) não configurado: ${paths.error}.`;
    if (!targetUrl(ctx)) return "O pentest precisa da aplicação no ar em um endereço alcançável.";
    return null;
  },
  run: async (ctx: LiveContext) => {
    const paths = sytPaths();
    if ("error" in paths) throw new Error(paths.error);
    const deep = ctx.mode === "deep";
    const timeoutMs = Number(process.env.QAHUB_SHANNON_TIMEOUT_MS) || (deep ? 10_800_000 : 5_400_000); // 3 h / 1,5 h
    const { runDir, timedOut, code } = await runSyt(ctx, paths, "shannon", timeoutMs);

    if (!runDir) {
      const notes = [
        timedOut
          ? `O tempo (${Math.round(timeoutMs / 60_000)} min) acabou antes de o Shannon concluir; nada foi consolidado.`
          : `O Shannon terminou sem produzir um relatório (código ${code}).`,
      ];
      return { findings: [], artifacts: [], evaluated: ["dast", "sast"], notes };
    }

    const url = targetUrl(ctx) ?? ctx.env.info.endpoints[0]?.url ?? "";
    let findings = await findingsFromSarif(path.join(runDir, "shannon-white-box-findings.sarif"));
    const reconciliationFailed = findings.length === 0;
    if (reconciliationFailed) {
      findings = await findingsFromEvidence(path.join(runDir, "shannon-evidence"), url);
    }

    const artifacts = relArtifacts(ctx, runDir, [
      "combined-report.md",
      "shannon-white-box-report.md",
      "shannon-white-box-report.pdf",
      "shannon-white-box-findings.sarif",
    ]);

    const notes = [
      "Pentest white-box executado pelo Shannon: lê o código-fonte e confirma cada vulnerabilidade explorando o alvo no ar, com sua autorização.",
      findings.length ? "Cada achado traz a evidência usada; confira antes de agir." : "O Shannon não consolidou vulnerabilidades neste run.",
      reconciliationFailed && findings.length
        ? "O relatório final do Shannon falhou na reconciliação (limite do modelo); os achados acima vêm das evidências por-agente, não do SARIF."
        : "",
      timedOut ? `O tempo (${Math.round(timeoutMs / 60_000)} min) acabou antes do fim; o resultado é parcial.` : "",
    ].filter(Boolean);

    return { findings, artifacts, evaluated: ["dast", "sast"], notes };
  },
};

export const decepticon: LiveEngine = {
  id: "decepticon",
  title: "Pentest black-box (Decepticon)",
  layers: ["dast"],
  needs: "app",
  skip: (ctx) => {
    if (!ctx.agents.includes("decepticon")) return "Não foi selecionado nesta execução.";
    // Desligado por padrão: a orquestração multi-agente do Decepticon exige um
    // modelo forte; nos modelos disponíveis ele não produz achados. Ligue com
    // QAHUB_DECEPTICON_ENABLE=1 quando houver um modelo capaz configurado.
    if (process.env.QAHUB_DECEPTICON_ENABLE !== "1") return "Desligado por padrão (requer modelo capaz; ligue com QAHUB_DECEPTICON_ENABLE=1).";
    const paths = sytPaths();
    if ("error" in paths) return `Pentest (Decepticon) não configurado: ${paths.error}.`;
    if (!targetUrl(ctx)) return "O pentest precisa da aplicação no ar em um endereço alcançável.";
    return null;
  },
  run: async (ctx: LiveContext) => {
    const paths = sytPaths();
    if ("error" in paths) throw new Error(paths.error);
    const deep = ctx.mode === "deep";
    const timeoutMs = Number(process.env.QAHUB_DECEPTICON_TIMEOUT_MS) || (deep ? 14_400_000 : 3_600_000); // 4 h / 1 h
    const { runDir, timedOut, code } = await runSyt(ctx, paths, "decepticon", timeoutMs);

    if (!runDir) {
      return {
        findings: [],
        artifacts: [],
        evaluated: ["dast"],
        notes: [timedOut ? `O tempo acabou antes de o Decepticon concluir (código ${code}).` : `O Decepticon terminou sem relatório (código ${code}).`],
      };
    }

    const findings = await findingsFromSarif(path.join(runDir, "decepticon-black-box-findings.sarif"));
    const artifacts = relArtifacts(ctx, runDir, ["combined-report.md", "decepticon-black-box-findings.sarif", "decepticon-black-box-findings.json"]);
    const notes = [
      "Pentest black-box executado pelo Decepticon: red team autônomo só contra o alvo no ar, sem acesso ao código.",
      findings.length ? "Cada achado traz a evidência do ataque; confira antes de agir." : "O Decepticon não comprovou vulnerabilidades neste run.",
      timedOut ? "O tempo acabou antes do fim; o resultado é parcial." : "",
    ].filter(Boolean);

    return { findings, artifacts, evaluated: ["dast"], notes };
  },
};

/** Exposto só para teste do mapeamento sem subir o syt. */
export const _internal = { findingsFromEvidence, targetSpec, sytPaths };
