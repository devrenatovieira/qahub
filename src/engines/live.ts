import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { docker, IMAGES } from "../core/docker.ts";
import { lastLines } from "../core/exec.ts";
import type { FindingInput, Metric, Severity } from "../core/types.ts";
import { apiEndpoint, type LiveContext, type LiveEngine, parseJson, type TestResult, truncate, webEndpoint } from "./engine.ts";

export const NO_WEB = "A aplicação não tem página web acessível.";
const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};
/** Endereço e túneis para o navegador enxergar a aplicação isolada como se estivesse em localhost. */
export function browserTarget(ctx: LiveContext, url: string): { base: URL; external: boolean; env: Record<string, string> } {
  const external = ctx.env.info.strategy === "external";
  const base = new URL(url);
  const tunnels = new Map<number, string>([[Number(base.port || 80), base.hostname]]);
  for (const e of ctx.env.info.endpoints) {
    const u = new URL(e.url);
    if (!tunnels.has(Number(u.port || 80))) tunnels.set(Number(u.port || 80), u.hostname);
  }
  if (!external) base.hostname = "localhost";
  return {
    base,
    external,
    env: {
      BASE_URL: base.href,
      TUNNELS: JSON.stringify(external ? [] : [...tunnels].map(([port, host]) => ({ host, port }))),
      HEADERS: JSON.stringify(ctx.config.headers),
    },
  };
}
/** Entrega os dados de acesso ao navegador por arquivo, que não aparece na lista de processos da máquina. */
export const accessFor = ({ accessFile }: LiveContext) => ({
  mounts: accessFile ? [{ host: accessFile, container: "/access.json", readonly: true }] : [],
  env: (accessFile ? { ACCESS_FILE: "/access.json" } : {}) as Record<string, string>,
});
export const signInNote = (r: { signedIn?: boolean | null; signInProblem?: string | null }): string[] =>
  r.signedIn
    ? ["Testado com o usuário informado."]
    : r.signedIn === false
      ? [`Só a parte pública foi testada. ${r.signInProblem ?? "Não foi possível entrar"}.`]
      : [];

export async function outputDir(ctx: LiveContext, id: string): Promise<string> {
  const dir = path.join(ctx.artifacts, id);
  await mkdir(dir, { recursive: true });
  return dir;
}

/* ---------- Navegador: Playwright + axe-core ---------- */

const pageSchema = z.object({
  url: z.string(),
  status: z.number(),
  problems: z.number(),
  screenshot: z.string().nullable(),
  marked: z.string().nullable(),
  checks: z.object({ exceptions: z.number(), requests: z.number(), accessibility: z.number(), overflowPx: z.number() }),
});
/** Uma linha cortada ou malformada é ignorada: serve só para o acompanhamento. */
export const jsonLine = z.string().transform((text, ctx): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    ctx.addIssue({ code: "custom", message: "JSON inválido" });
    return z.NEVER;
  }
});
export const viewSchema = z.object({ url: z.string(), device: z.enum(["desktop", "mobile"]), action: z.string() });
const crawlSchema = z.object({
  notVisited: z.number(),
  signedIn: z.boolean().nullish(),
  signInProblem: z.string().nullish(),
  pages: z.array(
    z.object({
      url: z.string(),
      from: z.string().nullable(),
      status: z.number(),
      title: z.string(),
      error: z.string().nullable(),
      exceptions: z.array(z.string()),
      consoleErrors: z.array(z.string()),
      failedRequests: z.array(z.object({ url: z.string(), status: z.number(), error: z.string().optional() })),
      axe: z.array(
        z.object({
          id: z.string(),
          impact: z.string().nullable(),
          help: z.string(),
          helpUrl: z.string(),
          count: z.number(),
          target: z.string().optional(),
          html: z.string().optional(),
        }),
      ),
      metrics: z.object({ ttfb: z.number(), load: z.number(), lcp: z.number(), cls: z.number(), bytes: z.number() }).partial(),
      overflowPx: z.number(),
      hasViewport: z.boolean().optional(),
      screenshot: z.string().nullable(),
      marked: z.string().nullish(),
    }),
  ),
});

export function parseCrawl(json: unknown): {
  findings: FindingInput[];
  tests: TestResult[];
  metrics: Metric[];
  screens: string[];
  marked: string[];
  notes: string[];
} {
  const { pages, notVisited, ...login } = crawlSchema.parse(json);
  const findings: FindingInput[] = [];
  const tests: TestResult[] = [];
  const origin = pages[0] ? new URL(pages[0].url).origin : "";
  for (const p of pages) {
    const url = p.url;
    const where = pathOf(url);
    const broken = p.error !== null || p.status >= 400;
    if (p.error) findings.push({ layer: "ui", severity: "high", rule: "pagina-inacessivel", title: `A página ${where} não abriu`, evidence: p.error, url });
    else if (p.status >= 500)
      findings.push({ layer: "ui", severity: "high", rule: "pagina-erro", title: `A página ${where} responde com erro ${p.status}`, url });
    else if (p.status >= 400) {
      findings.push({
        layer: "ui",
        severity: "medium",
        rule: "link-quebrado",
        title: `Link quebrado: ${where} (${p.status})`,
        description: p.from ? `O link está em ${pathOf(p.from)}.` : undefined,
        url,
        remediation: "Corrija o endereço do link ou restaure a página.",
      });
    }
    for (const e of p.exceptions)
      findings.push({
        layer: "ui",
        severity: "high",
        rule: `excecao:${e.split("\n")[0]?.slice(0, 80)}`,
        title: `Erro de JavaScript em ${where}`,
        evidence: e,
        url,
      });
    if (p.consoleErrors.length)
      findings.push({
        layer: "ui",
        severity: "low",
        rule: "erro-no-console",
        title: `Erros no console em ${where}`,
        evidence: truncate([...new Set(p.consoleErrors)].join("\n"), 800),
        url,
      });
    for (const f of p.failedRequests) {
      const own = f.url.startsWith(origin);
      findings.push({
        layer: "ui",
        severity: !own ? "low" : f.status >= 500 ? "high" : "medium",
        rule: `recurso:${pathOf(f.url)}`,
        title: `Recurso não carregou: ${own ? pathOf(f.url) : f.url}`,
        description: f.status ? `Resposta ${f.status}.` : f.error,
        url,
      });
    }
    if (p.overflowPx > 4)
      findings.push({
        layer: "ui",
        severity: "medium",
        rule: "rolagem-horizontal",
        title: `${where} não cabe na tela do celular`,
        description: `O conteúdo passa ${Math.round(p.overflowPx)} px da largura em uma tela de 390 px.`,
        url,
        remediation: "Procure larguras fixas, tabelas e imagens sem limite de tamanho.",
      });
    if (p.hasViewport === false)
      findings.push({
        layer: "ui",
        severity: "medium",
        rule: "sem-viewport",
        title: `${where} não se adapta ao celular`,
        description: "Falta a meta tag viewport.",
        url,
        remediation: 'Inclua <meta name="viewport" content="width=device-width, initial-scale=1">.',
      });
    if (p.metrics.lcp && p.metrics.lcp > 2500)
      findings.push({
        layer: "performance",
        severity: p.metrics.lcp > 4000 ? "high" : "medium",
        rule: "lcp",
        title: `${where} demora a mostrar o conteúdo principal`,
        description: `LCP de ${(p.metrics.lcp / 1000).toFixed(1)} s; o recomendado é até 2,5 s.`,
        url,
      });
    if (p.metrics.cls && p.metrics.cls > 0.1)
      findings.push({
        layer: "performance",
        severity: p.metrics.cls > 0.25 ? "medium" : "low",
        rule: "cls",
        title: `O conteúdo de ${where} se desloca durante o carregamento`,
        description: `CLS de ${p.metrics.cls.toFixed(2)}; o recomendado é até 0,1.`,
        url,
      });
    const impact: Record<string, Severity> = { critical: "high", serious: "medium", moderate: "low", minor: "info" };
    for (const v of p.axe) {
      findings.push({
        layer: "accessibility",
        severity: impact[v.impact ?? ""] ?? "low",
        rule: v.id,
        title: v.help,
        description: `${v.count} ${v.count === 1 ? "elemento afetado" : "elementos afetados"} em ${where}.`,
        evidence: v.html,
        url,
        references: [v.helpUrl],
      });
    }
    tests.push({
      layer: "ui",
      suite: "Navegação",
      name: where,
      status: broken || p.exceptions.length ? "failed" : "passed",
      durationMs: Math.round(p.metrics.load ?? 0),
      message: p.error ?? p.exceptions[0] ?? (p.status >= 400 ? `Resposta ${p.status}` : undefined),
    });
  }
  const first = pages[0]?.metrics;
  const metrics: Metric[] = [{ name: "Páginas visitadas", value: pages.length, unit: "" }];
  if (first?.lcp) metrics.push({ name: "LCP da página inicial", value: Math.round(first.lcp), unit: "ms" });
  if (first?.bytes) metrics.push({ name: "Peso da página inicial", value: Math.round(first.bytes / 1024), unit: "KB" });
  return {
    findings,
    tests,
    metrics,
    screens: pages.flatMap((p) => (p.screenshot ? [p.screenshot] : [])),
    marked: pages.flatMap((p) => (p.marked ? [p.marked] : [])),
    notes: [
      ...signInNote(login),
      ...(notVisited ? [`${notVisited} páginas encontradas não foram visitadas por causa do limite. Ajuste maxPages no qahub.yaml.`] : []),
    ],
  };
}

export const browser: LiveEngine = {
  id: "browser",
  title: "Playwright e axe-core",
  layers: ["ui", "accessibility"],
  needs: "app",
  skip: (ctx) => (webEndpoint(ctx) ? null : NO_WEB),
  run: async (ctx) => {
    const out = await outputDir(ctx, "browser");
    const target = webEndpoint(ctx);
    if (!target) throw new Error(NO_WEB);
    const { base, env } = browserTarget(ctx, target.url);
    const access = accessFor(ctx);
    const r = await ctx.container({
      name: "browser",
      display: `playwright e axe-core em ${base.href}`,
      onLine: (line) => {
        const [, kind, json] = line.match(/^(PAGE|VIEW) (.+)$/) ?? [];
        if (!kind || !json) return false;
        const shot = (name?: string | null) => (name ? `browser/${name}` : null);
        const page = kind === "PAGE" ? jsonLine.pipe(pageSchema).safeParse(json) : undefined;
        if (page?.success) ctx.page({ ...page.data, screenshot: shot(page.data.screenshot), marked: shot(page.data.marked) });
        const view = kind === "VIEW" ? jsonLine.pipe(viewSchema).safeParse(json) : undefined;
        if (view?.success) ctx.view(view.data);
        return true;
      },
      image: IMAGES.browser,
      network: ctx.env.network,
      memory: "3g",
      timeoutMs: 480_000,
      mounts: [{ host: out, container: "/out" }, ...access.mounts],
      env: {
        HOME: "/tmp",
        ...access.env,
        ...env,
        MAX_PAGES: String(ctx.mode === "deep" ? ctx.config.maxPages * 3 : ctx.config.maxPages),
      },
    });
    const text = await readFile(path.join(out, "result.json"), "utf8").catch(() => null);
    if (!text) throw new Error(`O navegador não concluiu: ${lastLines(r.stderr || r.stdout, 5)}`);
    const { screens, marked, ...rest } = parseCrawl(parseJson(text, "O navegador"));
    if (!screens.length) throw new Error(`Nenhuma página abriu no navegador: ${rest.findings[0]?.evidence ?? rest.findings[0]?.title ?? "sem detalhes"}`);
    return { ...rest, artifacts: ["browser/result.json", ...[...screens, ...marked].map((s) => `browser/${s}`)] };
  },
};

/* ---------- Carga: k6 ---------- */

export function k6Script(urls: string[], ctx: Pick<LiveContext, "config" | "mode">): string {
  const p = ctx.config.performance;
  const seconds = ctx.mode === "deep" ? p.seconds * 3 : p.seconds;
  return `// Gerado pelo QA Hub. Pode ser versionado e executado com: k6 run load.js
import http from "k6/http";
import { check, sleep } from "k6";

const urls = ${JSON.stringify(urls, null, 2)};
const headers = __ENV.QAHUB_HEADERS ? JSON.parse(__ENV.QAHUB_HEADERS) : {};

export const options = {
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
  stages: [
    { duration: "${Math.max(2, Math.round(seconds * 0.2))}s", target: ${p.vus} },
    { duration: "${Math.max(3, Math.round(seconds * 0.7))}s", target: ${p.vus} },
    { duration: "2s", target: 0 },
  ],
  thresholds: { http_req_duration: ["p(95)<${p.p95Ms}"], http_req_failed: ["rate<=${p.errorRate}"] },
};

export default function () {
  for (const url of urls) {
    const res = http.get(url, { headers, tags: { name: url } });
    check(res, { "sem erro do servidor": (r) => r.status > 0 && r.status < 500 });
    sleep(0.1);
  }
}

export function handleSummary(data) {
  return { [__ENV.QAHUB_SUMMARY || "summary.json"]: JSON.stringify({ metrics: data.metrics }) };
}
`;
}

const k6Schema = z.object({ metrics: z.record(z.string(), z.object({ values: z.record(z.string(), z.number()) })) });

export function parseK6(json: unknown, limits: { p95Ms: number; errorRate: number }): { findings: FindingInput[]; metrics: Metric[] } {
  const { metrics: m } = k6Schema.parse(json);
  const value = (metric: string, key: string) => m[metric]?.values[key];
  const p95 = value("http_req_duration", "p(95)");
  const requests = value("http_reqs", "count") ?? 0;
  if (p95 === undefined || !requests) throw new Error("O k6 não conseguiu fazer nenhuma requisição");
  const errors = value("http_req_failed", "rate") ?? 0;
  const findings: FindingInput[] = [];
  if (p95 > limits.p95Ms) {
    findings.push({
      layer: "performance",
      severity: p95 > limits.p95Ms * 2 ? "high" : "medium",
      rule: "p95",
      title: "Respostas lentas sob carga",
      description: `95% das requisições levaram até ${Math.round(p95)} ms; o limite definido é ${limits.p95Ms} ms.`,
    });
  }
  if (errors > limits.errorRate) {
    findings.push({
      layer: "performance",
      severity: errors > 0.05 ? "high" : "medium",
      rule: "erros-sob-carga",
      title: "A aplicação falha sob carga",
      description: `${(errors * 100).toFixed(1)}% das requisições falharam; o limite definido é ${(limits.errorRate * 100).toFixed(1)}%.`,
    });
  }
  return {
    findings,
    metrics: [
      { name: "Requisições por segundo", value: Math.round((value("http_reqs", "rate") ?? 0) * 10) / 10, unit: "req/s" },
      { name: "Tempo mediano", value: Math.round(value("http_req_duration", "med") ?? 0), unit: "ms" },
      { name: "Percentil 95", value: Math.round(p95), unit: "ms" },
      { name: "Falhas", value: Math.round(errors * 1000) / 10, unit: "%" },
    ],
  };
}

const openapiSchema = z.looseObject({
  servers: z.array(z.looseObject({ url: z.string() })).optional(),
  basePath: z.string().optional(),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

/** Só GET sem parâmetros obrigatórios: é seguro repetir e não exige inventar dados. */
export function safeGets(spec: unknown, base: string): string[] {
  const parsed = openapiSchema.safeParse(spec);
  if (!parsed.success) return [];
  const { servers, basePath, paths } = parsed.data;
  let prefix = basePath ?? "";
  if (servers?.[0]) prefix = new URL(servers[0].url, `${base}/`).pathname;
  prefix = prefix.replace(/\/$/, "");
  const required = (list: unknown) => Array.isArray(list) && list.some((p) => typeof p === "object" && p !== null && "required" in p && p.required === true);
  return Object.entries(paths).flatMap(([route, ops]) => {
    const get = ops.get;
    if (route.includes("{") || typeof get !== "object" || get === null) return [];
    if (required(ops.parameters) || required("parameters" in get ? get.parameters : [])) return [];
    return [`${base}${prefix}${route}`];
  });
}

export const k6: LiveEngine = {
  id: "k6",
  title: "k6",
  layers: ["performance"],
  needs: "app",
  skip: () => null,
  run: async (ctx) => {
    const out = await outputDir(ctx, "k6");
    const api = apiEndpoint(ctx);
    let urls: string[] = [];
    if (api?.openapiUrl) {
      const r = await ctx.container({
        name: "spec",
        image: IMAGES.node,
        network: ctx.env.network,
        memory: "256m",
        env: { U: api.openapiUrl },
        command: ["node", "-e", "fetch(process.env.U).then(r=>r.text()).then(t=>process.stdout.write(t))"],
      });
      try {
        urls = safeGets(JSON.parse(r.stdout), api.url).slice(0, 10);
      } catch {
        // Especificação em YAML: a carga usa só a página inicial.
      }
    }
    const web = webEndpoint(ctx);
    if (web) urls.unshift(web.url);
    const notes: string[] = [];
    if (!urls.length) {
      const any = ctx.env.info.endpoints[0];
      if (!any) throw new Error("Nenhum endereço para testar");
      urls = [any.url];
      notes.push("Sem página web nem especificação OpenAPI, a carga foi aplicada só na raiz do serviço.");
    }
    await writeFile(path.join(out, "load.js"), k6Script([...new Set(urls)], ctx));
    const r = await ctx.container({
      name: "k6",
      image: IMAGES.k6,
      network: ctx.env.network,
      timeoutMs: ctx.config.performance.seconds * 3_000 + 120_000,
      workdir: "/out",
      mounts: [{ host: out, container: "/out" }],
      env: { HOME: "/tmp", K6_NO_USAGE_REPORT: "true", QAHUB_SUMMARY: "/out/summary.json", QAHUB_HEADERS: JSON.stringify(ctx.config.headers) },
      command: ["run", "--no-color", "/out/load.js"],
    });
    const text = await readFile(path.join(out, "summary.json"), "utf8").catch(() => null);
    if (!text) throw new Error(`k6 falhou: ${lastLines(r.stderr || r.stdout, 5)}`);
    const { findings, metrics } = parseK6(parseJson(text, "k6"), ctx.config.performance);
    notes.push(
      `Carga de ${ctx.config.performance.vus} usuários simultâneos na máquina local, endereços testados: ${new Set(urls).size}. Os números servem para comparar execuções, não para prever produção.`,
    );
    return { findings, metrics, notes, artifacts: ["k6/load.js", "k6/summary.json"] };
  },
};

/* ---------- Banco de dados ---------- */

export const DB_QUERIES = {
  postgres: `
SELECT json_build_object(
  'semPk', (SELECT coalesce(json_agg(n.nspname || '.' || c.relname), '[]') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'
    AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p')),
  'fkSemIndice', (SELECT coalesce(json_agg(k.conrelid::regclass::text || '.' || (SELECT string_agg(a.attname, ', ') FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey))), '[]')
    FROM pg_constraint k WHERE k.contype = 'f' AND NOT EXISTS (
      SELECT 1 FROM pg_index i WHERE i.indrelid = k.conrelid AND (i.indkey::int2[])[0:cardinality(k.conkey)-1] @> k.conkey)),
  'tabelas', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%')
);`,
  mysql: `
SELECT JSON_OBJECT(
  'semPk', (SELECT COALESCE(JSON_ARRAYAGG(t.table_name), JSON_ARRAY()) FROM information_schema.tables t WHERE t.table_schema = DATABASE() AND t.table_type = 'BASE TABLE'
    AND NOT EXISTS (SELECT 1 FROM information_schema.table_constraints k WHERE k.table_schema = t.table_schema AND k.table_name = t.table_name AND k.constraint_type = 'PRIMARY KEY')),
  'fkSemIndice', JSON_ARRAY(),
  'tabelas', (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE')
);`,
};

const dbSchema = z.object({ semPk: z.array(z.string()), fkSemIndice: z.array(z.string()), tabelas: z.number() });

export function databaseFindings(json: unknown): { findings: FindingInput[]; tables: number } {
  const d = dbSchema.parse(json);
  return {
    tables: d.tabelas,
    findings: [
      ...d.semPk.map(
        (t): FindingInput => ({
          layer: "database",
          severity: "medium",
          rule: `sem-chave-primaria:${t}`,
          title: `A tabela ${t} não tem chave primária`,
          remediation: "Defina uma chave primária para evitar linhas duplicadas e permitir replicação.",
        }),
      ),
      ...d.fkSemIndice.map(
        (c): FindingInput => ({
          layer: "database",
          severity: "low",
          rule: `fk-sem-indice:${c}`,
          title: `Chave estrangeira sem índice: ${c}`,
          remediation: "Crie um índice: sem ele, junções e exclusões na tabela referenciada percorrem a tabela inteira.",
        }),
      ),
    ],
  };
}

type DbKind = keyof typeof DB_QUERIES;
const dbKind = (image: string): DbKind | null =>
  /postgres|postgis|timescale|pgvector/i.test(image) ? "postgres" : /mysql|mariadb/i.test(image) ? "mysql" : null;
const databases = (ctx: LiveContext) =>
  Object.entries(ctx.env.composeServices).flatMap(([name, s]) => {
    const kind = dbKind(s.image);
    return kind ? [{ name, kind, env: s.env }] : [];
  });

export const database: LiveEngine = {
  id: "database",
  title: "Esquema do banco",
  layers: ["database"],
  needs: "app",
  skip: (ctx) => (databases(ctx).length ? null : "Nenhum PostgreSQL ou MySQL foi iniciado junto com a aplicação."),
  gap: ({ profile }) => profile.databases.some((d) => d === "PostgreSQL" || d === "MySQL"),
  run: async (ctx) => {
    const findings: FindingInput[] = [];
    let tables = 0;
    for (const db of databases(ctx)) {
      const id = (
        await docker(["ps", "-q", "--filter", `label=qahub.run=${ctx.runId}`, "--filter", `label=com.docker.compose.service=${db.name}`])
      ).stdout.trim();
      if (!id) throw new Error(`O container ${db.name} não está em execução`);
      const e = db.env;
      const command =
        db.kind === "postgres"
          ? ["psql", "-U", e.POSTGRES_USER ?? "postgres", "-d", e.POSTGRES_DB ?? e.POSTGRES_USER ?? "postgres", "-At", "-c", DB_QUERIES.postgres]
          : [
              "sh",
              "-c",
              // biome-ignore lint/suspicious/noTemplateCurlyInString: expansão feita pelo shell do container
              'MYSQL_PWD="${MYSQL_PASSWORD:-$MARIADB_PASSWORD}" $(command -v mysql || command -v mariadb) -u "${MYSQL_USER:-$MARIADB_USER}" -N -r "${MYSQL_DATABASE:-$MARIADB_DATABASE}" -e "$0"',
              DB_QUERIES.mysql,
            ];
      const r = await docker(["exec", id, ...command], 60_000, ctx.signal);
      if (r.code !== 0) throw new Error(`Não foi possível consultar ${db.name}: ${lastLines(r.stderr, 3)}`);
      const result = databaseFindings(parseJson(r.stdout.trim(), db.name));
      findings.push(...result.findings);
      tables += result.tables;
    }
    return {
      findings,
      metrics: [{ name: "Tabelas analisadas", value: tables, unit: "" }],
      evaluated: tables ? ["database"] : [],
      notes: tables ? [] : ["O banco subiu sem tabelas: as migrações do projeto não foram aplicadas."],
    };
  },
};

/* ---------- Segurança em execução: OWASP ZAP ---------- */

const zapSchema = z.object({
  site: z.array(
    z.object({
      alerts: z.array(
        z.object({
          pluginid: z.string(),
          alert: z.string(),
          riskcode: z.string(),
          confidence: z.string(),
          desc: z.string().default(""),
          solution: z.string().default(""),
          reference: z.string().default(""),
          instances: z
            .array(z.object({ uri: z.string(), method: z.string().default(""), param: z.string().default(""), evidence: z.string().default("") }))
            .default([]),
        }),
      ),
    }),
  ),
});
const stripHtml = (s: string) =>
  s
    .replace(/<\/p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .trim();

export function parseZap(json: unknown): FindingInput[] {
  const levels: Record<string, Severity> = { "3": "high", "2": "medium", "1": "low", "0": "info" };
  return zapSchema
    .parse(json)
    .site.flatMap((s) => s.alerts)
    .filter((a) => a.confidence !== "0")
    .map((a) => {
      const i = a.instances[0];
      return {
        // Um cabeçalho ausente se repete em toda página: é um problema só.
        layer: "dast" as const,
        severity: levels[a.riskcode] ?? "info",
        rule: a.pluginid,
        title: a.alert,
        description: truncate(stripHtml(a.desc), 700),
        remediation: truncate(stripHtml(a.solution), 500),
        evidence: [
          a.instances.length > 1 ? `${a.instances.length} ocorrências` : "",
          i ? `${i.method} ${pathOf(i.uri)}${i.param ? ` (${i.param})` : ""}` : "",
          i?.evidence ?? "",
        ]
          .filter(Boolean)
          .join("\n"),
        references: stripHtml(a.reference)
          .split(/\s+/)
          .filter((r) => r.startsWith("http"))
          .slice(0, 3),
      };
    });
}

export const zap: LiveEngine = {
  id: "zap",
  title: "OWASP ZAP",
  layers: ["dast"],
  needs: "app",
  skip: () => null,
  run: async (ctx) => {
    const out = await outputDir(ctx, "zap");
    const target = webEndpoint(ctx) ?? ctx.env.info.endpoints[0];
    if (!target) throw new Error("Nenhum endereço para testar");
    const api = apiEndpoint(ctx);
    const active = ctx.mode === "deep";
    const command =
      active && api?.openapiUrl
        ? ["zap-api-scan.py", "-t", api.openapiUrl, "-f", "openapi", "-J", "report.json", "-I", "-T", "15"]
        : [active ? "zap-full-scan.py" : "zap-baseline.py", "-t", target.url, "-J", "report.json", "-I", "-m", active ? "3" : "1", "-T", active ? "15" : "5"];
    const r = await ctx.container({
      name: "zap",
      image: IMAGES.zap,
      network: ctx.env.network,
      memory: "3g",
      timeoutMs: active ? 1_500_000 : 480_000,
      mounts: [{ host: out, container: "/zap/wrk" }],
      env: { HOME: "/tmp", PYTHONUNBUFFERED: "1" },
      // A JVM calcula a memória pela máquina, não pelo container, e seria encerrada em projetos grandes.
      command: [...command, "-z", "-Xmx2g"],
    });
    const text = await readFile(path.join(out, "report.json"), "utf8").catch(() => null);
    if (!text) throw new Error(`ZAP não gerou relatório: ${lastLines(r.stderr || r.stdout, 6)}`);
    return {
      findings: parseZap(parseJson(text, "ZAP")),
      artifacts: ["zap/report.json"],
      notes: [
        active
          ? "Varredura ativa: o ZAP enviou ataques simulados."
          : "Varredura passiva: observa as respostas, sem simular ataques. Use o modo profundo para a varredura ativa.",
        ...(Object.keys(ctx.config.headers).length ? ["O ZAP rodou sem os cabeçalhos de autenticação."] : []),
      ],
    };
  },
};
