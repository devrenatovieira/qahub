import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { IMAGES } from "../core/docker.ts";
import { lastLines } from "../core/exec.ts";
import type { FindingInput, Layer, Severity } from "../core/types.ts";
import { type EngineContext, type EngineOutput, parseJson, type StaticEngine, truncate } from "./engine.ts";

const SRC = "/src";
const RULES = path.resolve(import.meta.dirname, "../../rules");
const relative = (p: string) => p.replace(/^\/?src\//, "").replace(/^\.\//, "");

/** A saída destas ferramentas é o relatório em JSON; no terminal só atrapalharia. */
const reportOnly = () => true;

export const structure: StaticEngine = {
  id: "structure",
  title: "Estrutura do projeto",
  layers: ["architecture"],
  needs: "source",
  skip: () => null,
  run: async ({ profile, root }) => {
    const findings: FindingInput[] = [];
    const add = (severity: Severity, rule: string, title: string, remediation: string, file?: string) =>
      findings.push({ layer: "architecture", severity, rule, title, remediation, file });
    if (!profile.isGit)
      add("medium", "sem-git", "O projeto não está sob controle de versão", "Inicie um repositório git para ter histórico e revisão de mudanças.");
    if (!profile.hasReadme) add("low", "sem-readme", "Falta um README", "Descreva como instalar, configurar e rodar o projeto.");
    if (!profile.ci.length) add("medium", "sem-ci", "Não há integração contínua", "Rode testes e verificações automaticamente a cada mudança.");
    for (const s of profile.services) {
      if (s.ecosystem === "static") continue;
      const where = s.path === "." ? undefined : s.path;
      const declares = s.ecosystem === "java" || s.ecosystem === "dotnet" ? true : s.hasLockfile;
      if (!declares)
        add(
          "medium",
          "sem-lockfile",
          `${s.name} não trava as versões das dependências`,
          "Versione o lockfile para que todas as instalações sejam iguais.",
          where,
        );
      const isWorkspaceRoot = s.path === "." && profile.services.length > 1;
      if (!s.testFiles && !isWorkspaceRoot)
        add("high", "sem-testes", `${s.name} não tem testes automatizados`, "Comece pelos fluxos que mais causariam prejuízo se quebrassem.", where);
    }
    for (const f of profile.dockerfiles) {
      const dir = path.dirname(f);
      const ignore = await readFile(path.join(root, dir, ".dockerignore"), "utf8").catch(() => null);
      if (ignore === null)
        add("low", "sem-dockerignore", "A imagem Docker pode incluir arquivos indevidos", "Crie um .dockerignore com node_modules, .git e .env.", f);
    }
    return { findings };
  },
};

const semgrepSchema = z.object({
  results: z.array(
    z.object({
      check_id: z.string(),
      path: z.string(),
      start: z.object({ line: z.number() }),
      extra: z.object({
        message: z.string(),
        severity: z.string(),
        lines: z.string().optional(),
        metadata: z
          .looseObject({
            title: z.string().optional(),
            impact: z.string().optional(),
            likelihood: z.string().optional(),
            confidence: z.string().optional(),
            category: z.string().optional(),
            references: z.array(z.string()).optional(),
          })
          .optional(),
      }),
    }),
  ),
  errors: z.array(z.looseObject({ level: z.string().optional() })).default([]),
});

export function parseSemgrep(json: unknown): FindingInput[] {
  return semgrepSchema.parse(json).results.map((r) => {
    const { metadata: m, severity: level } = r.extra;
    let severity: Severity =
      level === "CRITICAL" ? "critical" : level === "ERROR" || level === "HIGH" ? "high" : level === "WARNING" || level === "MEDIUM" ? "medium" : "low";
    // Regras de baixa confiança geram muitos falsos positivos.
    if (m?.confidence === "LOW" && severity === "high") severity = "medium";
    const rule = r.check_id.split(".").at(-1) ?? r.check_id;
    return {
      layer: /^(dockerfile|terraform|yaml)\./.test(r.check_id) ? "infra" : "sast",
      severity,
      rule: r.check_id,
      title: m?.title ?? rule.replaceAll("-", " "),
      description: r.extra.message,
      file: relative(r.path),
      line: r.start.line,
      references: m?.references?.slice(0, 3),
      evidence: r.extra.lines && r.extra.lines !== "requires login" ? truncate(r.extra.lines, 400) : undefined,
    };
  });
}

export const semgrep: StaticEngine = {
  id: "semgrep",
  title: "Semgrep",
  layers: ["sast"],
  needs: "source",
  skip: ({ profile }) => (profile.languages.length ? null : "Não há código-fonte reconhecido."),
  run: async (ctx) => {
    const r = await ctx.container({
      name: "semgrep",
      onLine: reportOnly,
      image: IMAGES.semgrep,
      memory: "3g",
      timeoutMs: 900_000,
      workdir: SRC,
      mounts: [
        { host: ctx.root, container: SRC, readonly: true },
        { host: RULES, container: "/rules", readonly: true },
      ],
      env: { HOME: "/tmp", SEMGREP_SEND_METRICS: "off", SEMGREP_ENABLE_VERSION_CHECK: "0" },
      command: [
        "semgrep",
        "scan",
        "--config",
        "p/default",
        "--config",
        "p/security-audit",
        "--config",
        "p/owasp-top-ten",
        "--config",
        "/rules/qahub.yaml",
        "--metrics=off",
        "--no-git-ignore",
        "--json",
        "--quiet",
        "--jobs",
        "4",
        SRC,
      ],
    });
    if (r.code > 1) throw new Error(`Semgrep falhou: ${lastLines(r.stderr || r.stdout, 5)}`);
    const json = parseJson(r.stdout, "Semgrep");
    const partial = semgrepSchema.parse(json).errors.length;
    return { findings: parseSemgrep(json), notes: partial ? [`${partial} arquivos ou regras não puderam ser analisados por completo.`] : [] };
  },
};

const SEV: Record<string, Severity> = { CRITICAL: "critical", HIGH: "high", MEDIUM: "medium", LOW: "low", UNKNOWN: "info" };
const trivySchema = z.object({
  Results: z
    .array(
      z.object({
        Target: z.string(),
        Class: z.string().optional(),
        Vulnerabilities: z
          .array(
            z.object({
              VulnerabilityID: z.string(),
              PkgName: z.string(),
              InstalledVersion: z.string().default(""),
              FixedVersion: z.string().optional(),
              Severity: z.string(),
              Title: z.string().optional(),
              Description: z.string().optional(),
              PrimaryURL: z.string().optional(),
            }),
          )
          .optional(),
        Misconfigurations: z
          .array(
            z.object({
              ID: z.string(),
              Title: z.string(),
              Description: z.string().optional(),
              Message: z.string().optional(),
              Resolution: z.string().optional(),
              Severity: z.string(),
              Status: z.string().optional(),
              PrimaryURL: z.string().optional(),
              CauseMetadata: z.looseObject({ StartLine: z.number().optional() }).optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

export function parseTrivy(json: unknown): { findings: FindingInput[]; packages: boolean; configs: boolean } {
  const results = trivySchema.parse(json).Results ?? [];
  const findings: FindingInput[] = [];
  for (const r of results) {
    for (const v of r.Vulnerabilities ?? []) {
      findings.push({
        layer: "dependencies",
        severity: SEV[v.Severity] ?? "info",
        rule: `${v.VulnerabilityID}:${v.PkgName}`,
        title: `${v.PkgName} ${v.InstalledVersion}: ${v.Title ?? v.VulnerabilityID}`,
        description: truncate(v.Description ?? "", 700),
        file: r.Target,
        remediation: v.FixedVersion
          ? `Atualize ${v.PkgName} para ${v.FixedVersion}.`
          : "Ainda não há versão corrigida; avalie trocar a dependência ou limitar o uso.",
        references: v.PrimaryURL ? [v.PrimaryURL] : undefined,
      });
    }
    for (const m of r.Misconfigurations ?? []) {
      if (m.Status && m.Status !== "FAIL") continue;
      findings.push({
        layer: "infra",
        severity: SEV[m.Severity] ?? "info",
        rule: m.ID,
        title: m.Title,
        description: m.Message ?? m.Description,
        remediation: m.Resolution,
        file: r.Target,
        line: m.CauseMetadata?.StartLine || undefined,
        references: m.PrimaryURL ? [m.PrimaryURL] : undefined,
      });
    }
  }
  return {
    findings,
    packages: results.some((r) => r.Class === "lang-pkgs" || r.Class === "os-pkgs"),
    configs: results.some((r) => r.Class === "config"),
  };
}

export const trivy: StaticEngine = {
  id: "trivy",
  title: "Trivy",
  layers: ["dependencies", "infra"],
  needs: "source",
  skip: () => null,
  run: async (ctx) => {
    const cache = path.join(ctx.cache, "trivy");
    await mkdir(cache, { recursive: true });
    const r = await ctx.container({
      name: "trivy",
      onLine: reportOnly,
      image: IMAGES.trivy,
      timeoutMs: 900_000,
      mounts: [
        { host: ctx.root, container: SRC, readonly: true },
        { host: cache, container: "/cache" },
      ],
      env: { HOME: "/tmp" },
      // Lista também pacotes sem problema: é o que distingue "tudo certo" de "nada analisado".
      command: ["fs", "--cache-dir", "/cache", "--scanners", "vuln,misconfig", "--list-all-pkgs", "--format", "json", "--quiet", "--timeout", "14m", SRC],
    });
    if (r.code !== 0) throw new Error(`Trivy falhou: ${lastLines(r.stderr, 5)}`);
    const { findings, packages, configs } = parseTrivy(parseJson(r.stdout, "Trivy"));
    const evaluated: Layer[] = [...(packages ? ["dependencies" as const] : []), ...(configs ? ["infra" as const] : [])];
    return { findings, evaluated, notes: packages ? [] : ["Nenhum lockfile reconhecido: as dependências não foram verificadas."] };
  },
};

const gitleaksSchema = z.array(
  z.object({
    RuleID: z.string(),
    Description: z.string(),
    File: z.string(),
    StartLine: z.number(),
    Commit: z.string().default(""),
  }),
);

export function parseGitleaks(json: unknown): FindingInput[] {
  return gitleaksSchema.parse(json).map((l) => ({
    layer: "secrets",
    severity: "critical",
    rule: l.RuleID,
    title: `Possível credencial exposta (${l.RuleID})`,
    description: l.Description,
    file: relative(l.File),
    line: l.StartLine,
    evidence: l.Commit ? `Presente no histórico do git, commit ${l.Commit.slice(0, 10)}` : undefined,
    remediation: "Revogue a credencial no serviço de origem e gere outra. Apagar do código não basta: ela continua no histórico.",
  }));
}

export const gitleaks: StaticEngine = {
  id: "gitleaks",
  title: "Gitleaks",
  layers: ["secrets"],
  needs: "source",
  skip: () => null,
  run: async (ctx) => {
    // Histórico e arquivos atuais são buscas diferentes; um segredo pode estar em só um deles.
    const scan = async (kind: "dir" | "git") => {
      const r = await ctx.container({
        name: `gitleaks-${kind}`,
        onLine: reportOnly,
        image: IMAGES.gitleaks,
        network: "none",
        mounts: [{ host: ctx.root, container: SRC, readonly: true }],
        env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" },
        command: [kind, SRC, "--redact", "--no-banner", "--exit-code", "0", "--report-format", "json", "--report-path", "/dev/stdout", "--log-level", "error"],
      });
      if (r.code !== 0) throw new Error(`Gitleaks falhou: ${lastLines(r.stderr, 5)}`);
      return parseGitleaks(parseJson(r.stdout.trim() || "[]", "Gitleaks"));
    };
    const current = await scan("dir");
    const history = ctx.profile.isGit ? await scan("git") : [];
    const key = (f: FindingInput) => `${f.rule}|${f.file}`;
    const known = new Set(current.map(key));
    return { findings: [...current, ...history.filter((f) => !known.has(key(f)))] };
  },
};

const hadolintSchema = z.array(z.object({ file: z.string(), line: z.number(), code: z.string(), message: z.string(), level: z.string() }));

export function parseHadolint(json: unknown): FindingInput[] {
  const levels: Record<string, Severity> = { error: "medium", warning: "low", info: "info", style: "info" };
  return hadolintSchema.parse(json).map((h) => ({
    layer: "infra",
    severity: levels[h.level] ?? "info",
    rule: h.code,
    title: h.message,
    file: relative(h.file),
    line: h.line,
    references: h.code.startsWith("DL") ? [`https://github.com/hadolint/hadolint/wiki/${h.code}`] : undefined,
  }));
}

export const hadolint: StaticEngine = {
  id: "hadolint",
  title: "Hadolint",
  layers: ["infra"],
  needs: "source",
  skip: ({ profile }) => (profile.dockerfiles.length ? null : "O projeto não tem Dockerfile."),
  run: async (ctx: EngineContext): Promise<EngineOutput> => {
    const r = await ctx.container({
      name: "hadolint",
      onLine: reportOnly,
      image: IMAGES.hadolint,
      network: "none",
      workdir: SRC,
      memory: "512m",
      mounts: [{ host: ctx.root, container: SRC, readonly: true }],
      command: ["hadolint", "--no-fail", "--format", "json", "--", ...ctx.profile.dockerfiles],
    });
    if (r.code !== 0) throw new Error(`Hadolint falhou: ${lastLines(r.stderr, 5)}`);
    return { findings: parseHadolint(parseJson(r.stdout, "Hadolint")) };
  },
};
