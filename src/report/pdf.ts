import { access, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { IMAGES, runContainer } from "../core/docker.ts";
import { lastLines } from "../core/exec.ts";
import type { RunReport } from "../core/types.ts";
import { toHtml } from "./html.ts";

const running = new Map<string, Promise<string>>();

/** Gerado no primeiro pedido, para que a análise não espere por um arquivo que talvez ninguém baixe. */
export function reportPdf(report: RunReport, dir: string): Promise<string> {
  const current = running.get(report.runId) ?? create(report, dir).finally(() => running.delete(report.runId));
  running.set(report.runId, current);
  return current;
}

async function create(report: RunReport, dir: string): Promise<string> {
  const file = path.join(dir, "report.pdf");
  if (
    await access(file).then(
      () => true,
      () => false,
    )
  )
    return file;
  const source = path.join(dir, "print.html");
  await writeFile(source, toHtml(report, { print: true }));
  try {
    const r = await runContainer({
      runId: report.runId,
      name: "pdf",
      image: IMAGES.browser,
      network: "none",
      memory: "1g",
      timeoutMs: 90_000,
      mounts: [{ host: dir, container: "/out" }],
      env: { HOME: "/tmp" },
      command: ["node", "pdf.mjs", "/out/print.html", "/out/report.pdf.tmp"],
    });
    if (r.code !== 0) throw new Error(`Não foi possível gerar o PDF: ${lastLines(r.stderr, 3)}`);
    await rename(`${file}.tmp`, file);
    return file;
  } finally {
    await rm(source, { force: true });
  }
}
