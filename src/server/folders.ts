import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { IGNORED_DIRS } from "../core/intake.ts";
import type { FolderListing } from "../core/types.ts";

const PROJECT_FILE =
  /^(\.git|package\.json|pyproject\.toml|requirements\.txt|go\.mod|pom\.xml|build\.gradle(\.kts)?|Cargo\.toml|composer\.json|Gemfile|(docker-)?compose\.ya?ml|Dockerfile|.+\.(sln|csproj))$/;

async function isProject(dir: string): Promise<boolean> {
  return (await readdir(dir).catch(() => [])).some((name) => PROJECT_FILE.test(name));
}

/** Lista só pastas. O navegador não revela caminhos do computador, então quem navega é o servidor. */
export async function listFolders(requested?: string): Promise<FolderListing> {
  const home = homedir();
  const dir = await realpath(path.resolve(requested || home)).catch(() => null);
  if (!dir || !(await stat(dir)).isDirectory()) throw new Error("Pasta não encontrada");
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
    throw new Error("Sem permissão para abrir esta pasta");
  });
  const names = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !IGNORED_DIRS.has(e.name)).map((e) => e.name);
  const folders = await Promise.all(names.map(async (name) => ({ name, path: path.join(dir, name), project: await isProject(path.join(dir, name)) })));
  const parent = path.dirname(dir);
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    home,
    project: await isProject(dir),
    folders: folders.sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true })),
  };
}
