import type { ProjectConfig } from "./options.ts";
import type { Service } from "./types.ts";

/** Como instalar, verificar e iniciar cada ecossistema. Tudo roda dentro de containers. */
export interface Step {
  id: "install" | "typecheck" | "lint" | "build" | "test";
  label: string;
  command: string;
}

export interface Toolchain {
  image: string;
  steps: Step[];
  start?: string;
  /** Preparação do shell antes de cada comando. */
  setup?: string;
}

/** Comando completo a executar; o texto original continua limpo para mostrar à pessoa. */
export const shell = (chain: Pick<Toolchain, "setup">, command: string) => ["sh", "-c", chain.setup ? `${chain.setup} && ${command}` : command];

// Ferramentas como o Turborepo chamam pnpm e yarn diretamente, sem passar pelo corepack.
const NODE_SETUP = 'mkdir -p "$HOME/bin" && corepack enable --install-directory "$HOME/bin" && export PATH="$HOME/bin:$PATH"';

const NODE_IMAGE = "node:24-bookworm";
const isPlaceholder = (s: string) => /no test specified/.test(s);

function nodeToolchain(s: Service): Toolchain {
  const pm = s.packageManager ?? "npm";
  const install = {
    npm: s.hasLockfile ? "npm ci --no-audit --no-fund" : "npm install --no-audit --no-fund",
    pnpm: `corepack pnpm install ${s.hasLockfile ? "--frozen-lockfile" : ""}`,
    yarn: "corepack yarn install",
    bun: "npx --yes bun install",
  }[pm];
  const run = { npm: "npm run", pnpm: "corepack pnpm run", yarn: "corepack yarn run", bun: "npx --yes bun run" }[pm];
  const pick = (...names: string[]) => names.find((n) => s.scripts[n] && !isPlaceholder(s.scripts[n]));
  const steps: Step[] = [{ id: "install", label: "Instalação", command: install }];
  const add = (id: Step["id"], label: string, name?: string) => {
    if (name) steps.push({ id, label, command: `${run} ${name}` });
  };
  add("typecheck", "Verificação de tipos", pick("typecheck", "type-check", "check-types", "tsc"));
  add("lint", "Lint", pick("lint", "lint:check"));
  add("test", "Testes", pick("test:unit", "test:ci", "test"));
  add("build", "Build", pick("build"));

  // Servidores de desenvolvimento costumam escutar só em localhost, invisível para os outros containers.
  const script = pick("start", "preview", "serve", "dev");
  let start = script && `${run} ${script}`;
  const body = script ? (s.scripts[script] ?? "") : "";
  const sep = pm === "npm" ? " --" : "";
  if (start && /\bvite\b/.test(body)) start += `${sep} --host 0.0.0.0`;
  else if (start && /\bnext\b/.test(body)) start += `${sep} --hostname 0.0.0.0`;
  return { image: NODE_IMAGE, steps, start, setup: NODE_SETUP };
}

export function toolchainFor(s: Service, config: ProjectConfig): Toolchain | null {
  let chain: Toolchain | null = null;
  switch (s.ecosystem) {
    case "node":
      chain = nodeToolchain(s);
      break;
    case "python": {
      const py = ".qahub-venv/bin/python";
      const install =
        `python -m venv .qahub-venv && ${py} -m pip install -q --disable-pip-version-check pytest && ` +
        `if [ -f requirements.txt ]; then ${py} -m pip install -q -r requirements.txt; elif [ -f pyproject.toml ] || [ -f setup.py ]; then ${py} -m pip install -q .; fi && ` +
        `if [ -f requirements-dev.txt ]; then ${py} -m pip install -q -r requirements-dev.txt; fi`;
      const start = s.frameworks.includes("Django")
        ? `${py} manage.py migrate --noinput && ${py} manage.py runserver 0.0.0.0:8000`
        : s.frameworks.includes("FastAPI")
          ? `m=$(grep -rlE "=\\s*FastAPI\\(" --include=*.py --exclude-dir=.qahub-venv . | head -1 | sed 's|^\\./||;s|\\.py$||;s|/|.|g') && v=$(grep -rhoE "^\\w+\\s*=\\s*FastAPI\\(" --include=*.py --exclude-dir=.qahub-venv . | head -1 | grep -oE "^\\w+") && ${py} -m pip install -q uvicorn && ${py} -m uvicorn "$m:$v" --host 0.0.0.0 --port 8000`
          : s.frameworks.includes("Flask")
            ? `${py} -m flask run --host 0.0.0.0 --port 5000`
            : undefined;
      chain = {
        image: "python:3.13-bookworm",
        steps: [
          { id: "install", label: "Instalação", command: install },
          { id: "build", label: "Compilação dos módulos", command: "python -m compileall -q -x '(\\.qahub-venv|node_modules)' ." },
          ...(s.testFiles ? [{ id: "test" as const, label: "Testes", command: `${py} -m pytest -q --ignore=.qahub-venv` }] : []),
        ],
        start,
      };
      break;
    }
    case "go":
      chain = {
        image: "golang:1.27-bookworm",
        steps: [
          { id: "install", label: "Download de módulos", command: "go mod download" },
          { id: "lint", label: "go vet", command: "go vet ./..." },
          { id: "build", label: "Build", command: "go build ./..." },
          ...(s.testFiles ? [{ id: "test" as const, label: "Testes", command: "go test ./..." }] : []),
        ],
        start: "go run .",
      };
      break;
    case "java":
      chain = {
        image: "maven:3-eclipse-temurin-21",
        steps: [
          {
            id: "test",
            label: "Compilação e testes",
            command:
              "if [ -f gradlew ]; then sh gradlew test --no-daemon; elif [ -f mvnw ]; then sh mvnw -B -Duser.home=/tmp test; else mvn -B -Duser.home=/tmp test; fi",
          },
        ],
      };
      break;
    case "dotnet":
      chain = {
        image: "mcr.microsoft.com/dotnet/sdk:10.0",
        steps: [
          { id: "install", label: "Restauração", command: "dotnet restore" },
          { id: "build", label: "Build", command: "dotnet build --no-restore" },
          { id: "test", label: "Testes", command: "dotnet test --no-build" },
        ],
      };
      break;
    case "rust":
      chain = {
        image: "rust:1-bookworm",
        steps: [
          { id: "build", label: "Build", command: "cargo build" },
          { id: "test", label: "Testes", command: "cargo test" },
        ],
        start: "cargo run",
      };
      break;
    case "php":
      chain = {
        image: "composer:2",
        steps: [
          { id: "install", label: "Instalação", command: "composer install --no-interaction --no-progress" },
          { id: "test", label: "Testes", command: "if [ -x vendor/bin/phpunit ]; then vendor/bin/phpunit; fi" },
        ],
      };
      break;
    case "ruby":
    case "static":
      break;
  }
  if (chain && config.start && s.path === ".") chain.start = config.start;
  return chain;
}
