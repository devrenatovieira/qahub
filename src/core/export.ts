import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { k6Script } from "../engines/live.ts";
import { IMAGES, runContainer } from "./docker.ts";
import { lastLines } from "./exec.ts";
import { projectConfigSchema } from "./options.ts";
import type { RunReport } from "./types.ts";

export const EXPORT_TARGETS = ["allure", "kiwi", "supercheck"] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

interface ExportInput {
  report: RunReport;
  artifacts: string;
  out: string;
  /** Endereço real da aplicação; o da análise só existiu dentro da rede isolada. */
  url?: string;
}

/** Gera o site do Allure 3 a partir dos resultados da execução. */
async function exportAllure({ report, artifacts, out }: ExportInput): Promise<string> {
  await mkdir(out, { recursive: true });
  const r = await runContainer({
    runId: `${report.runId}-export`,
    name: "allure",
    image: IMAGES.node,
    workdir: "/tmp",
    env: { HOME: "/tmp" },
    mounts: [
      { host: path.join(artifacts, "allure-results"), container: "/results", readonly: true },
      { host: out, container: "/report" },
    ],
    command: ["npx", "--yes", "allure@3.34.1", "generate", "/results", "--output", "/report"],
  });
  if (r.code !== 0) throw new Error(`Allure falhou: ${lastLines(r.stderr || r.stdout, 6)}`);
  return `Relatório do Allure em ${out}. Abra com: npx allure open ${out}`;
}

/** Usa o plugin oficial do Kiwi TCMS, que cria plano, casos e execuções a partir do JUnit. */
async function exportKiwi({ report, artifacts }: ExportInput): Promise<string> {
  const required = ["TCMS_API_URL", "TCMS_USERNAME", "TCMS_PASSWORD"] as const;
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Defina ${missing.join(", ")} no ambiente para enviar ao Kiwi TCMS`);
  const env = Object.fromEntries(required.map((k) => [k, process.env[k] ?? ""]));
  const r = await runContainer({
    runId: `${report.runId}-export`,
    name: "kiwi",
    image: "python:3.13-bookworm",
    workdir: "/tmp",
    env: { HOME: "/tmp", ...env, TCMS_PRODUCT: report.project, TCMS_PRODUCT_VERSION: report.commit?.slice(0, 12) ?? "sem-versao", TCMS_BUILD: report.runId },
    mounts: [{ host: path.join(artifacts, "junit.xml"), container: "/junit.xml", readonly: true }],
    command: [
      "sh",
      "-c",
      "python -m venv /tmp/v && /tmp/v/bin/pip install -q --disable-pip-version-check kiwitcms-junit.xml-plugin && /tmp/v/bin/tcms-junit.xml /junit.xml",
    ],
  });
  if (r.code !== 0) throw new Error(`Envio ao Kiwi TCMS falhou: ${lastLines(r.stderr || r.stdout, 6)}`);
  return `Resultados enviados para ${env.TCMS_API_URL}`;
}

/** Transforma o que foi descoberto em testes versionáveis no layout do Supercheck. */
async function exportSupercheck({ report, out, url }: ExportInput): Promise<string> {
  if (!url) throw new Error("Informe --url com o endereço real da aplicação");
  const base = url.replace(/\/+$/, "");
  const pages = report.tests.filter((t) => t.layer === "ui").map((t) => t.name);
  if (!pages.length) throw new Error("Esta execução não visitou nenhuma página, então não há o que exportar");
  const root = path.join(out, "_supercheck_");
  await mkdir(path.join(root, "playwright"), { recursive: true });
  await mkdir(path.join(root, "k6"), { recursive: true });
  await writeFile(
    path.join(root, "playwright", "paginas.pw.ts"),
    `import { expect, test } from "@playwright/test";

const base = ${JSON.stringify(base)};

for (const route of ${JSON.stringify(pages, null, 2)}) {
  test(\`abre \${route} sem erros\`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const response = await page.goto(base + route);
    expect(response?.status()).toBeLessThan(400);
    expect(errors).toEqual([]);
  });
}
`,
  );
  const config = projectConfigSchema.parse({});
  await writeFile(
    path.join(root, "k6", "carga.k6.ts"),
    k6Script(
      pages.slice(0, 10).map((p) => base + p),
      { config, mode: "standard" },
    ),
  );
  return `Testes gerados em ${root}. Rode com: supercheck test run --offline --all`;
}

export async function exportRun(target: ExportTarget, input: ExportInput): Promise<string> {
  return { allure: exportAllure, kiwi: exportKiwi, supercheck: exportSupercheck }[target](input);
}

export async function copyReport(artifacts: string, out: string): Promise<void> {
  await cp(artifacts, out, { recursive: true });
}
