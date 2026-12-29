import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { exampleEnv } from "../core/env.ts";
import { lastLines } from "../core/exec.ts";
import { shell, toolchainFor } from "../core/toolchain.ts";
import type { FindingInput, Layer, Service } from "../core/types.ts";
import { type StaticEngine, type TestResult, truncate } from "./engine.ts";

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null;

/** Lê JUnit XML, formato que praticamente todo executor de testes sabe gerar. */
export function parseJUnit(xml: string, suiteName: string, layer: Layer = "tests"): TestResult[] {
  const doc: unknown = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", processEntities: true }).parse(xml);
  const results: TestResult[] = [];
  const text = (v: unknown): string => {
    const n = asArray(v)[0];
    return isNode(n) ? [n["@message"], n["#text"]].filter(Boolean).map(String).join("\n") : String(n ?? "");
  };
  const visit = (node: Node, suite: string) => {
    for (const c of asArray(node.testcase)) {
      if (!isNode(c)) continue;
      const problem = c.failure ?? c.error;
      results.push({
        layer,
        suite,
        name: String(c["@name"] ?? "sem nome"),
        status: problem !== undefined ? "failed" : c.skipped !== undefined ? "skipped" : "passed",
        durationMs: Math.round(Number(c["@time"] ?? 0) * 1000) || 0,
        message: problem !== undefined ? truncate(text(problem)) : undefined,
      });
    }
    for (const child of [...asArray(node.testsuites), ...asArray(node.testsuite)]) {
      if (isNode(child)) visit(child, typeof child["@name"] === "string" && child["@name"] ? child["@name"] : suite);
    }
  };
  if (isNode(doc)) visit(doc, suiteName);
  return results;
}

const JUNIT = "/out/junit.xml";

/** Pede JUnit ao executor conhecido; nos demais casos vale o código de saída. */
export function withJUnit(service: Service, command: string): string {
  const script = service.scripts["test:unit"] ?? service.scripts["test:ci"] ?? service.scripts.test ?? "";
  const sep = service.packageManager === "npm" ? " --" : "";
  if (service.ecosystem === "python") return `${command} --junitxml=${JUNIT}`;
  if (service.ecosystem !== "node") return command;
  if (/\bvitest\b/.test(script)) return `${command}${sep} --run --reporter=default --reporter=junit --outputFile.junit=${JUNIT}`;
  if (/\bnode\b.*--test\b/.test(script)) {
    return `NODE_OPTIONS="--test-reporter=junit --test-reporter-destination=${JUNIT} --test-reporter=spec --test-reporter-destination=stdout" ${command}`;
  }
  return command;
}

export const projectChecks: StaticEngine = {
  id: "project",
  title: "Verificações do próprio projeto",
  layers: ["code", "tests"],
  needs: "source",
  skip: ({ profile, config }) => (profile.services.some((s) => toolchainFor(s, config)) ? null : "Não há comandos de verificação conhecidos para esta stack."),
  run: async (ctx) => {
    const findings: FindingInput[] = [];
    const tests: TestResult[] = [];
    const notes: string[] = [];
    const artifacts: string[] = [];
    const evaluated = new Set<Layer>();
    const home = path.join(path.dirname(ctx.root), "home");
    await mkdir(home, { recursive: true });
    const failedInstalls = new Set<string>();

    for (const [i, service] of ctx.profile.services.entries()) {
      const chain = toolchainFor(service, ctx.config);
      if (!chain) continue;
      const slug = service.path === "." ? "raiz" : service.path.replaceAll("/", "-");
      const out = path.join(ctx.artifacts, "project", slug);
      await mkdir(out, { recursive: true });
      for (const step of chain.steps) {
        // Pacotes de um workspace já foram instalados pela raiz.
        const root = ctx.profile.services.find((s) => s.path === "." && s.ecosystem === service.ecosystem);
        if (
          step.id === "install" &&
          service.path !== "." &&
          service.ecosystem === "node" &&
          root?.packageManager === service.packageManager &&
          root?.hasLockfile &&
          !(await readFile(path.join(ctx.root, service.path, "package-lock.json")).then(
            () => true,
            () => false,
          ))
        )
          continue;
        ctx.log(`${service.name}: ${step.label}`);
        const started = Date.now();
        const r = await ctx.container({
          display: `${service.path === "." ? "" : `cd ${service.path} && `}${step.command}`,
          name: `project-${i}-${step.id}`,
          image: chain.image,
          memory: "4g",
          cpus: "6",
          timeoutMs: 900_000,
          workdir: path.posix.join("/work", service.path),
          mounts: [
            { host: ctx.root, container: "/work" },
            { host: home, container: "/home/qahub" },
            { host: out, container: "/out" },
          ],
          env: {
            HOME: "/home/qahub",
            CI: "true",
            COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
            NEXT_TELEMETRY_DISABLED: "1",
            ...(await exampleEnv(ctx.root, service.path)),
            ...ctx.config.env,
          },
          command: shell(chain, step.id === "test" ? withJUnit(service, step.command) : step.command),
        });
        await writeFile(path.join(out, `${step.id}.log`), lastLines(r.stdout + r.stderr, 2000));
        artifacts.push(path.posix.join("project", slug, `${step.id}.log`));
        const output = lastLines(`${r.stdout}\n${r.stderr}`, 15);
        const where = service.path === "." ? undefined : service.path;

        if (step.id === "test") {
          const xml = await readFile(path.join(out, "junit.xml"), "utf8").catch(() => null);
          const cases = xml ? parseJUnit(xml, service.name) : [];
          if (cases.length) tests.push(...cases);
          else {
            tests.push({
              layer: "tests",
              suite: service.name,
              name: step.label,
              status: r.code === 0 ? "passed" : "failed",
              durationMs: Date.now() - started,
              message: r.code ? truncate(output) : undefined,
            });
            notes.push(`${service.name}: o executor de testes não gera JUnit, então só o resultado geral foi registrado.`);
          }
          evaluated.add("tests");
          const failed = cases.filter((t) => t.status === "failed");
          for (const t of failed) {
            findings.push({
              layer: "tests",
              severity: "high",
              rule: `teste:${t.suite}/${t.name}`,
              title: `Teste falhou: ${t.name}`,
              description: t.message,
              file: where,
              remediation: "Descubra se o erro está no código ou na expectativa do teste antes de mudar qualquer um dos dois.",
            });
          }
          if (r.code !== 0 && !failed.length) {
            findings.push({
              layer: "tests",
              severity: "high",
              rule: "testes",
              title: r.timedOut ? `Os testes de ${service.name} não terminaram em 15 minutos` : `Os testes de ${service.name} falharam`,
              evidence: truncate(output),
              file: where,
            });
          }
          continue;
        }
        evaluated.add("code");
        if (r.code === 0) continue;
        findings.push({
          layer: "code",
          severity: step.id === "lint" ? "medium" : "high",
          rule: step.id,
          file: where,
          title: `${step.label} falhou em ${service.name}`,
          evidence: truncate(output),
          remediation: `Reproduza com: ${step.command}`,
        });
        if (step.id === "install") {
          failedInstalls.add(service.name);
          break;
        }
      }
    }
    if (failedInstalls.size) notes.push(`Sem instalar as dependências, as demais verificações não rodaram em: ${[...failedInstalls].join(", ")}.`);
    return { findings, tests, notes, artifacts, evaluated: [...evaluated] };
  },
};
