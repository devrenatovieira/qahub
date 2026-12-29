#!/usr/bin/env node
// setup.mjs — prepara o QA Hub do zero, em um comando só.
// Checa a máquina, instala dependências, compila o painel, constrói as imagens
// de análise e sobe o servidor. Roda em Node puro (sem dependências), porque o
// Node 24 já é o único pré-requisito antes da instalação.
//
//   node setup.mjs                 preparação completa e sobe o painel
//   node setup.mjs --no-start      prepara, mas não sobe (mostra o próximo passo)
//   node setup.mjs --skip-images   não constrói/baixa imagens Docker
//   node setup.mjs --pull-engines  também baixa agora as imagens das ferramentas
//   node setup.mjs --help
//
// Rode a partir da raiz do projeto (a pasta que tem o package.json).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

const args = new Set(process.argv.slice(2));
const flag = (name) => args.has(name);

if (flag("--help") || flag("-h")) {
  console.log(
    [
      "QA Hub · preparação da máquina",
      "",
      "  node setup.mjs                 prepara tudo e sobe o painel",
      "  node setup.mjs --no-start      prepara sem subir (mostra o próximo passo)",
      "  node setup.mjs --skip-images   pula a construção/baixa das imagens Docker",
      "  node setup.mjs --pull-engines  baixa agora as imagens das ferramentas (vários GB)",
      "",
      "Rode a partir da raiz do projeto (a pasta com o package.json).",
    ].join("\n"),
  );
  process.exit(0);
}

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c("1", s);
const green = (s) => c("32", s);
const red = (s) => c("31", s);
const yellow = (s) => c("33", s);
const dim = (s) => c("2", s);

let stepNo = 0;
const TOTAL = 5;
const step = (label) => console.log(`\n${bold(`${++stepNo}/${TOTAL}`)}  ${bold(label)}`);
const ok = (label) => console.log(`  ${green("✓")} ${label}`);
const warn = (label) => console.log(`  ${yellow("!")} ${label}`);
const info = (label) => console.log(`  ${dim("·")} ${dim(label)}`);
const die = (label) => {
  console.error(`\n  ${red("✗")} ${label}\n`);
  process.exit(1);
};

/** Roda um comando mostrando a saída; devolve o código de saída. */
function run(cmd, cmdArgs, { quiet = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: quiet ? "ignore" : "inherit", encoding: "utf8" });
  return r.error ? 127 : (r.status ?? 1);
}
/** Testa se um comando existe (roda <cmd> --version em silêncio). */
const has = (cmd) => run(cmd, ["--version"], { quiet: true }) === 0;

console.log(bold("QA Hub · preparação da máquina"));

// Precisa rodar da raiz do projeto.
if (!existsSync("package.json") || !existsSync("src/cli.ts")) {
  die("Rode este script a partir da raiz do projeto (a pasta que tem o package.json e src/).");
}

// ── 1. Pré-requisitos ────────────────────────────────────────────────────────
step("Pré-requisitos");
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= 24) ok(`Node ${process.versions.node}`);
else die(`Node ${process.versions.node} é antigo. Instale o Node 24 ou mais novo (https://nodejs.org).`);

const dockerOk = has("docker") && run("docker", ["version"], { quiet: true }) === 0;
if (dockerOk) {
  ok("Docker acessível");
  if (run("docker", ["compose", "version"], { quiet: true }) === 0) ok("Docker Compose");
  else warn("Docker Compose não encontrado. Instale o plugin 'docker compose' para analisar projetos com docker-compose.");
} else {
  warn("Docker não está acessível. O painel sobe mesmo assim, mas as análises só rodam com o Docker ligado");
  info("Instale o Docker e coloque seu usuário no grupo 'docker', depois rode 'node setup.mjs' de novo.");
}

// Escolhe o gerenciador de pacotes: pnpm > corepack pnpm > npm.
let PM = null; // "pnpm" | "corepack" | "npm"
if (has("pnpm")) PM = "pnpm";
else if (has("corepack")) PM = "corepack";
else if (has("npm")) PM = "npm";
if (!PM) die("Nenhum gerenciador de pacotes encontrado. Instale o pnpm (https://pnpm.io) ou use o npm que vem com o Node.");
const pmLabel = PM === "corepack" ? "pnpm (via corepack)" : PM;
const pm = (sub) => (PM === "corepack" ? run("corepack", ["pnpm", ...sub]) : run(PM, sub));
ok(`Gerenciador de pacotes: ${pmLabel}`);

// ── 2. Dependências ──────────────────────────────────────────────────────────
step(`Dependências (${pmLabel} install)`);
if (pm(["install"]) !== 0) die("A instalação das dependências falhou. Veja o erro acima.");
ok("Dependências instaladas");

// ── 3. Painel (frontend) ─────────────────────────────────────────────────────
step("Compilando o painel");
if (pm(["run", "build"]) !== 0) die("A compilação do painel falhou. Veja o erro acima.");
ok("Painel compilado (web/dist)");

// ── 4. Imagens de análise ────────────────────────────────────────────────────
step("Imagens de análise (Docker)");
if (!dockerOk) {
  warn("Docker indisponível: as imagens serão construídas/baixadas na primeira análise, quando o Docker estiver ligado.");
} else if (flag("--skip-images")) {
  info("Pulado (--skip-images). As imagens serão preparadas na primeira análise.");
} else {
  // As tags saem de src/core/docker.ts para não divergir do código.
  const src = readFileSync("src/core/docker.ts", "utf8");
  const block = src.match(/export const IMAGES = \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const images = [...block.matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]);
  // Imagens próprias: construídas localmente a partir destas pastas (não existem no Docker Hub).
  const localFolders = { browser: "runner", translator: "translator" };
  let built = 0;
  for (const [name, tag] of images) {
    const folder = localFolders[name];
    if (!folder) continue;
    info(`Construindo ${tag} (pode demorar na primeira vez)…`);
    if (run("docker", ["build", "-t", tag, folder]) === 0) {
      ok(`${tag} construída`);
      built++;
    } else {
      warn(`Não consegui construir ${tag} agora; será tentada de novo na primeira análise.`);
    }
  }
  if (!built) warn("Nenhuma imagem própria foi construída.");

  const engines = images.filter(([name]) => !localFolders[name]).map(([, tag]) => tag);
  if (flag("--pull-engines")) {
    info(`Baixando ${engines.length} imagens das ferramentas (vários GB)…`);
    for (const tag of engines) {
      if (run("docker", ["pull", tag]) === 0) ok(`${tag} baixada`);
      else warn(`Falha ao baixar ${tag}; será baixada na primeira análise que precisar.`);
    }
  } else {
    info(`As imagens das ferramentas (${engines.length}) são baixadas sob demanda na primeira análise. Use --pull-engines para baixar todas agora.`);
  }
}

// ── 5. Subir o painel ────────────────────────────────────────────────────────
step("Painel");
console.log(`  ${green("✓")} Tudo pronto.`);
if (flag("--no-start")) {
  const start = PM === "corepack" ? "corepack pnpm start" : `${PM} start`;
  console.log(`\n  Para subir o painel:  ${bold(start)}`);
  console.log(`  Depois abra:          ${bold("http://127.0.0.1:4400")}`);
  console.log(dim("\n  Na rede local, use: QAHUB_TOKEN=<token> node src/cli.ts serve --host 0.0.0.0\n"));
  process.exit(0);
}

console.log(`\n  Subindo o painel em ${bold("http://127.0.0.1:4400")} …`);
console.log(dim("  Na primeira vez, um código aparece abaixo para você criar o primeiro administrador."));
console.log(dim("  Pare com Ctrl+C. Nas próximas vezes, basta rodar: ") + bold(PM === "corepack" ? "corepack pnpm start" : `${PM} start`));
console.log("");
process.exit(pm(["start"]));
