import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunReport } from "../core/types.ts";
import { toAllure } from "./allure.ts";
import { toHtml } from "./html.ts";
import { toPrompt } from "./plan.ts";
import { toJUnit, toMarkdown, toSarif } from "./text.ts";

export async function writeReports(report: RunReport, dir: string): Promise<void> {
  await Promise.all([
    writeFile(path.join(dir, "report.json"), JSON.stringify(report, null, 2)),
    writeFile(path.join(dir, "report.md"), toMarkdown(report)),
    writeFile(path.join(dir, "prompt-ia.md"), toPrompt(report)),
    writeFile(path.join(dir, "report.html"), toHtml(report)),
    writeFile(path.join(dir, "report.sarif"), JSON.stringify(toSarif(report), null, 2)),
    writeFile(path.join(dir, "junit.xml"), toJUnit(report)),
    writeAllure(report, path.join(dir, "allure-results")),
  ]);
}

async function writeAllure(report: RunReport, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await Promise.all(toAllure(report).map((r) => writeFile(path.join(dir, `${r.uuid}-result.json`), JSON.stringify(r))));
}
