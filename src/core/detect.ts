import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { IGNORED_DIRS, projectName } from "./intake.ts";
import type { Ecosystem, ProjectProfile, Service } from "./types.ts";

const LANGUAGES: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".cs": "C#",
  ".rs": "Rust",
  ".php": "PHP",
  ".rb": "Ruby",
  ".vue": "Vue",
  ".svelte": "Svelte",
  ".dart": "Dart",
  ".swift": "Swift",
  ".c": "C",
  ".h": "C",
  ".cpp": "C++",
  ".html": "HTML",
  ".css": "CSS",
  ".scss": "CSS",
  ".sql": "SQL",
  ".sh": "Shell",
  ".tf": "Terraform",
};

const FRAMEWORKS: Record<string, [string, Service["kind"]]> = {
  next: ["Next.js", "web"],
  nuxt: ["Nuxt", "web"],
  react: ["React", "web"],
  vue: ["Vue", "web"],
  "@angular/core": ["Angular", "web"],
  svelte: ["Svelte", "web"],
  astro: ["Astro", "web"],
  vite: ["Vite", "web"],
  "@nestjs/core": ["NestJS", "api"],
  express: ["Express", "api"],
  fastify: ["Fastify", "api"],
  hono: ["Hono", "api"],
  koa: ["Koa", "api"],
  "react-native": ["React Native", "unknown"],
  electron: ["Electron", "unknown"],
  django: ["Django", "web"],
  flask: ["Flask", "api"],
  fastapi: ["FastAPI", "api"],
  "gin-gonic/gin": ["Gin", "api"],
  "labstack/echo": ["Echo", "api"],
  "gofiber/fiber": ["Fiber", "api"],
  "spring-boot": ["Spring Boot", "api"],
  "Microsoft.AspNetCore": ["ASP.NET Core", "api"],
  "Sdk.Web": ["ASP.NET Core", "api"],
  "laravel/framework": ["Laravel", "web"],
  "symfony/": ["Symfony", "web"],
  rails: ["Rails", "web"],
  "actix-web": ["Actix", "api"],
  axum: ["Axum", "api"],
};

const DATABASES: [RegExp, string][] = [
  [/\b(postgres(ql)?|psycopg2?|asyncpg|pgx|pg|@prisma\/adapter-pg|npgsql)\b/i, "PostgreSQL"],
  [/\b(mysql2?|mariadb|pymysql)\b/i, "MySQL"],
  [/\b(mssql|tedious|sqlserver|pyodbc)\b/i, "SQL Server"],
  [/\b(mongodb|mongoose|pymongo|mongo)\b/i, "MongoDB"],
  [/\b(redis|ioredis|valkey)\b/i, "Redis"],
  [/\b(sqlite3?|better-sqlite3)\b/i, "SQLite"],
];

const MANIFESTS: [RegExp, Ecosystem][] = [
  [/^package\.json$/, "node"],
  [/^(pyproject\.toml|requirements\.txt|setup\.py|Pipfile)$/, "python"],
  [/^go\.mod$/, "go"],
  [/^(pom\.xml|build\.gradle(\.kts)?)$/, "java"],
  [/\.(csproj|fsproj)$/, "dotnet"],
  [/^Cargo\.toml$/, "rust"],
  [/^composer\.json$/, "php"],
  [/^Gemfile$/, "ruby"],
];

const LOCKFILES =
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|Cargo\.lock|composer\.lock|Gemfile\.lock|packages\.lock\.json|gradle\.lockfile)$/;
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?|_test\.(go|py)|(^|\/)test_[^/]+\.py|Tests?\.(java|kt|cs|php)|_spec\.rb)$/;
const COMPOSE = /^(docker-)?compose\.ya?ml$/;

export async function listFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name !== ".git" && !IGNORED_DIRS.has(e.name)) await walk(rel);
      } else if (e.isFile()) found.push(rel);
    }
  };
  await walk("");
  return found.sort();
}

async function readText(file: string, limit = 2_000_000): Promise<string> {
  const info = await stat(file).catch(() => null);
  return info && info.size <= limit ? readFile(file, "utf8") : "";
}

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packageManager?: string;
  workspaces?: unknown;
}

function parsePackage(text: string): PackageJson {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" ? (v as PackageJson) : {};
  } catch {
    return {};
  }
}

const within = (file: string, dir: string) => dir === "." || file.startsWith(`${dir}/`);

export async function detectProject(root: string, source: string, isGit: boolean): Promise<ProjectProfile> {
  const files = await listFiles(root);
  const names = new Set(files);

  const stats = new Map<string, { files: number; lines: number }>();
  for (const f of files) {
    const lang = LANGUAGES[path.extname(f).toLowerCase()];
    if (!lang || /\.min\.(js|css)$/.test(f)) continue;
    const s = stats.get(lang) ?? { files: 0, lines: 0 };
    s.files++;
    s.lines += (await readText(path.join(root, f), 1_000_000)).split("\n").length;
    stats.set(lang, s);
  }

  const units = new Map<string, { dir: string; ecosystem: Ecosystem; manifests: string[] }>();
  for (const f of files) {
    const eco = MANIFESTS.find(([re]) => re.test(path.basename(f)))?.[1];
    if (!eco) continue;
    const dir = path.dirname(f);
    const key = `${dir}|${eco}`;
    const unit = units.get(key) ?? { dir, ecosystem: eco, manifests: [] };
    unit.manifests.push(f);
    units.set(key, unit);
  }

  const services: Service[] = [];
  const databases = new Set<string>();
  const noteDatabases = (text: string) => {
    for (const [re, name] of DATABASES) if (re.test(text)) databases.add(name);
  };

  const dirs = [...new Set([...units.values()].map((u) => u.dir))];
  for (const { dir, ecosystem, manifests } of units.values()) {
    const text = (await Promise.all(manifests.map((m) => readText(path.join(root, m))))).join("\n");
    let deps = text;
    let scripts: Record<string, string> = {};
    let packageManager: Service["packageManager"];
    let hasLockfile = files.some((f) => path.dirname(f) === dir && LOCKFILES.test(path.basename(f)));
    if (ecosystem === "node") {
      const pkg = parsePackage(text);
      scripts = pkg.scripts ?? {};
      deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).join("\n");
      // Em monorepos o lockfile fica em um diretório acima.
      for (let d = dir; ; d = path.dirname(d)) {
        const at = (n: string) => names.has(d === "." ? n : `${d}/${n}`);
        if (at("pnpm-lock.yaml")) packageManager = "pnpm";
        else if (at("yarn.lock")) packageManager = "yarn";
        else if (at("bun.lock") || at("bun.lockb")) packageManager = "bun";
        else if (at("package-lock.json")) packageManager = "npm";
        if (packageManager) hasLockfile = true;
        if (packageManager || d === ".") break;
      }
      const declared = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager ?? "")?.[1] as Service["packageManager"];
      packageManager ??= declared ?? "npm";
    }
    noteDatabases(deps);
    const depLines = new Set(deps.split("\n"));
    const hits = Object.entries(FRAMEWORKS).filter(([k]) =>
      ecosystem === "node"
        ? depLines.has(k)
        : k.length > 4 && deps.toLowerCase().includes(k.toLowerCase()) && !["react", "express", "svelte", "astro", "fastify"].includes(k),
    );
    const kinds = hits.map(([, [, kind]]) => kind);
    // Arquivos de teste pertencem ao serviço mais específico que os contém.
    const nested = dirs.filter((d) => d !== dir && within(d, dir));
    const testFiles = files.filter((f) => TEST_FILE.test(f) && within(f, dir) && !nested.some((d) => within(f, d))).length;
    services.push({
      name: dir === "." ? projectName(source) : dir,
      path: dir,
      ecosystem,
      frameworks: [...new Set(hits.map(([, [label]]) => label))],
      kind: kinds.includes("web") ? "web" : kinds.includes("api") ? "api" : scripts.start ? "unknown" : "library",
      packageManager,
      scripts,
      hasLockfile,
      testFiles,
    });
  }
  if (!services.length) {
    const index = files.filter((f) => path.basename(f) === "index.html").sort((a, b) => a.length - b.length)[0];
    if (index) {
      services.push({
        name: projectName(source),
        path: path.dirname(index),
        ecosystem: "static",
        frameworks: [],
        kind: "web",
        scripts: {},
        hasLockfile: true,
        testFiles: 0,
      });
    }
  }

  const composeFile = files.filter((f) => COMPOSE.test(path.basename(f))).sort((a, b) => a.split("/").length - b.split("/").length)[0];
  if (composeFile) noteDatabases(await readText(path.join(root, composeFile)));
  for (const f of files.filter((n) => n.endsWith("schema.prisma"))) {
    noteDatabases([...(await readText(path.join(root, f))).matchAll(/provider\s*=\s*"(\w+)"/g)].map((m) => m[1]).join(" "));
  }

  const openapi: string[] = [];
  for (const f of files.filter((n) => /\.(ya?ml|json)$/.test(n) && /(openapi|swagger|api-docs)/i.test(n))) {
    try {
      const doc: unknown = parseYaml(await readText(path.join(root, f)));
      if (doc && typeof doc === "object" && ("openapi" in doc || "swagger" in doc) && "paths" in doc) openapi.push(f);
    } catch {
      // Arquivo inválido não é uma especificação utilizável.
    }
  }

  return {
    name: projectName(source),
    languages: [...stats].map(([name, s]) => ({ name, ...s })).sort((a, b) => b.lines - a.lines),
    services: services.sort((a, b) => a.path.localeCompare(b.path)),
    databases: [...databases].sort(),
    openapi,
    composeFile,
    dockerfiles: files.filter((f) => /(^|\/)(Dockerfile|[^/]+\.Dockerfile|Dockerfile\.[\w-]+)$/.test(f)),
    ci: files.filter((f) =>
      /^(\.github\/workflows\/.+\.ya?ml|\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile|\.circleci\/config\.yml|bitbucket-pipelines\.yml)$/.test(f),
    ),
    hasReadme: files.some((f) => /^readme(\.\w+)?$/i.test(f)),
    isGit,
    totalFiles: files.length,
  };
}
