import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureImage, IMAGES, runContainer } from "./docker.ts";
import { lastLines } from "./exec.ts";
import type { Finding } from "./types.ts";

/** Títulos frequentes, em que uma tradução automática soaria estranha. */
const KNOWN: Record<string, string> = {
  "Content Security Policy (CSP) Header Not Set": "Falta o cabeçalho Content-Security-Policy",
  "Missing Anti-clickjacking Header": "Falta proteção contra clickjacking",
  "X-Content-Type-Options Header Missing": "Falta o cabeçalho X-Content-Type-Options",
  "Strict-Transport-Security Header Not Set": "Falta o cabeçalho Strict-Transport-Security",
  "Permissions Policy Header Not Set": "Falta o cabeçalho Permissions-Policy",
  "Cross-Domain Misconfiguration": "Configuração de CORS permissiva demais",
  "Cross-Domain JavaScript Source File Inclusion": "A página carrega JavaScript de outro domínio",
  "Cookie No HttpOnly Flag": "Cookie sem a opção HttpOnly",
  "Cookie Without Secure Flag": "Cookie sem a opção Secure",
  "Cookie without SameSite Attribute": "Cookie sem o atributo SameSite",
  "Absence of Anti-CSRF Tokens": "Formulário sem proteção contra CSRF",
  "Cross-Origin-Embedder-Policy Header Missing or Invalid": "Falta o cabeçalho Cross-Origin-Embedder-Policy ou ele é inválido",
  "Cross-Origin-Opener-Policy Header Missing or Invalid": "Falta o cabeçalho Cross-Origin-Opener-Policy ou ele é inválido",
  "Cross-Origin-Resource-Policy Header Missing or Invalid": "Falta o cabeçalho Cross-Origin-Resource-Policy ou ele é inválido",
  "Storable and Cacheable Content": "O conteúdo pode ficar guardado em cache",
  "CSP: script-src unsafe-inline": "A CSP permite scripts embutidos na página (unsafe-inline)",
  "CSP: style-src unsafe-inline": "A CSP permite estilos embutidos na página (unsafe-inline)",
  "Image user should not be 'root'": "A imagem Docker roda como root",
  "missing user": "O Dockerfile não define um usuário sem privilégios",
  "':latest' tag used": "A imagem base usa a tag latest",
  "No HEALTHCHECK defined": "O Dockerfile não define HEALTHCHECK",
  "Using latest is prone to errors if the image will ever update. Pin the version explicitly to a release tag":
    "A imagem base usa a tag latest, que muda sem aviso. Fixe a versão",
  "Use arguments JSON notation for CMD and ENTRYPOINT arguments": "CMD e ENTRYPOINT devem usar a notação JSON",
  "Add 'USER <non root user name>' line to the Dockerfile": "Adicione uma linha USER com um usuário sem privilégios ao Dockerfile.",
  "Allocation of Resources Without Limits or Throttling": "Consumo de recursos sem limite",
  "github actions mutable action tag": "GitHub Actions usa uma ação sem versão fixada",
  "pnpm minimum release age": "O pnpm aceita pacotes recém-publicados",
  "pnpm trust policy": "O pnpm não tem política de confiança definida",
  "pnpm block exotic sub dependencies": "O pnpm não bloqueia subdependências de origem incomum",
  "renovate missing minimum release age": "O Renovate aceita pacotes recém-publicados",
  "Server error": "A API respondeu com erro interno",
  "Undocumented HTTP status code": "A API respondeu com um status não documentado",
  "Undocumented Content-Type": "A API respondeu com um Content-Type não documentado",
  "Response violates schema": "A resposta não segue a especificação",
  "API accepted schema-violating request": "A API aceitou dados inválidos",
  "API rejected schema-compliant request": "A API recusou dados válidos",
  "Unsupported methods": "Método HTTP não previsto foi aceito",
};
const VERSION = "2";
const FOREIGN = /^(semgrep|trivy|hadolint|schemathesis|zap|sarif:.*)$/;
const PORTUGUESE = /[ãõçáéíóúâêô]|\b(?:não|uma?|para|com|que|dos?|das?|sem|por)\b/i;
const FIELDS = ["title", "description", "remediation"] as const;

const isEnglish = (text: string) => /[a-z]{3}/i.test(text) && !PORTUGUESE.test(text);
const keyOf = (text: string) => createHash("sha256").update(`${VERSION}\0${text}`).digest("hex").slice(0, 24);

/** "next 16.3.6: next: Next.js: Denial of Service" repete o nome do pacote; só o fim precisa de tradução. */
export function splitTitle(f: Pick<Finding, "layer" | "title">): [prefix: string, text: string] {
  if (f.layer !== "dependencies") return ["", f.title];
  const [, name = "", prefix = "", rest = f.title] = f.title.match(/^(\S+) (\S+: )(.*)$/s) ?? [];
  if (!prefix) return ["", f.title];
  const plain = (s: string) => s.toLowerCase().replace(/\.js$|[^a-z0-9]/g, "");
  let text = rest;
  for (let m = text.match(/^([\w.@/-]+)\s*:\s+(.+)$/s); m?.[1] && m[2] && plain(m[1]) === plain(name); m = text.match(/^([\w.@/-]+)\s*:\s+(.+)$/s)) text = m[2];
  return [`${name} ${prefix}`, text];
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Traduz o que as ferramentas escreveram em inglês. Roda em um container sem rede: descrições podem citar código do projeto.
 * Se a tradução falhar, os textos continuam em inglês, que é melhor do que perder o resultado.
 */
export function translateFindings(findings: Finding[], options: { runId: string; cache: string; signal?: AbortSignal }): Promise<Finding[]> {
  // Um de cada vez: o modelo ocupa memória e o arquivo de cache é compartilhado.
  const result = queue.then(() => translate(findings, options));
  queue = result.catch(() => {});
  return result;
}

async function translate(findings: Finding[], { runId, cache, signal }: { runId: string; cache: string; signal?: AbortSignal }): Promise<Finding[]> {
  const sources = (f: Finding) => {
    const [prefix, title] = splitTitle(f);
    return { prefix, title, description: f.description, remediation: f.remediation };
  };
  const wanted = findings.filter((f) => FOREIGN.test(f.engine));
  const texts = new Set(
    wanted.flatMap((f) => {
      const s = sources(f);
      return FIELDS.map((k) => s[k]).filter((t): t is string => !!t && !(t in KNOWN) && isEnglish(t));
    }),
  );
  if (!texts.size && !wanted.length) return findings;

  const file = path.join(cache, "translations.json");
  const known = await readFile(file, "utf8").then(
    (t) => JSON.parse(t) as Record<string, string>,
    () => ({}) as Record<string, string>,
  );
  const missing = [...texts].filter((t) => !known[keyOf(t)]);
  if (missing.length) {
    const input = path.join(cache, `translate-${runId}.json`);
    await ensureImage(IMAGES.translator, signal);
    await writeFile(input, JSON.stringify(missing));
    try {
      const r = await runContainer({
        runId,
        name: "translator",
        image: IMAGES.translator,
        network: "none",
        memory: "2g",
        timeoutMs: 240_000,
        signal,
        mounts: [{ host: input, container: "/in.json", readonly: true }],
        command: ["python", "/translate.py", "/in.json"],
      });
      if (r.code !== 0) throw new Error(lastLines(r.stderr, 3));
      const out: unknown = JSON.parse(r.stdout);
      if (!Array.isArray(out) || out.length !== missing.length) throw new Error("O tradutor devolveu uma lista incompleta");
      missing.forEach((t, i) => {
        if (typeof out[i] === "string" && out[i].trim()) known[keyOf(t)] = out[i];
      });
      await writeFile(`${file}.tmp`, JSON.stringify(known));
      await rename(`${file}.tmp`, file);
    } finally {
      await rm(input, { force: true });
    }
  }

  const portuguese = (text: string) => KNOWN[text] ?? (isEnglish(text) ? (known[keyOf(text)] ?? text) : text);
  return findings.map((f) => {
    if (!FOREIGN.test(f.engine)) return f;
    const s = sources(f);
    const title = portuguese(s.title);
    const next: Finding = {
      ...f,
      title: s.prefix + title.charAt(0).toUpperCase() + title.slice(1),
      description: s.description && portuguese(s.description),
      remediation: s.remediation && portuguese(s.remediation),
    };
    const original = FIELDS.filter((k) => f[k] && next[k] !== f[k]).map((k) => f[k]);
    return original.length ? { ...next, original: original.join("\n\n") } : next;
  });
}
