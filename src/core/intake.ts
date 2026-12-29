import { cp, lstat, mkdir, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { exec, lastLines } from "./exec.ts";

export const IGNORED_DIRS = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".turbo",
  "dist",
  "build",
  "target",
  "coverage",
  ".gradle",
  ".cache",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".qahub",
  "bin/Debug",
  "obj",
]);

const GIT_URL = /^(https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/;

export function isGitUrl(source: string): boolean {
  return GIT_URL.test(source);
}

/** .env com valores reais podem apontar para produção; exemplos são seguros. */
export function isRealEnvFile(name: string): boolean {
  return /^\.env(\..+)?$/.test(name) && !/\.(example|sample|template|dist|defaults)$/.test(name);
}

export function projectName(source: string): string {
  const base = path.basename(source.replace(/\/+$/, "").replace(/\.git$/, ""));
  return base.replace(/^.*:/, "") || "projeto";
}

/** Rótulo de uma execução: o host do site no modo blackbox, senão o nome do projeto. */
export function runLabel(source: string, mode: string): string {
  if (mode === "blackbox") {
    try {
      return new URL(source).hostname.replace(/^www\./, "") || "site";
    } catch {
      return "site";
    }
  }
  return projectName(source);
}

export interface Snapshot {
  dir: string;
  commit?: string;
  isGit: boolean;
  excludedEnvFiles: string[];
  excludedLinks: string[];
}

/** Copia o projeto para uma área isolada: o original nunca é alterado nem montado em containers. */
export async function takeSnapshot(source: string, dest: string, withEnv: boolean, signal?: AbortSignal): Promise<Snapshot> {
  const excludedEnvFiles: string[] = [];
  const excludedLinks: string[] = [];
  await mkdir(path.dirname(dest), { recursive: true });

  if (isGitUrl(source)) {
    const r = await exec(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never", "clone", "--depth", "200", "--no-recurse-submodules", "--", source, dest],
      { timeoutMs: 600_000, signal, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
    );
    if (r.code !== 0) throw new Error(`Não foi possível clonar o repositório: ${lastLines(r.stderr, 4)}`);
  } else {
    const root = await realpath(path.resolve(source)).catch(() => {
      throw new Error(`Pasta não encontrada: ${source}`);
    });
    if (!(await stat(root)).isDirectory()) throw new Error(`Não é uma pasta: ${source}`);
    if (dest.startsWith(root + path.sep) && !path.relative(root, dest).startsWith(".qahub")) {
      throw new Error("A área de dados do QA Hub não pode ficar dentro do projeto analisado");
    }
    await cp(root, dest, {
      recursive: true,
      verbatimSymlinks: true,
      filter: async (src) => {
        const rel = path.relative(root, src);
        if (!rel) return true;
        const name = path.basename(src);
        const info = await lstat(src);
        if (info.isDirectory()) return !IGNORED_DIRS.has(name);
        if (info.isSymbolicLink()) {
          // Um link para fora do projeto exporia arquivos da máquina aos containers.
          const target = await realpath(src).catch(() => null);
          const inside = target !== null && (target === root || target.startsWith(root + path.sep));
          if (!inside || path.isAbsolute(await readlink(src))) {
            excludedLinks.push(rel);
            return false;
          }
          return true;
        }
        if (!info.isFile()) return false;
        if (!withEnv && isRealEnvFile(name)) {
          excludedEnvFiles.push(rel);
          return false;
        }
        return true;
      },
    });
  }
  const isGit = await stat(path.join(dest, ".git")).then(
    (s) => s.isDirectory(),
    () => false,
  );
  let commit: string | undefined;
  if (isGit) {
    const r = await exec("git", ["-C", dest, "rev-parse", "HEAD"]);
    if (r.code === 0) commit = r.stdout.trim();
  }
  return { dir: dest, commit, isGit, excludedEnvFiles, excludedLinks };
}
